import { inject } from 'vitest';
import { DataSource } from 'typeorm';
import { MachineKind } from '@tempestas/domain';
import * as migrations from '../../migrations';
import { runAsSuperuser } from '../../migrations/round-trip/throwaway-postgres';
import { postgresConnectionOptions } from '../common/postgres-connection';
import { ENTITIES } from '../entities';
import { NodeEntity } from '../nodes/models';
import { WaitingMachineEntity } from './models';
import {
  WaitingMachineStore,
  type NewWaitingMachine,
} from './waiting-machine-store';

const throwawayPostgres = inject('throwawayPostgres');
const WAITING_MACHINES_DATABASE = 'waiting_machines';
const ADDED_AT = new Date('2026-12-27T12:00:00Z');
const USED_AT = new Date('2026-12-27T12:05:00Z');
const EXPIRES_AT = new Date('2026-12-27T12:15:00Z');
const CODE_HASH = 'a-digest';
const EXCHANGES_AT_ONCE = 8;

const BENCH_MACHINE: NewWaitingMachine = {
  name: 'bench-machine',
  kind: MachineKind.Agent,
  replacesNode: false,
  codeHash: CODE_HASH,
  createdAt: ADDED_AT,
  expiresAt: EXPIRES_AT,
};

let source: DataSource;
let store: WaitingMachineStore;

beforeAll(async () => {
  runAsSuperuser(
    throwawayPostgres.containerId,
    `CREATE DATABASE ${WAITING_MACHINES_DATABASE} OWNER ${throwawayPostgres.username}`,
  );
  source = await new DataSource({
    ...postgresConnectionOptions(readSetting),
    entities: ENTITIES,
    migrations: Object.values(migrations),
  }).initialize();
  await source.runMigrations({ transaction: 'all' });
  store = new WaitingMachineStore(
    source.getRepository(WaitingMachineEntity),
    source.getRepository(NodeEntity),
  );
});

afterAll(() => source?.destroy());

beforeEach(() => source.query('DELETE FROM waiting_machines'));

function readSetting(name: string): string | undefined {
  const settings: Record<string, string> = {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: String(throwawayPostgres.port),
    DATABASE_USER: throwawayPostgres.username,
    DATABASE_PASSWORD: throwawayPostgres.password,
    DATABASE_NAME: WAITING_MACHINES_DATABASE,
  };
  return settings[name];
}

async function insertBenchMachine(): Promise<WaitingMachineEntity> {
  const machine = await store.insert(BENCH_MACHINE);
  if (machine === null) throw new Error('bench-machine was already waiting');
  return machine;
}

function hasLoginAtNextHello(machine: WaitingMachineEntity): Promise<boolean> {
  return store.hasLoginMadeBefore(machine.name, EXPIRES_AT);
}

describe('WaitingMachineStore against Postgres', () => {
  it('gives a code to one of many exchanges at once', async () => {
    const machine = await insertBenchMachine();

    const claims = await Promise.all(
      Array.from({ length: EXCHANGES_AT_ONCE }, () =>
        store.claimCode(CODE_HASH, USED_AT),
      ),
    );

    const claimed = claims.filter((claim) => claim !== null);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ id: machine.id, codeUsedAt: USED_AT });
  });

  it('refuses a code from the moment it expires', async () => {
    await insertBenchMachine();
    await expect(store.claimCode(CODE_HASH, EXPIRES_AT)).resolves.toBeNull();
    await expect(store.listWaiting(EXPIRES_AT)).resolves.toEqual([]);
    await expect(store.listWaiting(USED_AT)).resolves.toHaveLength(1);
  });

  it('lets a released code be claimed again, and says its login is unsettled', async () => {
    const machine = await insertBenchMachine();
    await store.claimCode(CODE_HASH, USED_AT);
    await store.releaseCode(machine.id, true);
    await expect(store.claimCode(CODE_HASH, USED_AT)).resolves.toMatchObject({
      isLoginUnsettled: true,
    });
  });

  it('keeps nothing of a code once its login is made', async () => {
    const machine = await insertBenchMachine();
    await store.claimCode(CODE_HASH, USED_AT);
    await expect(hasLoginAtNextHello(machine)).resolves.toBe(false);

    await expect(store.recordLogin(machine.id, USED_AT)).resolves.toBe(true);

    await expect(hasLoginAtNextHello(machine)).resolves.toBe(true);
    const [row] = await source.query('SELECT code_hash FROM waiting_machines');
    expect(row).toEqual({ code_hash: null });
    await store.releaseInterruptedCodes();
    await expect(hasLoginAtNextHello(machine)).resolves.toBe(true);
    await expect(store.deleteUnused(machine.id)).resolves.toBe(false);
  });

  it('takes no hello from before the login was made as the machine’s own', async () => {
    const machine = await insertBenchMachine();
    await store.claimCode(CODE_HASH, USED_AT);
    await store.recordLogin(machine.id, USED_AT);
    await expect(
      store.hasLoginMadeBefore(machine.name, ADDED_AT),
    ).resolves.toBe(false);
    await expect(store.hasLoginMadeBefore(machine.name, USED_AT)).resolves.toBe(
      false,
    );
  });

  it('remembers that a machine replaces a node', async () => {
    await store.insert({ ...BENCH_MACHINE, replacesNode: true });
    await expect(store.findByName(BENCH_MACHINE.name)).resolves.toMatchObject({
      replacesNode: true,
    });
  });

  it('records no login for a machine cancelled meanwhile', async () => {
    const machine = await insertBenchMachine();
    await store.delete(machine.id);
    await expect(store.recordLogin(machine.id, USED_AT)).resolves.toBe(false);
  });

  it('releases an exchange the server died in the middle of', async () => {
    const machine = await insertBenchMachine();
    await store.claimCode(CODE_HASH, USED_AT);
    await store.releaseInterruptedCodes();
    await expect(store.find(machine.id)).resolves.toMatchObject({
      codeUsedAt: null,
      isLoginUnsettled: true,
    });
  });

  it('lets one machine of a name wait at a time', async () => {
    await insertBenchMachine();
    await expect(
      store.insert({ ...BENCH_MACHINE, codeHash: 'another-digest' }),
    ).resolves.toBeNull();
    await expect(
      store.deleteUnused(
        (await store.findByName(BENCH_MACHINE.name))?.id ?? '',
      ),
    ).resolves.toBe(true);
    await expect(store.listAll()).resolves.toEqual([]);
  });

  it('knows the name of every node', async () => {
    await source.query(
      `INSERT INTO nodes (slug, display_name, capabilities) VALUES ('patji', 'Patji', '{}')`,
    );
    await expect(store.hasNodeNamed('patji')).resolves.toBe(true);
    await expect(store.hasNodeNamed('bench-machine')).resolves.toBe(false);
  });
});
