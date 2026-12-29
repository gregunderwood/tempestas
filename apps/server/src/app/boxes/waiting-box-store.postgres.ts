import { inject } from 'vitest';
import { DataSource } from 'typeorm';
import { BoxKind } from '@tempestas/domain';
import * as migrations from '../../migrations';
import { runAsSuperuser } from '../../migrations/round-trip/throwaway-postgres';
import { postgresConnectionOptions } from '../common/postgres-connection';
import { ENTITIES } from '../entities';
import { NodeEntity } from '../nodes/models';
import { WaitingBoxEntity } from './models';
import { WaitingBoxStore, type NewWaitingBox } from './waiting-box-store';

const throwawayPostgres = inject('throwawayPostgres');
const WAITING_BOXES_DATABASE = 'waiting_boxes';
const ADDED_AT = new Date('2026-12-27T12:00:00Z');
const USED_AT = new Date('2026-12-27T12:05:00Z');
const EXPIRES_AT = new Date('2026-12-27T12:15:00Z');
const CODE_HASH = 'a-digest';
const EXCHANGES_AT_ONCE = 8;

const BENCH_BOX: NewWaitingBox = {
  name: 'bench-box',
  kind: BoxKind.Agent,
  replacesNode: false,
  codeHash: CODE_HASH,
  createdAt: ADDED_AT,
  expiresAt: EXPIRES_AT,
};

let source: DataSource;
let store: WaitingBoxStore;

beforeAll(async () => {
  runAsSuperuser(
    throwawayPostgres.containerId,
    `CREATE DATABASE ${WAITING_BOXES_DATABASE} OWNER ${throwawayPostgres.username}`,
  );
  source = await new DataSource({
    ...postgresConnectionOptions(readSetting),
    entities: ENTITIES,
    migrations: Object.values(migrations),
  }).initialize();
  await source.runMigrations({ transaction: 'all' });
  store = new WaitingBoxStore(
    source.getRepository(WaitingBoxEntity),
    source.getRepository(NodeEntity),
  );
});

afterAll(() => source?.destroy());

beforeEach(() => source.query('DELETE FROM waiting_boxes'));

function readSetting(name: string): string | undefined {
  const settings: Record<string, string> = {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: String(throwawayPostgres.port),
    DATABASE_USER: throwawayPostgres.username,
    DATABASE_PASSWORD: throwawayPostgres.password,
    DATABASE_NAME: WAITING_BOXES_DATABASE,
  };
  return settings[name];
}

async function insertBenchBox(): Promise<WaitingBoxEntity> {
  const box = await store.insert(BENCH_BOX);
  if (box === null) throw new Error('bench-box was already waiting');
  return box;
}

function hasLoginAtNextHello(box: WaitingBoxEntity): Promise<boolean> {
  return store.hasLoginMadeBefore(box.name, EXPIRES_AT);
}

describe('WaitingBoxStore against Postgres', () => {
  it('gives a code to one of many exchanges at once', async () => {
    const box = await insertBenchBox();

    const claims = await Promise.all(
      Array.from({ length: EXCHANGES_AT_ONCE }, () =>
        store.claimCode(CODE_HASH, USED_AT),
      ),
    );

    const claimed = claims.filter((claim) => claim !== null);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ id: box.id, codeUsedAt: USED_AT });
  });

  it('refuses a code from the moment it expires', async () => {
    await insertBenchBox();
    await expect(store.claimCode(CODE_HASH, EXPIRES_AT)).resolves.toBeNull();
    await expect(store.listWaiting(EXPIRES_AT)).resolves.toEqual([]);
    await expect(store.listWaiting(USED_AT)).resolves.toHaveLength(1);
  });

  it('lets a released code be claimed again, and says its login is unsettled', async () => {
    const box = await insertBenchBox();
    await store.claimCode(CODE_HASH, USED_AT);
    await store.releaseCode(box.id, true);
    await expect(store.claimCode(CODE_HASH, USED_AT)).resolves.toMatchObject({
      isLoginUnsettled: true,
    });
  });

  it('keeps nothing of a code once its login is made', async () => {
    const box = await insertBenchBox();
    await store.claimCode(CODE_HASH, USED_AT);
    await expect(hasLoginAtNextHello(box)).resolves.toBe(false);

    await expect(store.recordLogin(box.id, USED_AT)).resolves.toBe(true);

    await expect(hasLoginAtNextHello(box)).resolves.toBe(true);
    const [row] = await source.query('SELECT code_hash FROM waiting_boxes');
    expect(row).toEqual({ code_hash: null });
    await store.releaseInterruptedCodes();
    await expect(hasLoginAtNextHello(box)).resolves.toBe(true);
    await expect(store.deleteUnused(box.id)).resolves.toBe(false);
  });

  it('takes no hello from before the login was made as the box’s own', async () => {
    const box = await insertBenchBox();
    await store.claimCode(CODE_HASH, USED_AT);
    await store.recordLogin(box.id, USED_AT);
    await expect(store.hasLoginMadeBefore(box.name, ADDED_AT)).resolves.toBe(
      false,
    );
    await expect(store.hasLoginMadeBefore(box.name, USED_AT)).resolves.toBe(
      false,
    );
  });

  it('remembers that a box replaces a node', async () => {
    await store.insert({ ...BENCH_BOX, replacesNode: true });
    await expect(store.findByName(BENCH_BOX.name)).resolves.toMatchObject({
      replacesNode: true,
    });
  });

  it('records no login for a box cancelled meanwhile', async () => {
    const box = await insertBenchBox();
    await store.delete(box.id);
    await expect(store.recordLogin(box.id, USED_AT)).resolves.toBe(false);
  });

  it('releases an exchange the server died in the middle of', async () => {
    const box = await insertBenchBox();
    await store.claimCode(CODE_HASH, USED_AT);
    await store.releaseInterruptedCodes();
    await expect(store.find(box.id)).resolves.toMatchObject({
      codeUsedAt: null,
      isLoginUnsettled: true,
    });
  });

  it('lets one box of a name wait at a time', async () => {
    await insertBenchBox();
    await expect(
      store.insert({ ...BENCH_BOX, codeHash: 'another-digest' }),
    ).resolves.toBeNull();
    await expect(
      store.deleteUnused((await store.findByName(BENCH_BOX.name))?.id ?? ''),
    ).resolves.toBe(true);
    await expect(store.listAll()).resolves.toEqual([]);
  });

  it('knows the name of every node', async () => {
    await source.query(
      `INSERT INTO nodes (slug, display_name, capabilities) VALUES ('patji', 'Patji', '{}')`,
    );
    await expect(store.hasNodeNamed('patji')).resolves.toBe(true);
    await expect(store.hasNodeNamed('bench-box')).resolves.toBe(false);
  });
});
