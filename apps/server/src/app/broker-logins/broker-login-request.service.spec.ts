import { ConfigService } from '@nestjs/config';
import { HttpException } from '@nestjs/common';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiErrorCode } from '@tempestas/domain';
import type { BrokerLoginState } from './broker-login-request';
import {
  BrokerLoginRequestService,
  UnsettledBrokerLoginException,
} from './broker-login-request.service';
import { BrokerLoginSettings } from './broker-login-settings';

const HELPER_POLL_MILLISECONDS = 5;
const SHORT_WAIT_MILLISECONDS = 600;
const MADE_PASSWORD = 'Abcdefghijklmnopqrstuvwxyz012345';
const REQUEST_LINE_PATTERN =
  /^login-[0-9a-f-]{36} (make|replace|remove) (node|follower) [a-z0-9-]+\n$/;
const STATUS_LEFT_BY_AN_EARLIER_RELEASE = {
  request: 'login-before-the-upgrade',
  action: 'make',
  kind: 'node',
  box: 'elantris',
  login: 'elantris',
  state: 'made',
  reason: '',
};

interface HelperAnswer {
  state: BrokerLoginState;
  reason?: string;
  password?: string | null;
}

let stateFolder: string;
let requestFolder: string;
let passwordFolder: string;
let helperTimer: NodeJS.Timeout | undefined;
let requestsSeen: string[];

beforeEach(() => {
  stateFolder = mkdtempSync(join(tmpdir(), 'broker-logins-'));
  requestFolder = join(stateFolder, 'requests');
  passwordFolder = join(stateFolder, 'passwords');
  mkdirSync(requestFolder, { mode: 0o700 });
  mkdirSync(passwordFolder, { mode: 0o700 });
  requestsSeen = [];
});

afterEach(() => {
  clearInterval(helperTimer);
  helperTimer = undefined;
  rmSync(stateFolder, { recursive: true, force: true });
});

function makeService(
  answerWaitMilliseconds = SHORT_WAIT_MILLISECONDS * 10,
): BrokerLoginRequestService {
  return new BrokerLoginRequestService(
    new BrokerLoginSettings(
      new ConfigService({
        TEMPESTAS_BROKER_LOGIN_FOLDER: stateFolder,
        TEMPESTAS_BROKER_LOGIN_WAIT_MILLISECONDS: String(
          answerWaitMilliseconds,
        ),
      }),
    ),
  );
}

function loginFor(kind: string, machine: string): string {
  return kind === 'node' ? machine : `${machine}-server`;
}

// Stands in for run-broker-login: takes the request away first, then writes the password before the status.
function runFakeHelper(answer: (line: string) => HelperAnswer): void {
  const requestFile = join(requestFolder, 'request');
  helperTimer = setInterval(() => {
    if (!existsSync(requestFile)) {
      return;
    }
    const mode = statSync(requestFile).mode & 0o777;
    const line = readFileSync(requestFile, 'utf8');
    rmSync(requestFile);
    requestsSeen.push(line);
    expect(mode).toBe(0o600);
    const [request, , kind, machine] = line.trimEnd().split(' ');
    const { state, reason = '', password = MADE_PASSWORD } = answer(line);
    if (password !== null && (state === 'made' || state === 'replaced')) {
      writeFileSync(join(passwordFolder, request), `${password}\n`);
    }
    writeStatus({ request, login: loginFor(kind, machine), state, reason });
  }, HELPER_POLL_MILLISECONDS);
}

function writeStatus(status: Record<string, string>): void {
  writeFileSync(
    join(stateFolder, 'status.json'),
    JSON.stringify({ ...status, updatedAt: '2026-12-27T00:00:00Z' }),
  );
}

async function catchRefusal(action: Promise<unknown>): Promise<HttpException> {
  try {
    await action;
  } catch (error: unknown) {
    if (error instanceof HttpException) {
      return error;
    }
    throw error;
  }
  throw new Error('it was not refused');
}

