import {
  createHubRepositories,
  type HubRepositories,
} from '../../testing/hub.fixtures';
import {
  SIGN_IN_ATTEMPT_LIFETIME_MS,
  SignInAttemptsService,
} from './sign-in-attempts.service';

describe('SignInAttemptsService', () => {
  let tables: HubRepositories;
  let attempts: SignInAttemptsService;

  beforeEach(() => {
    tables = createHubRepositories();
    attempts = new SignInAttemptsService(
      tables.attempts.asRepository(),
      tables.clock,
    );
  });

  it('remembers a fresh state, nonce and verifier, keyed by a hash of the state', async () => {
    const request = await attempts.begin();
    expect(request.state).not.toBe(request.nonce);
    expect(tables.attempts.rows[0].stateHash).not.toBe(request.state);
    expect(await attempts.take(request.state)).toEqual(request);
  });

  it('hands an attempt out once', async () => {
    const request = await attempts.begin();
    await attempts.take(request.state);
    expect(await attempts.take(request.state)).toBeNull();
  });

  it('refuses an unknown state', async () => {
    expect(await attempts.take('a-state-nobody-was-given')).toBeNull();
  });

  it('refuses an expired attempt and forgets expired ones when the next begins', async () => {
    const stale = await attempts.begin();
    tables.clock.advanceMilliseconds(SIGN_IN_ATTEMPT_LIFETIME_MS);
    expect(await attempts.take(stale.state)).toBeNull();
    const old = await attempts.begin();
    tables.clock.advanceMilliseconds(SIGN_IN_ATTEMPT_LIFETIME_MS + 1);
    await attempts.begin();
    expect(tables.attempts.rows).toHaveLength(1);
    expect(await attempts.take(old.state)).toBeNull();
  });
});
