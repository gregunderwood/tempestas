import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { HUB_LIVE_EVENTS, HUB_LIVE_SOCKET_PATH } from '@tempestas/domain';
import { Server as EngineServer } from 'engine.io';
import { Server as SocketServer, type Socket } from 'socket.io';
import { ACCESS_COOKIE } from '../auth/session-cookies';
import { SessionsService } from '../auth/sessions.service';
import {
  type AccessRevocation,
  AccessRevocations,
} from '../common/access-revocations';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import type { PersonEntity } from '../people/models';
import { readCookieFromHeader } from '../proxy/site-cookie';
import { isUnderSiteOrigin } from './site-address';
import { SiteHealthService } from './site-health.service';
import { SitesService } from './sites.service';

const ADDRESS_BASE = 'http://hub.invalid';
// hub-web sends nothing up the feed, so anything larger than a ping is not hub-web.
const MAXIMUM_MESSAGE_BYTES = 1_024;

/** Something only the hub's owner is told over the feed: read at each push, for a person checked at that push. */
export interface OwnerTopic {
  event: string;
  read: () => unknown;
}

interface FeedWatcher {
  socket: Socket;
  sessionId: string;
  personId: string;
}

/**
 * Pushes each signed-in person the sites list they may see, whenever a health read finds it changed.
 * It is the hub's own socket, on the hub's own address only; a site's subdomain never reaches it.
 */
@Injectable()
export class SitesFeed implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SitesFeed.name);
  private readonly sessionsByRequest = new WeakMap<IncomingMessage, string>();
  private readonly watchers = new Map<string, FeedWatcher>();
  private readonly engine = new EngineServer({
    transports: ['websocket'],
    maxHttpBufferSize: MAXIMUM_MESSAGE_BYTES,
    allowRequest: (request, decide) => {
      void this.admit(request).then(
        (isAdmitted) => decide(null, isAdmitted),
        () => decide(null, false),
      );
    },
  });
  private readonly sockets = new SocketServer({ serveClient: false });
  private readonly ownerTopics: OwnerTopic[] = [];
  private readonly unsubscribes: (() => void)[] = [];

  constructor(
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    private readonly sessions: SessionsService,
    private readonly sites: SitesService,
    private readonly health: SiteHealthService,
    private readonly revocations: AccessRevocations,
  ) {}

  onModuleInit(): void {
    this.sockets.bind(this.engine);
    this.sockets.on('connection', (socket) => {
      this.watch(socket).catch((error: unknown) => {
        this.logger.warn(`Opening the sites feed failed: ${String(error)}`);
        socket.disconnect(true);
      });
    });
    this.unsubscribes.push(
      this.health.onChange(() => void this.pushToEveryone()),
      this.revocations.subscribe((revocation) =>
        this.followRevocation(revocation),
      ),
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.unsubscribes.forEach((unsubscribe) => unsubscribe());
    await this.sockets.close();
  }

  addOwnerTopic(topic: OwnerTopic): void {
    this.ownerTopics.push(topic);
  }

  async pushToOwners(topic: OwnerTopic): Promise<void> {
    await Promise.all(
      [...this.watchers.values()].map((watcher) =>
        this.pushOwnerTopics(watcher, [topic]),
      ),
    );
  }

  isFeedUpgrade(request: IncomingMessage): boolean {
    return isSitesFeedUpgrade(request, this.config.siteOrigin);
  }

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.engine.handleUpgrade(request, socket, head);
  }

  countWatchers(): number {
    return this.watchers.size;
  }

  // A sibling subdomain is same-site and would carry the Lax cookie, so only the hub's own pages may open it.
  private async admit(request: IncomingMessage): Promise<boolean> {
    if (request.headers.origin !== this.config.publicOrigin.origin) {
      return false;
    }
    const sessionId = this.sessions.readSessionId(
      readCookieFromHeader(request.headers.cookie, ACCESS_COOKIE),
    );
    const person = sessionId
      ? await this.sessions.findSignedInPerson(sessionId)
      : null;
    if (!sessionId || !person) {
      return false;
    }
    this.sessionsByRequest.set(request, sessionId);
    return true;
  }

  private async watch(socket: Socket): Promise<void> {
    const sessionId = this.sessionsByRequest.get(socket.request);
    const person = sessionId
      ? await this.sessions.findSignedInPerson(sessionId)
      : null;
    if (!sessionId || !person || !socket.connected) {
      socket.disconnect(true);
      return;
    }
    const watcher = { socket, sessionId, personId: person.id };
    this.watchers.set(socket.id, watcher);
    socket.on('disconnect', () => this.watchers.delete(socket.id));
    await this.push(watcher);
    await this.pushOwnerTopics(watcher, this.ownerTopics);
  }

  private async pushToEveryone(): Promise<void> {
    await Promise.all(
      [...this.watchers.values()].map((watcher) => this.push(watcher)),
    );
  }

  private async pushOwnerTopics(
    watcher: FeedWatcher,
    topics: readonly OwnerTopic[],
  ): Promise<void> {
    try {
      const person = await this.findWatcherOrDisconnect(watcher);
      if (!person?.isOwner) {
        return;
      }
      topics.forEach((topic) => watcher.socket.emit(topic.event, topic.read()));
    } catch (error) {
      this.logger.warn(`Pushing to the owner failed: ${String(error)}`);
    }
  }

  // The session is checked again on every push, so one that has ended stops hearing at once.
  private async findWatcherOrDisconnect(
    watcher: FeedWatcher,
  ): Promise<PersonEntity | null> {
    const person = await this.sessions.findSignedInPerson(watcher.sessionId);
    if (!person) {
      watcher.socket.disconnect(true);
    }
    return person;
  }

  private async push(watcher: FeedWatcher): Promise<void> {
    try {
      const person = await this.findWatcherOrDisconnect(watcher);
      if (!person) {
        return;
      }
      watcher.socket.emit(
        HUB_LIVE_EVENTS.sites,
        await this.sites.listVisibleTo(person),
      );
    } catch (error) {
      this.logger.warn(`Pushing the sites list failed: ${String(error)}`);
    }
  }

  private followRevocation(revocation: AccessRevocation): void {
    for (const watcher of this.watchers.values()) {
      if (
        revocation.kind === 'session' &&
        watcher.sessionId === revocation.sessionId
      ) {
        watcher.socket.disconnect(true);
      }
      if (
        revocation.kind === 'grant' &&
        watcher.personId === revocation.personId
      ) {
        void this.push(watcher);
      }
    }
  }
}

/** Only on the hub's own address: the same path on a site's subdomain is the site's, for the proxy to judge. */
export function isSitesFeedUpgrade(
  request: IncomingMessage,
  siteOrigin: URL,
): boolean {
  return (
    !isUnderSiteOrigin(request.headers.host, siteOrigin) &&
    readPathname(request.url) === HUB_LIVE_SOCKET_PATH
  );
}

function readPathname(target: string | undefined): string | null {
  try {
    return new URL(target ?? '', ADDRESS_BASE).pathname;
  } catch {
    return null;
  }
}