describe('BrokerLoginRequestService', () => {
  it('leaves one well-formed request to make a node login, and hands back the password it reads once and deletes', async () => {
    runFakeHelper(() => ({ state: 'made' }));

    const handedOver = await makeService().makeLogin('node', 'patji');

    expect(handedOver).toEqual({ login: 'patji', password: MADE_PASSWORD });
    expect(requestsSeen).toHaveLength(1);
    expect(requestsSeen[0]).toMatch(REQUEST_LINE_PATTERN);
    expect(requestsSeen[0]).toMatch(/ make node patji\n$/);
    expect(readdirSync(requestFolder)).toEqual([]);
    expect(readdirSync(passwordFolder)).toEqual([]);
  });

  it('asks to replace a follower server’s login, which the helper names after its machine', async () => {
    runFakeHelper(() => ({ state: 'replaced' }));

    const handedOver = await makeService().replaceLogin('follower', 'elantris');

    expect(handedOver.login).toBe('elantris-server');
    expect(requestsSeen[0]).toMatch(/ replace follower elantris\n$/);
    expect(readdirSync(passwordFolder)).toEqual([]);
  });

  it('asks to remove a machine’s login, and reads no password', async () => {
    runFakeHelper(() => ({ state: 'removed' }));

    await expect(
      makeService().removeLogin('node', 'patji'),
    ).resolves.toBeUndefined();

    expect(requestsSeen[0]).toMatch(/ remove node patji\n$/);
  });

  it('replaces a login that is already there when asked to make or replace one', async () => {
    runFakeHelper((line) =>
      line.includes(' make ')
        ? {
            state: 'refused',
            reason: 'patji already has a login; ask to replace it.',
          }
        : { state: 'replaced' },
    );

    await expect(
      makeService().makeOrReplaceLogin('node', 'patji'),
    ).resolves.toEqual({ login: 'patji', password: MADE_PASSWORD });
    expect(requestsSeen[1]).toMatch(/ replace node patji\n$/);
  });

  it('replaces nothing when a make is refused for any other reason', async () => {
    runFakeHelper(() => ({ state: 'refused', reason: 'Not a leader.' }));
    await catchRefusal(makeService().makeOrReplaceLogin('node', 'patji'));
    expect(requestsSeen).toHaveLength(1);
  });

  it('reports the helper’s refusal in its own words, and keeps no password', async () => {
    runFakeHelper(() => ({
      state: 'refused',
      reason: 'patji already has a login; ask to replace it.',
    }));

    const refusal = await catchRefusal(
      makeService().makeLogin('node', 'patji'),
    );

    expect(refusal.getStatus()).toBe(409);
    expect(refusal.getResponse()).toEqual({
      code: ApiErrorCode.BrokerLoginRefused,
      message: 'patji already has a login; ask to replace it.',
    });
    expect(readdirSync(passwordFolder)).toEqual([]);
  });

  it('reports a helper that failed as unavailable', async () => {
    runFakeHelper(() => ({
      state: 'failed',
      reason: 'The broker did not accept its admin login.',
    }));

    const refusal = await catchRefusal(
      makeService().makeLogin('node', 'patji'),
    );

    expect(refusal.getStatus()).toBe(503);
    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.BrokerLoginUnavailable,
      message:
        'The broker-login helper failed: The broker did not accept its admin login.',
    });
  });

  it.each([
    ['upper case and an underscore', 'Bad_Name'],
    ['the admin login', 'tempestas-admin'],
    ['the leader server’s login', 'tempestas-server'],
    ['a name a follower’s login would be tempestas-server for', 'tempestas'],
    ['a name a follower’s login ends in', 'patji-server'],
    ['a space', 'patji node'],
    ['more than 63 characters', 'a'.repeat(64)],
  ])('writes no request for a machine named with %s', async (_why, machine) => {
    runFakeHelper(() => ({ state: 'made' }));

    const refusal = await catchRefusal(
      makeService().makeLogin('node', machine),
    );

    expect(refusal.getStatus()).toBe(400);
    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.ValidationFailed,
    });
    expect(requestsSeen).toEqual([]);
    expect(readdirSync(requestFolder)).toEqual([]);
  });

  // A follower or a machine with no server package has no helper; a request there would wait for nobody.
  it('refuses plainly on a machine with no helper, and leaves nothing', async () => {
    rmSync(requestFolder, { recursive: true });

    const refusal = await catchRefusal(
      makeService().makeLogin('node', 'patji'),
    );

    expect(refusal.getStatus()).toBe(503);
    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.BrokerLoginUnavailable,
      message: expect.stringContaining('has no broker-login helper'),
    });
    expect(existsSync(requestFolder)).toBe(false);
  });

  it('refuses while an earlier request still waits, and leaves that one as it is', async () => {
    writeFileSync(join(requestFolder, 'request'), 'earlier\n');

    const refusal = await catchRefusal(
      makeService().makeLogin('node', 'patji'),
    );

    expect(refusal.getStatus()).toBe(503);
    expect(readFileSync(join(requestFolder, 'request'), 'utf8')).toBe(
      'earlier\n',
    );
  });

  it('withdraws its request when the helper does not answer in time', async () => {
    const refusal = await catchRefusal(
      makeService(SHORT_WAIT_MILLISECONDS).makeLogin('node', 'patji'),
    );

    expect(refusal.getStatus()).toBe(503);
    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.BrokerLoginUnavailable,
      message: expect.stringContaining('did not answer'),
    });
    expect(readdirSync(requestFolder)).toEqual([]);
    expect(refusal).not.toBeInstanceOf(UnsettledBrokerLoginException);
  });

  it('says the login is unsettled when the helper took the request and never answered', async () => {
    const requestFile = join(requestFolder, 'request');
    helperTimer = setInterval(
      () => rmSync(requestFile, { force: true }),
      HELPER_POLL_MILLISECONDS,
    );

    const refusal = await catchRefusal(
      makeService(SHORT_WAIT_MILLISECONDS).makeLogin('node', 'patji'),
    );

    expect(refusal).toBeInstanceOf(UnsettledBrokerLoginException);
    expect(refusal.getStatus()).toBe(503);
  });

  it('waits for the answer to its own request, not one the helper gave before', async () => {
    writeStatus({
      request: 'login-earlier',
      login: 'patji',
      state: 'refused',
      reason: 'an older answer',
    });
    runFakeHelper(() => ({ state: 'made' }));

    await expect(makeService().makeLogin('node', 'patji')).resolves.toEqual({
      login: 'patji',
      password: MADE_PASSWORD,
    });
  });

  it('makes a login after an upgrade, beside a status an earlier release left about another machine', async () => {
    writeStatus(STATUS_LEFT_BY_AN_EARLIER_RELEASE);
    runFakeHelper(() => ({ state: 'made' }));

    await expect(makeService().makeLogin('node', 'patji')).resolves.toEqual({
      login: 'patji',
      password: MADE_PASSWORD,
    });
  });

  it('never takes a status an earlier release left for an answer', async () => {
    writeStatus(STATUS_LEFT_BY_AN_EARLIER_RELEASE);

    const refusal = await catchRefusal(
      makeService(SHORT_WAIT_MILLISECONDS).makeLogin('node', 'patji'),
    );

    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.BrokerLoginUnavailable,
      message: expect.stringContaining('did not answer'),
    });
    expect(JSON.stringify(refusal.getResponse())).not.toContain('elantris');
  });

  it.each([
    ['no password file', null],
    ['a password the helper could not have made', 'short; rm -rf /'],
  ])(
    'reports a made login with %s as unavailable, and deletes what was there',
    async (_why, password) => {
      runFakeHelper(() => ({ state: 'made', password }));

      const refusal = await catchRefusal(
        makeService().makeLogin('node', 'patji'),
      );

      expect(refusal.getStatus()).toBe(503);
      expect(readdirSync(passwordFolder)).toEqual([]);
    },
  );

  it('asks one at a time, so two requests at once are both answered', async () => {
    runFakeHelper(() => ({ state: 'made' }));
    const service = makeService();

    const answers = await Promise.all([
      service.makeLogin('node', 'patji'),
      service.makeLogin('node', 'braize'),
    ]);

    expect(answers.map((answer) => answer.login)).toEqual(['patji', 'braize']);
    expect(requestsSeen).toHaveLength(2);
  });

  it('carries on after a refusal, with the next request answered', async () => {
    const states: BrokerLoginState[] = ['refused', 'made'];
    runFakeHelper(() => ({ state: states.shift() ?? 'failed' }));
    const service = makeService();

    const refused = catchRefusal(service.makeLogin('node', 'patji'));
    const made = service.makeLogin('node', 'braize');

    expect((await refused).getStatus()).toBe(409);
    await expect(made).resolves.toMatchObject({ login: 'braize' });
  });

  // One handed over after its asker gave up would otherwise wait on the machine with nobody to read it.
  it('deletes a password nobody claimed before it asks again', async () => {
    writeFileSync(
      join(passwordFolder, 'login-abandoned'),
      `${MADE_PASSWORD}\n`,
    );
    runFakeHelper(() => ({ state: 'removed' }));

    await makeService().removeLogin('node', 'patji');

    expect(readdirSync(passwordFolder)).toEqual([]);
  });
});
