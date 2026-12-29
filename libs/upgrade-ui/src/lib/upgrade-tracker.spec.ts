import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ReleaseStatus, UpgradeAccepted } from '@tempestas/domain';
import {
  CONTAINER_HUB_UPGRADE_SUBJECT,
  NEVER_TAKEN_AFTER_MILLISECONDS,
} from '@tempestas/system-upgrade';
import {
  WAITING_CHECK_MILLISECONDS,
  injectUpgradeTracker,
  type UpgradeTracker,
} from './upgrade-tracker';

const PRESSED_AT = new Date('2026-12-26T16:00:00.000Z');

const ACCEPTED: UpgradeAccepted = {
  request: null,
  release: '0.6.0',
  requestedAt: PRESSED_AT.toISOString(),
  unitRequest: null,
};

const IDLE: ReleaseStatus = {
  runningVersion: '0.5.0',
  available: null,
  isNewerAvailable: true,
  sourceProblem: null,
  readAt: null,
  mirrorSync: null,
  lastUpgrade: null,
  isUpgradeRunning: false,
  pendingUpgrade: null,
  upgradeUnit: null,
  unitFirstUpgrade: null,
};

const REFUSED: ReleaseStatus = {
  ...IDLE,
  lastUpgrade: {
    request: null,
    release: '0.6.0',
    package: null,
    version: null,
    state: 'refused',
    reason: 'v0.6.0 was never staged on this host.',
    packages: [],
    updatedAt: '2026-12-26T16:00:00Z',
  },
};

describe('injectUpgradeTracker', () => {
  const release = signal<ReleaseStatus | null>(IDLE);
  const isConnected = signal(true);
  let tracker: UpgradeTracker;

  beforeEach(() => {
    vi.useFakeTimers({ now: PRESSED_AT });
    release.set(IDLE);
    isConnected.set(true);
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    tracker = TestBed.runInInjectionContext(() =>
      injectUpgradeTracker({
        release,
        isConnected,
        subject: signal(CONTAINER_HUB_UPGRADE_SUBJECT),
      }),
    );
    TestBed.tick();
  });

  afterEach(() => vi.useRealTimers());

  it('sees an outcome that arrived before the press was answered', () => {
    release.set(REFUSED);
    TestBed.tick();
    tracker.start(ACCEPTED, '0.5.0');

    expect(tracker.progress()).toMatchObject({
      state: 'refused',
      reason: 'v0.6.0 was never staged on this host.',
    });
  });

  it('gives up on a request nobody takes, though no new status is pushed', () => {
    tracker.start(ACCEPTED, '0.5.0');
    vi.advanceTimersByTime(WAITING_CHECK_MILLISECONDS);
    expect(tracker.progress()?.state).toBe('requested');

    vi.advanceTimersByTime(NEVER_TAKEN_AFTER_MILLISECONDS);
    expect(tracker.progress()).toMatchObject({
      state: 'failed',
      reason: CONTAINER_HUB_UPGRADE_SUBJECT.neverTakenReason,
    });
  });

  it('keeps saying the app restarts while the connection is down', () => {
    tracker.start(ACCEPTED, '0.5.0');
    isConnected.set(false);
    TestBed.tick();
    vi.advanceTimersByTime(NEVER_TAKEN_AFTER_MILLISECONDS);

    expect(tracker.progress()?.state).toBe('restarting');
  });
});
