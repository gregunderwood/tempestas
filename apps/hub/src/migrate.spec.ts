import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EXIT_FAILURE,
  EXIT_MIGRATIONS_APPLIED_BUT_NOT_RECORDED,
  EXIT_MIGRATIONS_PENDING,
  EXIT_UNKNOWN_COMMAND,
} from './app/common/process-settings';
import { runMigrationCommand } from './migrate';

const database = vi.hoisted(() => ({
  pending: [] as { name: string }[],
  appliedByRun: [] as { name: string }[],
  newestExecuted: [] as { name: string }[],
  revertedNames: [] as string[],
  wasCommitted: false,
  wasRun: false,
  runTransaction: '',
}));

vi.mock('typeorm', async (importOriginal) => {
  const typeorm = await importOriginal<typeof import('typeorm')>();
  class FakeDataSource {
    migrations = [{ name: 'HubAddA1', down: async () => undefined }];
    async initialize() {
      return this;
    }
    async destroy() {
      return undefined;
    }
    async runMigrations({ transaction }: { transaction: string }) {
      database.wasRun = true;
      database.runTransaction = transaction;
      return database.appliedByRun;
    }
    async query() {
      return database.newestExecuted;
    }
    createQueryRunner() {
      return {
        startTransaction: async () => undefined,
        commitTransaction: async () => {
          database.wasCommitted = true;
        },
        rollbackTransaction: async () => undefined,
        release: async () => undefined,
        query: async (_sql: string, [name]: string[]) => {
          database.revertedNames.push(name);
        },
      };
    }
  }
  class FakeMigrationExecutor {
    async getPendingMigrations() {
      return database.pending;
    }
  }
  return {
    ...typeorm,
    DataSource: FakeDataSource,
    MigrationExecutor: FakeMigrationExecutor,
  };
});

const READ_ONLY = 0o444;

function makeAppliedMigrationsFile(names?: string[]): string {
  const file = join(
    mkdtempSync(join(tmpdir(), 'hub-applied-')),
    'applied.json',
  );
  if (names) {
    writeFileSync(file, JSON.stringify(names));
  }
  return file;
}

function makeUnwritableRecordPath(): string {
  return join(makeAppliedMigrationsFile(), '..', 'missing', 'applied.json');
}

function readNames(file: string): string[] {
  return JSON.parse(readFileSync(file, 'utf8')) as string[];
}

function settingsRecordingIn(
  appliedMigrationsFile?: string,
): (name: string) => string | undefined {
  return (name) =>
    name === 'APPLIED_MIGRATIONS_FILE' ? appliedMigrationsFile : undefined;
}

beforeEach(() => {
  database.pending = [];
  database.appliedByRun = [];
  database.newestExecuted = [];
  database.revertedNames = [];
  database.wasCommitted = false;
  database.wasRun = false;
  database.runTransaction = '';
});

// The package's install decides whether to back up and migrate from this status alone.
describe('migrate:show', () => {
  it('exits 0 when nothing is pending', async () => {
    expect(await runMigrationCommand('show', settingsRecordingIn())).toBe(0);
  });

  it('exits with the pending status when a migration is pending', async () => {
    database.pending = [{ name: 'HubAddA1' }];
    expect(await runMigrationCommand('show', settingsRecordingIn())).toBe(
      EXIT_MIGRATIONS_PENDING,
    );
  });
});

