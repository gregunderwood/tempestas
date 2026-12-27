import { AccessRevocations } from '../common/access-revocations';
import { buildSite } from '../../testing/hub.fixtures';
import type { SiteAccessService, SiteViewer } from './site-access.service';
import {
  SiteConnectionsService,
  SWEEP_INTERVAL_MS,
} from './site-connections.service';

const NORTH = buildSite({ id: 'site-north', slug: 'north-greenhouse' });
const SOUTH = buildSite({ id: 'site-south', slug: 'south-greenhouse' });

function viewerOf(personId: string, site = NORTH): SiteViewer {
  return {
    sessionId: `session-${personId}`,
    personId,
    site,
    accessEndsAt: new Date('2026-12-09T23:00:00.000Z'),
  };
}

describe('SiteConnectionsService', () => {
  let revocations: AccessRevocations;
  let stillLive: Set<SiteViewer>;
  let connections: SiteConnectionsService;

  beforeEach(() => {
    revocations = new AccessRevocations();
    stillLive = new Set();
    const access = {
      isStillLive: async (viewer: SiteViewer) => stillLive.has(viewer),
    } as unknown as SiteAccessService;
    connections = new SiteConnectionsService(revocations, access);
    connections.onModuleInit();
  });

  afterEach(() => connections.onApplicationShutdown());

  it("closes only that person's connections on that site when their grant is revoked", () => {
    const vera = viewerOf('vera');
    const veraOnSouth = viewerOf('vera', SOUTH);
    const nia = viewerOf('nia');
    const closed: string[] = [];
    connections.track(vera, () => closed.push('vera'), 0);
    connections.track(veraOnSouth, () => closed.push('vera-south'), 0);
    connections.track(nia, () => closed.push('nia'), 0);
    revocations.announce({ kind: 'grant', siteId: NORTH.id, personId: 'vera' });
    expect(closed).toEqual(['vera']);
    expect(connections.countOpen()).toBe(2);
  });

  it('closes every connection riding on a session that ends', () => {
    const closed: string[] = [];
    connections.track(viewerOf('vera'), () => closed.push('north'), 0);
    connections.track(viewerOf('vera', SOUTH), () => closed.push('south'), 0);
    revocations.announce({ kind: 'session', sessionId: 'session-vera' });
    expect(closed).toEqual(['north', 'south']);
  });

  it('closes a connection at once when its grant was revoked while its access was being checked', () => {
    const checkedAt = connections.markAccessCheck();
    revocations.announce({ kind: 'grant', siteId: NORTH.id, personId: 'vera' });
    const close = vi.fn();
    connections.track(viewerOf('vera'), close, checkedAt);
    expect(close).toHaveBeenCalledOnce();
    expect(connections.countOpen()).toBe(0);
    const afterwards = vi.fn();
    connections.track(
      viewerOf('vera'),
      afterwards,
      connections.markAccessCheck(),
    );
    expect(afterwards).not.toHaveBeenCalled();
  });

  it('forgets a connection that closed by itself', () => {
    const untrack = connections.track(viewerOf('vera'), vi.fn(), 0);
    untrack();
    expect(connections.countOpen()).toBe(0);
  });

  it('sweeps away connections whose access has lapsed, and keeps the rest', async () => {
    const kept = viewerOf('vera');
    stillLive.add(kept);
    const keptClose = vi.fn();
    const lapsedClose = vi.fn();
    connections.track(kept, keptClose, 0);
    connections.track(viewerOf('nia'), lapsedClose, 0);
    await connections.sweep();
    expect(keptClose).not.toHaveBeenCalled();
    expect(lapsedClose).toHaveBeenCalledOnce();
  });

  it('closes a connection within 30 seconds of its access ending with nothing announced, as when another process removes the site', async () => {
    connections.onApplicationShutdown();
    vi.useFakeTimers();
    try {
      connections.onModuleInit();
      const veraOnNorth = viewerOf('vera');
      const veraOnSouth = viewerOf('vera', SOUTH);
      stillLive.add(veraOnNorth).add(veraOnSouth);
      const closeNorth = vi.fn();
      const closeSouth = vi.fn();
      connections.track(veraOnNorth, closeNorth, 0);
      connections.track(veraOnSouth, closeSouth, 0);
      await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS);
      expect(closeNorth).not.toHaveBeenCalled();
      stillLive.delete(veraOnNorth);
      expect(SWEEP_INTERVAL_MS).toBe(30_000);
      await vi.advanceTimersByTimeAsync(SWEEP_INTERVAL_MS);
      expect(closeNorth).toHaveBeenCalledOnce();
      expect(closeSouth).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes everything still open when the hub shuts down', () => {
    const close = vi.fn();
    connections.track(viewerOf('vera'), close, 0);
    connections.onApplicationShutdown();
    expect(close).toHaveBeenCalledOnce();
  });
});
