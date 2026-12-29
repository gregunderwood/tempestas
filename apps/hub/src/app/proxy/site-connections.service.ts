import {
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import {
  type AccessRevocation,
  AccessRevocations,
} from '../common/access-revocations';
import { MILLISECONDS_PER_SECOND } from '../common/time-units';
import { SiteAccessService, type SiteViewer } from './site-access.service';

// A backstop for access that lapses rather than being revoked, such as the site cookie's own expiry.
export const SWEEP_INTERVAL_MS = 30 * MILLISECONDS_PER_SECOND;
// Enough to cover any request between its access check and its connection opening.
const REMEMBERED_REVOCATIONS = 1_000;

interface OpenConnection {
  viewer: SiteViewer;
  close: () => void;
}

interface NumberedRevocation {
  number: number;
  revocation: AccessRevocation;
}

/** Every proxied socket and request still open, so ending someone's access closes them at once. */
@Injectable()
export class SiteConnectionsService
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(SiteConnectionsService.name);
  private readonly open = new Set<OpenConnection>();
  private readonly recentRevocations: NumberedRevocation[] = [];
  private revocationCount = 0;
  private stopListening?: () => void;
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly revocations: AccessRevocations,
    private readonly access: SiteAccessService,
  ) {}

  onModuleInit(): void {
    this.stopListening = this.revocations.subscribe((revocation) =>
      this.closeEndedBy(revocation),
    );
    this.sweepTimer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  onApplicationShutdown(): void {
    this.stopListening?.();
    clearInterval(this.sweepTimer);
    for (const connection of [...this.open]) {
      this.closeConnection(connection);
    }
  }

  /** Taken before a request's access check, so a revoke announced during the check still reaches it. */
  markAccessCheck(): number {
    return this.revocationCount;
  }

  /** Returns what to call once the connection has closed by itself. */
  track(viewer: SiteViewer, close: () => void, checkedAt: number): () => void {
    const connection: OpenConnection = { viewer, close };
    if (this.isRevokedSince(viewer, checkedAt)) {
      close();
      return () => undefined;
    }
    this.open.add(connection);
    return () => this.open.delete(connection);
  }

  countOpen(): number {
    return this.open.size;
  }

  async sweep(): Promise<void> {
    for (const connection of [...this.open]) {
      const isLive = await this.access
        .isStillLive(connection.viewer)
        .catch(() => false);
      if (!isLive) {
        this.closeConnection(connection);
      }
    }
  }

  private closeEndedBy(revocation: AccessRevocation): void {
    this.revocationCount += 1;
    this.recentRevocations.push({ number: this.revocationCount, revocation });
    if (this.recentRevocations.length > REMEMBERED_REVOCATIONS) {
      this.recentRevocations.shift();
    }
    const ended = [...this.open].filter((connection) =>
      isEndedBy(revocation, connection.viewer),
    );
    for (const connection of ended) {
      this.closeConnection(connection);
    }
    if (ended.length > 0) {
      this.logger.log(`Closed ${ended.length} site connection(s) on revoke`);
    }
  }

  private isRevokedSince(viewer: SiteViewer, checkedAt: number): boolean {
    return this.recentRevocations.some(
      ({ number, revocation }) =>
        number > checkedAt && isEndedBy(revocation, viewer),
    );
  }

  private closeConnection(connection: OpenConnection): void {
    this.open.delete(connection);
    connection.close();
  }
}

function isEndedBy(revocation: AccessRevocation, viewer: SiteViewer): boolean {
  if (revocation.kind === 'session') {
    return revocation.sessionId === viewer.sessionId;
  }
  return (
    revocation.siteId === viewer.site.id &&
    revocation.personId === viewer.personId
  );
}
