import { Logger } from '@nestjs/common';
import { createServer as createHttpServer } from 'node:http';
import {
  type AddressInfo,
  createServer,
  type Server,
  type Socket,
} from 'node:net';
import {
  type RunningFakeLeader,
  startFakeLeader,
} from '../../testing/fake-leader';
import type { FakeLeaderHealth } from '../../testing/fake-leader-answers';
import {
  buildHubConfig,
  buildSite,
  createHubRepositories,
  type HubRepositories,
  SIGN_IN_INSTANT,
} from '../../testing/hub.fixtures';
import type { HubConfig } from '../config/hub-config';
import { QueryFailedError } from 'typeorm';
import type { SiteHealthEntity } from './models';
import { SiteHealthService } from './site-health.service';

const LEADER_ADDRESS = '127.0.0.1';
const SHORT_TIMEOUT_MS = 200;
const SHORT_INTERVAL_MS = 50;
const ONLY_HEADERS_THE_HUB_SENDS = ['accept', 'connection', 'host'];
const BEHIND_A_RELEASE: FakeLeaderHealth = {
  productVersion: '0.3.0',
  availableRelease: '0.4.0',
  reportedFields: 'hub-contract-and-release',
};
const TOO_OLD_TO_SAY: FakeLeaderHealth = {
  productVersion: '0.2.0',
  availableRelease: null,
  reportedFields: 'none',
};
const CONTRACT_WITHOUT_RELEASE: FakeLeaderHealth = {
  productVersion: '0.4.0',
  availableRelease: null,
  reportedFields: 'hub-contract',
};

const A_FEW_SECONDS_MS = 3_000;
const UNREACHABLE_BEFORE: SiteHealthEntity = {
  siteId: 'site-taldain',
  isReachable: false,
  checkedAt: SIGN_IN_INSTANT,
  lastSeenAt: null,
  productVersion: null,
  hubContract: null,
  availableRelease: null,
  reportsRelease: false,
};

const SITE_IS_GONE = new QueryFailedError(
  'INSERT INTO site_health',
  [],
  Object.assign(new Error('violates foreign key constraint'), {
    code: '23503',
  }),
);