describe('migrate:run', () => {
  it('applies every pending migration in one transaction', async () => {
    await runMigrationCommand('run', settingsRecordingIn());
    expect(database.runTransaction).toBe('all');
  });

  it('records what it applied after what this release applied before', async () => {
    const appliedMigrationsFile = makeAppliedMigrationsFile(['HubAddA1']);
    database.appliedByRun = [{ name: 'HubAddB2' }];

    await runMigrationCommand(
      'run',
      settingsRecordingIn(appliedMigrationsFile),
    );

    expect(readNames(appliedMigrationsFile)).toEqual(['HubAddA1', 'HubAddB2']);
  });

  it('keeps the record when nothing was pending', async () => {
    const appliedMigrationsFile = makeAppliedMigrationsFile(['HubAddA1']);

    await runMigrationCommand(
      'run',
      settingsRecordingIn(appliedMigrationsFile),
    );

    expect(readNames(appliedMigrationsFile)).toEqual(['HubAddA1']);
  });

  it('lists a migration once when a hand revert and a run apply it again', async () => {
    const appliedMigrationsFile = makeAppliedMigrationsFile([
      'HubAddA1',
      'HubAddB2',
    ]);
    database.appliedByRun = [{ name: 'HubAddB2' }];

    await runMigrationCommand(
      'run',
      settingsRecordingIn(appliedMigrationsFile),
    );

    expect(readNames(appliedMigrationsFile)).toEqual(['HubAddA1', 'HubAddB2']);
  });

  it('applies nothing when the record cannot be read', async () => {
    const appliedMigrationsFile = makeAppliedMigrationsFile();
    writeFileSync(appliedMigrationsFile, '{ not json');

    await expect(
      runMigrationCommand('run', settingsRecordingIn(appliedMigrationsFile)),
    ).rejects.toThrow();
    expect(database.wasRun).toBe(false);
  });

  it('says the migrations were applied when only the record failed', async () => {
    database.appliedByRun = [{ name: 'HubAddB2' }];

    expect(
      await runMigrationCommand(
        'run',
        settingsRecordingIn(makeUnwritableRecordPath()),
      ),
    ).toBe(EXIT_MIGRATIONS_APPLIED_BUT_NOT_RECORDED);
  });

  it('records nothing and succeeds where no record is kept, as in a container', async () => {
    database.appliedByRun = [{ name: 'HubAddB2' }];
    expect(await runMigrationCommand('run', settingsRecordingIn())).toBe(0);
  });
});

describe('migrate:revert-applied', () => {
  it('refuses where no record is kept, before reverting anything', async () => {
    expect(
      await runMigrationCommand('revert-applied', settingsRecordingIn()),
    ).toBe(EXIT_FAILURE);
    expect(database.wasCommitted).toBe(false);
  });

  it('does nothing when this release applied nothing', async () => {
    const appliedMigrationsFile = makeAppliedMigrationsFile();

    expect(
      await runMigrationCommand(
        'revert-applied',
        settingsRecordingIn(appliedMigrationsFile),
      ),
    ).toBe(0);
    expect(database.wasCommitted).toBe(false);
  });

  it('reverts what this release applied, and then forgets it', async () => {
    const appliedMigrationsFile = makeAppliedMigrationsFile(['HubAddA1']);
    database.newestExecuted = [{ name: 'HubAddA1' }];

    await runMigrationCommand(
      'revert-applied',
      settingsRecordingIn(appliedMigrationsFile),
    );

    expect(database.revertedNames).toEqual(['HubAddA1']);
    expect(database.wasCommitted).toBe(true);
    expect(readNames(appliedMigrationsFile)).toEqual([]);
  });

  it('refuses when something newer was applied since', async () => {
    const appliedMigrationsFile = makeAppliedMigrationsFile(['HubAddA1']);
    database.newestExecuted = [{ name: 'HubAddLater9' }];

    await expect(
      runMigrationCommand(
        'revert-applied',
        settingsRecordingIn(appliedMigrationsFile),
      ),
    ).rejects.toThrow(/revert by hand/);
    expect(database.wasCommitted).toBe(false);
  });

  it('refuses a migration this build does not have', async () => {
    const appliedMigrationsFile = makeAppliedMigrationsFile(['HubGone7']);
    database.newestExecuted = [{ name: 'HubGone7' }];

    await expect(
      runMigrationCommand(
        'revert-applied',
        settingsRecordingIn(appliedMigrationsFile),
      ),
    ).rejects.toThrow(/not in this build/);
    expect(database.wasCommitted).toBe(false);
  });

  it('succeeds once the revert is committed, even when the record cannot be cleared', async () => {
    const appliedMigrationsFile = makeAppliedMigrationsFile(['HubAddA1']);
    chmodSync(appliedMigrationsFile, READ_ONLY);
    database.newestExecuted = [{ name: 'HubAddA1' }];

    expect(
      await runMigrationCommand(
        'revert-applied',
        settingsRecordingIn(appliedMigrationsFile),
      ),
    ).toBe(0);
    expect(database.wasCommitted).toBe(true);
  });
});

it('refuses a command it does not know, before connecting', async () => {
  expect(
    await runMigrationCommand('drop-everything', settingsRecordingIn()),
  ).toBe(EXIT_UNKNOWN_COMMAND);
});
