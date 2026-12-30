import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const CHECK_SCRIPT = 'tools/check-migration-order.sh';
const REPOSITORY_ROOT = join(__dirname, '../../../../..');
const SERVER_MIGRATIONS = 'apps/server/src/migrations';
const HUB_MIGRATIONS = 'apps/hub/src/migrations';
const RELEASED_SERVER = `${SERVER_MIGRATIONS}/2000-Released.ts`;
const RELEASED_HUB = `${HUB_MIGRATIONS}/2000-Released.ts`;

// Nothing of the developer's own git setup, signing and hooks included, reaches the throwaway repositories.
const GIT_ENVIRONMENT = {
  PATH: process.env['PATH'],
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

const scratchFolders: string[] = [];

afterEach(() => {
  for (const folder of scratchFolders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

function createScratchFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'migration-order-'));
  scratchFolders.push(folder);
  return folder;
}

function git(repository: string, ...gitArguments: string[]): string {
  return execFileSync('git', ['-C', repository, ...gitArguments], {
    encoding: 'utf8',
    env: GIT_ENVIRONMENT,
  }).trim();
}

function writeMigration(repository: string, path: string): void {
  mkdirSync(dirname(join(repository, path)), { recursive: true });
  writeFileSync(join(repository, path), 'export {};\n');
}

function commitAll(repository: string): void {
  git(repository, 'add', '--all');
  git(repository, 'commit', '--quiet', '--allow-empty', '--message', 'change');
}

function createRepository(): string {
  const repository = createScratchFolder();
  git(repository, 'init', '--quiet', '--initial-branch=main');
  mkdirSync(join(repository, 'tools'));
  copyFileSync(
    join(REPOSITORY_ROOT, CHECK_SCRIPT),
    join(repository, CHECK_SCRIPT),
  );
  writeMigration(repository, RELEASED_SERVER);
  writeMigration(repository, RELEASED_HUB);
  commitAll(repository);
  return repository;
}

function createReleasedRepository(): string {
  const repository = createRepository();
  git(repository, 'tag', 'v1.0.0');
  return repository;
}

function cloneShallowlyWithoutTags(origin: string): string {
  const clone = createScratchFolder();
  git(
    clone,
    'clone',
    '--quiet',
    '--depth=1',
    '--no-tags',
    `file://${origin}`,
    '.',
  );
  return clone;
}

function checkOrder(repository: string): { status: number; output: string } {
  const run = spawnSync(join(repository, CHECK_SCRIPT), {
    encoding: 'utf8',
    env: GIT_ENVIRONMENT,
  });
  return { status: run.status ?? -1, output: run.stdout + run.stderr };
}

describe.each([
  ['server', SERVER_MIGRATIONS, RELEASED_SERVER],
  ['hub', HUB_MIGRATIONS, RELEASED_HUB],
])('the migration order check for the %s', (_app, folder, released) => {
  it('refuses a migration older than a released one, saying what to do', () => {
    const repository = createReleasedRepository();
    writeMigration(repository, `${folder}/1000-Late.ts`);

    const result = checkOrder(repository);

    expect(result.status).toBe(1);
    expect(result.output).toContain(
      `${folder}/1000-Late.ts must come after ${released}`,
    );
    expect(result.output).toContain('give each a later timestamp');
  });

  it('passes a migration newer than every released one', () => {
    const repository = createReleasedRepository();
    writeMigration(repository, `${folder}/3000-Next.ts`);

    expect(checkOrder(repository).status).toBe(0);
  });

  it('refuses a migration with the same timestamp as a released one', () => {
    const repository = createReleasedRepository();
    writeMigration(repository, `${folder}/2000-Twin.ts`);

    expect(checkOrder(repository).status).toBe(1);
  });
});

describe('the migration order check', () => {
  it('names every offending file at once', () => {
    const repository = createReleasedRepository();
    writeMigration(repository, `${SERVER_MIGRATIONS}/1000-Late.ts`);
    writeMigration(repository, `${SERVER_MIGRATIONS}/1500-Later.ts`);
    writeMigration(repository, `${HUB_MIGRATIONS}/1000-Late.ts`);

    const { output } = checkOrder(repository);

    expect(output).toContain(`${SERVER_MIGRATIONS}/1000-Late.ts must`);
    expect(output).toContain(`${SERVER_MIGRATIONS}/1500-Later.ts must`);
    expect(output).toContain(`${HUB_MIGRATIONS}/1000-Late.ts must`);
  });

  it('leaves a released migration alone, edited or not', () => {
    const repository = createReleasedRepository();
    appendFileSync(join(repository, RELEASED_SERVER), '// edited\n');

    expect(checkOrder(repository).status).toBe(0);
  });

  it('compares with a release the branch does not contain', () => {
    const repository = createReleasedRepository();
    git(repository, 'switch', '--quiet', '--create', 'branch');
    git(repository, 'switch', '--quiet', 'main');
    writeMigration(repository, `${SERVER_MIGRATIONS}/4000-Released.ts`);
    commitAll(repository);
    git(repository, 'tag', 'v1.1.0');
    git(repository, 'switch', '--quiet', 'branch');
    writeMigration(repository, `${SERVER_MIGRATIONS}/3000-Branch.ts`);

    expect(checkOrder(repository).status).toBe(1);
  });

  it.each([
    ['a pre-release above the last release', 'v1.1.0-rc.1', 1],
    ['a release above its own pre-release', 'v1.0.0-rc.1', 0],
  ])('counts %s', (_case, preReleaseTag, expectedStatus) => {
    const repository = createReleasedRepository();
    writeMigration(repository, `${SERVER_MIGRATIONS}/4000-Candidate.ts`);
    commitAll(repository);
    git(repository, 'tag', preReleaseTag);
    rmSync(join(repository, `${SERVER_MIGRATIONS}/4000-Candidate.ts`));
    writeMigration(repository, `${SERVER_MIGRATIONS}/3000-Branch.ts`);

    expect(checkOrder(repository).status).toBe(expectedStatus);
  });

  it.each([
    ['refuses', 'a late', '1000', 1],
    ['passes', 'a newer', '3000', 0],
  ])(
    '%s a release tagged on the commit that adds %s migration',
    (_verb, _age, timestamp, expectedStatus) => {
      const repository = createReleasedRepository();
      writeMigration(repository, `${SERVER_MIGRATIONS}/${timestamp}-Cut.ts`);
      commitAll(repository);
      git(repository, 'tag', 'v1.1.0');

      expect(checkOrder(repository).status).toBe(expectedStatus);
    },
  );

  it('compares a shallow checkout of a release tag with the release before it', () => {
    const origin = createReleasedRepository();
    writeMigration(origin, `${SERVER_MIGRATIONS}/1000-Late.ts`);
    commitAll(origin);
    git(origin, 'tag', '--annotate', '--message', 'release', 'v1.1.0');
    const checkout = createScratchFolder();
    git(
      checkout,
      'clone',
      '--quiet',
      '--depth=1',
      '--branch=v1.1.0',
      `file://${origin}`,
      '.',
    );

    const result = checkOrder(checkout);

    expect(result.status).toBe(1);
    expect(result.output).toContain(
      `must come after ${RELEASED_SERVER}, released in v1.0.0`,
    );
  });

  it('fetches the latest release into a shallow clone with no tags', () => {
    const origin = createReleasedRepository();
    commitAll(origin);
    const clone = cloneShallowlyWithoutTags(origin);
    writeMigration(clone, `${SERVER_MIGRATIONS}/1000-Late.ts`);

    const result = checkOrder(clone);

    expect(result.output).toContain(`must come after ${RELEASED_SERVER}`);
    expect(git(clone, 'tag', '--list')).toBe('v1.0.0');
    expect(git(clone, 'rev-parse', '--is-shallow-repository')).toBe('true');
  });

  it('keeps the history of a full clone that lacks tags', () => {
    const origin = createReleasedRepository();
    commitAll(origin);
    const clone = createScratchFolder();
    git(clone, 'clone', '--quiet', '--no-tags', `file://${origin}`, '.');

    expect(checkOrder(clone).status).toBe(0);
    expect(git(clone, 'rev-parse', '--is-shallow-repository')).toBe('false');
  });

  it('fails rather than pass unchecked when there is no release tag', () => {
    const clone = cloneShallowlyWithoutTags(createRepository());

    const result = checkOrder(clone);

    expect(result.status).toBe(1);
    expect(result.output).toContain('git fetch --tags');
  });
});