describe('SiteHealthService, reading leaders over the tailnet', () => {
  const leaders: RunningFakeLeader[] = [];
  const silentServers: Server[] = [];
  let tables: HubRepositories;
  let config: HubConfig;
  let health: SiteHealthService;

  beforeEach(() => {
    tables = createHubRepositories();
    tables.sites.rows.push(buildSite({ leaderAddress: LEADER_ADDRESS }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    health?.onModuleDestroy();
    await Promise.all(leaders.splice(0).map((leader) => leader.stop()));
    await Promise.all(
      silentServers
        .splice(0)
        .map(
          (server) =>
            new Promise<void>((resolve) => server.close(() => resolve())),
        ),
    );
  });

  async function startLeader(
    leaderHealth: FakeLeaderHealth,
  ): Promise<RunningFakeLeader> {
    const leader = await startFakeLeader({
      host: LEADER_ADDRESS,
      health: leaderHealth,
    });
    leaders.push(leader);
    useLeaderPort(leader.port);
    return leader;
  }

  async function startLeaderOn(port: number): Promise<RunningFakeLeader> {
    const leader = await startFakeLeader({
      host: LEADER_ADDRESS,
      port,
      health: BEHIND_A_RELEASE,
    });
    leaders.push(leader);
    return leader;
  }

  async function stopLeader(leader: RunningFakeLeader): Promise<void> {
    leaders.splice(leaders.indexOf(leader), 1);
    await leader.stop();
  }

  function watchTheLog() {
    return vi.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
  }

  /** Holds a round between a leader's answer and keeping it. */
  function holdStoredReads(): { held: unknown[]; release: () => void } {
    const held: unknown[] = [];
    let release: () => void = () => undefined;
    const isReleased = new Promise<void>((resolve) => (release = resolve));
    const keepHealth = tables.siteHealth.upsert.bind(tables.siteHealth);
    vi.spyOn(tables.siteHealth, 'upsert').mockImplementation(
      async (record, conflictColumns) => {
        held.push(record);
        await isReleased;
        await keepHealth(record, conflictColumns);
      },
    );
    return { held, release: () => release() };
  }

  function useLeaderPort(port: number): void {
    config = buildHubConfig({
      leaderPort: port,
      siteHealthTimeoutMs: SHORT_TIMEOUT_MS,
      siteHealthIntervalMs: SHORT_INTERVAL_MS,
    });
    health = new SiteHealthService(
      config,
      tables.sites.asRepository(),
      tables.siteHealth.asRepository(),
      tables.clock,
    );
  }

  // The in-memory table gives every row an id, which site_health has no column for.
  function storedHealth(): unknown {
    const { id: _id, ...record } = tables.siteHealth.rows[0] as object & {
      id?: string;
    };
    return record;
  }

  it('keeps what a reachable leader reports: its version, contract and the release its source offers', async () => {
    await startLeader(BEHIND_A_RELEASE);
    await health.refreshAll();
    expect(storedHealth()).toEqual({
      siteId: 'site-taldain',
      isReachable: true,
      checkedAt: tables.clock.now(),
      lastSeenAt: tables.clock.now(),
      productVersion: '0.3.0',
      hubContract: '1.1',
      availableRelease: '0.4.0',
      reportsRelease: true,
    });
  });

  it('asks the leader for nothing but GET /api/health, with no session, cookie or hub role header', async () => {
    const leader = await startLeader(BEHIND_A_RELEASE);
    await health.refreshAll();
    await health.refreshAll();
    expect(leader.requests).toHaveLength(2);
    for (const request of leader.requests) {
      expect(request).toMatchObject({
        method: 'GET',
        path: '/api/health',
        isUpgrade: false,
      });
      expect(Object.keys(request.headers).sort()).toEqual(
        ONLY_HEADERS_THE_HUB_SENDS,
      );
      expect(request.headers.host).toBe(`${LEADER_ADDRESS}:${leader.port}`);
    }
  });

  it('reads a leader too old to report hubContract or release as contract 1.0 with no release known', async () => {
    await startLeader(TOO_OLD_TO_SAY);
    await health.refreshAll();
    expect(storedHealth()).toMatchObject({
      isReachable: true,
      productVersion: '0.2.0',
      hubContract: '1.0',
      availableRelease: null,
      reportsRelease: false,
    });
  });

  it('reads a contract-1.1 leader that does not report release, as v0.4.0 does, with its version and no release known', async () => {
    await startLeader(CONTRACT_WITHOUT_RELEASE);
    await health.refreshAll();
    expect(storedHealth()).toMatchObject({
      isReachable: true,
      productVersion: '0.4.0',
      hubContract: '1.1',
      availableRelease: null,
      reportsRelease: false,
    });
  });

  it('marks a site whose leader stops answering unreachable, keeping when it was last seen and what it said', async () => {
    const leader = await startLeader(BEHIND_A_RELEASE);
    await health.refreshAll();
    const seenAt = tables.clock.now();
    await leader.stop();
    leaders.splice(leaders.indexOf(leader), 1);
    tables.clock.advanceMilliseconds(60_000);
    await health.refreshAll();
    expect(storedHealth()).toEqual({
      siteId: 'site-taldain',
      isReachable: false,
      checkedAt: tables.clock.now(),
      lastSeenAt: seenAt,
      productVersion: '0.3.0',
      hubContract: '1.1',
      availableRelease: '0.4.0',
      reportsRelease: true,
    });
  });

  it('records a site it has never reached as unreachable and never seen', async () => {
    const leader = await startLeader(BEHIND_A_RELEASE);
    await leader.stop();
    leaders.splice(0);
    await health.refreshAll();
    expect(storedHealth()).toMatchObject({
      isReachable: false,
      lastSeenAt: null,
      productVersion: null,
      hubContract: null,
    });
  });

  it('gives up on a leader that holds the connection open without answering', async () => {
    const heldConnections: Socket[] = [];
    const silent = createServer((connection) =>
      heldConnections.push(connection),
    );
    silentServers.push(silent);
    await new Promise<void>((resolve) =>
      silent.listen(0, LEADER_ADDRESS, () => resolve()),
    );
    useLeaderPort((silent.address() as AddressInfo).port);
    const startedAt = Date.now();
    await health.refreshAll();
    expect(Date.now() - startedAt).toBeLessThan(SHORT_TIMEOUT_MS * 10);
    expect(storedHealth()).toMatchObject({ isReachable: false });
    heldConnections.forEach((connection) => connection.destroy());
  });

  it('never shows a site unreachable for one lost answer followed by a good one', async () => {
    let requestCount = 0;
    const leaderLosingItsSecondAnswer = createHttpServer(
      (request, response) => {
        requestCount += 1;
        if (requestCount === 2) {
          request.socket.destroy();
          return;
        }
        response.end(
          JSON.stringify({ productVersion: '0.4.0', hubContract: '1.1' }),
        );
      },
    );
    silentServers.push(leaderLosingItsSecondAnswer);
    await new Promise<void>((resolve) =>
      leaderLosingItsSecondAnswer.listen(0, LEADER_ADDRESS, () => resolve()),
    );
    useLeaderPort((leaderLosingItsSecondAnswer.address() as AddressInfo).port);
    await health.refreshAll();
    const announced = vi.fn();
    health.onChange(announced);

    await health.refreshAll();
    expect(storedHealth()).toMatchObject({
      isReachable: true,
      productVersion: '0.4.0',
    });
    expect(announced).not.toHaveBeenCalled();
  });

  describe('when a leader does not answer', () => {
    it('tries once more before it stores or announces anything, and no more than once', async () => {
      const leader = await startLeader(BEHIND_A_RELEASE);
      await health.refreshAll();
      leader.changeHealth({ reportedFields: 'none' });
      leader.dropNextHealthRead();
      const stored = vi.spyOn(tables.siteHealth, 'upsert');
      const logged = watchTheLog();

      await health.refreshAll();
      expect(leader.requests).toHaveLength(3);
      expect(stored).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ isReachable: true, hubContract: '1.0' }),
        ['siteId'],
      );
      expect(logged).not.toHaveBeenCalled();
    });

    it('does not try a site again that is already known to be unreachable', async () => {
      const leader = await startLeader(BEHIND_A_RELEASE);
      tables.siteHealth.rows.push(UNREACHABLE_BEFORE);
      leader.dropNextHealthRead();

      await health.refreshAll();
      expect(leader.requests).toHaveLength(1);
      expect(storedHealth()).toMatchObject({ isReachable: false });
    });

    it('logs the site’s slug and the reason once, until the reason changes or the site answers', async () => {
      const logged = watchTheLog();
      const leader = await startLeader(BEHIND_A_RELEASE);
      const { port } = leader;
      await stopLeader(leader);
      await health.refreshAll();
      await health.refreshAll();
      const refused = 'Cannot reach taldain: refused the connection';
      expect(logged.mock.calls).toEqual([[refused]]);

      const back = await startLeaderOn(port);
      back.dropNextHealthRead();
      await health.refreshAll();
      expect(logged.mock.calls).toEqual([
        [refused],
        ['Cannot reach taldain: the connection failed (ECONNRESET)'],
      ]);

      await health.refreshAll();
      expect(storedHealth()).toMatchObject({ isReachable: true });
      await stopLeader(back);
      await health.refreshAll();
      expect(logged).toHaveBeenCalledTimes(3);
      expect(logged).toHaveBeenLastCalledWith(refused);
    });
  });

  describe('when reads overlap', () => {
    it('begins a fresh round after the one under way, whose older answer never lands on the newer', async () => {
      const leader = await startLeader(BEHIND_A_RELEASE);
      const answers = holdStoredReads();
      const older = health.refreshAll();
      await vi.waitFor(() => expect(answers.held).toHaveLength(1));

      leader.changeHealth({ reportedFields: 'none' });
      const atThePress = health.refreshAll();
      expect(leader.requests).toHaveLength(1);
      answers.release();
      await Promise.all([older, atThePress]);
      expect(leader.requests).toHaveLength(2);
      expect(storedHealth()).toMatchObject({ hubContract: '1.0' });
    });

    it('still begins the fresh round when the one under way fails', async () => {
      const leader = await startLeader(BEHIND_A_RELEASE);
      vi.spyOn(tables.siteHealth, 'upsert').mockRejectedValueOnce(
        new Error('the database is away'),
      );
      const older = health.refreshAll();
      const failed = expect(older).rejects.toThrow('the database is away');
      await vi.waitFor(() => expect(leader.requests).toHaveLength(1));

      await health.refreshAll();
      await failed;
      expect(storedHealth()).toMatchObject({ isReachable: true });
    });

    it('asks each site once for all the presses waiting on the same fresh round', async () => {
      const leader = await startLeader(BEHIND_A_RELEASE);
      await Promise.all([
        health.refreshAll(),
        health.refreshAll(),
        health.refreshAll(),
      ]);
      expect(leader.requests).toHaveLength(1);
    });
  });

  describe('checking again for the owner', () => {
    it('joins a round under way', async () => {
      const leader = await startLeader(BEHIND_A_RELEASE);
      const answers = holdStoredReads();
      const underWay = health.refreshAll();
      await vi.waitFor(() => expect(answers.held).toHaveLength(1));
      const checks = [health.checkAgain(), health.checkAgain()];
      answers.release();

      expect(await Promise.all(checks)).toEqual([true, true]);
      await underWay;
      expect(leader.requests).toHaveLength(1);
    });

    it('asks no site again within a few seconds of the last check, then does', async () => {
      const leader = await startLeader(BEHIND_A_RELEASE);
      expect(await health.checkAgain()).toBe(true);
      expect(await health.checkAgain()).toBe(false);
      tables.clock.advanceMilliseconds(A_FEW_SECONDS_MS - 1);
      expect(await health.checkAgain()).toBe(false);
      expect(leader.requests).toHaveLength(1);

      tables.clock.advanceMilliseconds(1);
      expect(await health.checkAgain()).toBe(true);
      expect(leader.requests).toHaveLength(2);
    });

    it('starts its own check straight after joining a round it did not start', async () => {
      const leader = await startLeader(BEHIND_A_RELEASE);
      const startedByTheTimer = health.refreshAll();
      expect(await health.checkAgain()).toBe(true);
      await startedByTheTimer;
      expect(leader.requests).toHaveLength(1);

      expect(await health.checkAgain()).toBe(true);
      expect(await health.checkAgain()).toBe(false);
      expect(leader.requests).toHaveLength(2);
    });

    it('fails again, asking no site, within a few seconds of a check that failed', async () => {
      const leader = await startLeader(BEHIND_A_RELEASE);
      vi.spyOn(tables.siteHealth, 'upsert').mockRejectedValueOnce(
        new Error('the database is away'),
      );
      await expect(health.checkAgain()).rejects.toThrow('the database is away');
      await expect(health.checkAgain()).rejects.toThrow('the database is away');
      expect(leader.requests).toHaveLength(1);

      tables.clock.advanceMilliseconds(A_FEW_SECONDS_MS);
      expect(await health.checkAgain()).toBe(true);
      expect(leader.requests).toHaveLength(2);
    });

    it('checks when the clock was set back since the last one', async () => {
      const leader = await startLeader(BEHIND_A_RELEASE);
      await health.checkAgain();
      tables.clock.advanceMilliseconds(-60_000);
      expect(await health.checkAgain()).toBe(true);
      expect(leader.requests).toHaveLength(2);
    });
  });

  it('says it changed only when what a site reports changes, not each time it is seen again', async () => {
    const leader = await startLeader(BEHIND_A_RELEASE);
    const announced = vi.fn();
    health.onChange(announced);
    await health.refreshAll();
    expect(announced).toHaveBeenCalledTimes(1);
    tables.clock.advanceMilliseconds(60_000);
    await health.refreshAll();
    expect(announced).toHaveBeenCalledTimes(1);
    leader.changeHealth({ productVersion: '0.4.0', availableRelease: null });
    await health.refreshAll();
    expect(announced).toHaveBeenCalledTimes(2);
    expect(storedHealth()).toMatchObject({
      productVersion: '0.4.0',
      availableRelease: null,
    });
  });

  it('says it changed when a site is removed, though no other site reports anything new', async () => {
    await startLeader(BEHIND_A_RELEASE);
    tables.sites.rows.push(
      buildSite({
        id: 'site-south',
        slug: 'south-greenhouse',
        leaderAddress: LEADER_ADDRESS,
      }),
    );
    await health.refreshAll();
    const announced = vi.fn();
    health.onChange(announced);
    await health.refreshAll();
    expect(announced).not.toHaveBeenCalled();
    await tables.sites.delete({ id: 'site-south' });
    await health.refreshAll();
    expect(announced).toHaveBeenCalledTimes(1);
    await health.refreshAll();
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it('still keeps and announces the other sites when one is removed while its leader is read', async () => {
    const leader = await startLeader(BEHIND_A_RELEASE);
    tables.sites.rows.push(
      buildSite({
        id: 'site-south',
        slug: 'south-greenhouse',
        leaderAddress: LEADER_ADDRESS,
      }),
    );
    await health.refreshAll();
    const announced = vi.fn();
    health.onChange(announced);
    leader.changeHealth({ productVersion: '0.4.0', availableRelease: null });
    await tables.siteHealth.delete({ siteId: 'site-south' });
    const keepHealth = tables.siteHealth.upsert.bind(tables.siteHealth);
    vi.spyOn(tables.siteHealth, 'upsert').mockImplementation(
      async (record, conflictColumns) => {
        if (record.siteId === 'site-south') {
          throw SITE_IS_GONE;
        }
        await keepHealth(record, conflictColumns);
      },
    );
    await health.refreshAll();
    expect(announced).toHaveBeenCalledTimes(1);
    expect(tables.siteHealth.rows).toMatchObject([
      { siteId: 'site-taldain', productVersion: '0.4.0' },
    ]);
  });

  it('fails the round when the database refuses a record for any other reason', async () => {
    await startLeader(BEHIND_A_RELEASE);
    vi.spyOn(tables.siteHealth, 'upsert').mockRejectedValueOnce(
      new Error('the database is away'),
    );
    await expect(health.refreshAll()).rejects.toThrow('the database is away');
  });

  it('keeps announcing to the other listeners when one fails', async () => {
    await startLeader(BEHIND_A_RELEASE);
    const after = vi.fn();
    health.onChange(() => {
      throw new Error('a listener broke');
    });
    health.onChange(after);
    await health.refreshAll();
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('reads nothing until started, then reads at once and again on every interval', async () => {
    const leader = await startLeader(BEHIND_A_RELEASE);
    await sleep(SHORT_INTERVAL_MS * 2);
    expect(leader.requests).toHaveLength(0);
    health.startReading();
    health.startReading();
    await waitUntil(() => leader.requests.length >= 3);
    health.onModuleDestroy();
    const readsWhenStopped = leader.requests.length;
    await sleep(SHORT_INTERVAL_MS * 3);
    expect(leader.requests.length).toBeLessThanOrEqual(readsWhenStopped + 1);
  });

  it('keeps reading on schedule when the database fails one round', async () => {
    const leader = await startLeader(BEHIND_A_RELEASE);
    const failing = vi
      .spyOn(tables.siteHealth, 'find')
      .mockRejectedValueOnce(new Error('the database is away'));
    health.startReading();
    await waitUntil(() => leader.requests.length >= 1);
    expect(failing).toHaveBeenCalled();
    await waitUntil(() => tables.siteHealth.rows.length === 1);
  });
});

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitUntil(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('The condition never held');
    }
    await sleep(10);
  }
}
