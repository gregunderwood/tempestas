import { ConfigService } from '@nestjs/config';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SystemSettings } from '../system/system-settings';
import { AddMachineSettings } from './add-machine-settings';
import { JoinCommandSource } from './join-command-source';

let folder: string;
let mirror: Server;
let servedPaths: string[];

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'join-command-'));
  servedPaths = ['/join'];
  mirror = createServer((request, response) => {
    response.statusCode = servedPaths.includes(request.url ?? '') ? 200 : 404;
    response.end();
  });
  await new Promise<void>((resolve) =>
    mirror.listen(0, '127.0.0.1', () => resolve()),
  );
});

afterEach(() => {
  mirror.close();
  rmSync(folder, { recursive: true, force: true });
});

function makeSource(mirrorHost: string): JoinCommandSource {
  const aptSourceFile = join(folder, 'tempestas.sources');
  writeFileSync(
    aptSourceFile,
    `Types: deb\nURIs: http://${mirrorHost}/release/\nSuites: ./\n`,
  );
  return makeSourceReading(aptSourceFile);
}

function makeSourceReading(aptSourceFile: string): JoinCommandSource {
  const config = new ConfigService({
    TEMPESTAS_APT_SOURCE_FILE: aptSourceFile,
    TEMPESTAS_LAN_HOST_NAME: 'leader.local',
  });
  return new JoinCommandSource(
    new SystemSettings(config),
    new AddMachineSettings(config),
  );
}

function readPort(): number {
  return (mirror.address() as AddressInfo).port;
}

describe('JoinCommandSource', () => {
  it('names this machine as the LAN finds it, on the port of its own mirror', async () => {
    await expect(makeSource(`127.0.0.1:${readPort()}`).find()).resolves.toEqual(
      {
        isServed: true,
        url: `http://leader.local:${readPort()}/join`,
      },
    );
  });

  it('says so when the mirror serves no join command', async () => {
    servedPaths = [];
    await expect(
      makeSource(`127.0.0.1:${readPort()}`).find(),
    ).resolves.toMatchObject({
      isServed: false,
      reason: expect.stringContaining('does not serve the join command'),
    });
  });

  it('never points a new machine at a mirror on another machine', async () => {
    await expect(
      makeSource('mirror.example.net:8642').find(),
    ).resolves.toMatchObject({
      isServed: false,
      reason: expect.stringContaining('own mirror'),
    });
  });

  it('takes a machine with no release source as one with no mirror', async () => {
    const source = makeSourceReading(join(folder, 'missing'));
    await expect(source.find()).resolves.toMatchObject({ isServed: false });
  });
});
