import { inject, Injectable } from '@angular/core';
import { HUB_LIVE_SOCKET_PATH } from '@tempestas/domain';
import { Observable } from 'rxjs';
import { io, type Socket } from 'socket.io-client';
import { HubAuthService } from './hub-auth.service';

const LIVE_TRANSPORTS = ['websocket'];

const SERVER_ENDED_CONNECTION = 'io server disconnect';

/** The live feed ended because the hub will not renew the session; what it last sent is no longer current. */
export class LiveFeedEndedError extends Error {
  constructor() {
    super('The hub ended the session, so this is no longer live.');
  }
}

/** What the hub pushed, or word that the feed dropped and what is on screen is no longer current. */
export type LiveFeedEvent<Payload> =
  { kind: 'pushed'; payload: Payload } | { kind: 'interrupted' };

/** The hub's own socket, which pushes a page what it shows and outlives a restart of the hub. */
@Injectable({ providedIn: 'root' })
export class HubLiveService {
  private readonly auth = inject(HubAuthService);

  /**
   * One event's payload each time the hub pushes it, while subscribed; the hub sends it on connect too.
   * A dropped or failed connection says so until the next push arrives. A failed connection renews the session once,
   * and only when the hub no longer takes it; the hub closing the feed renews it once too. It errors with
   * LiveFeedEndedError when the hub will not renew it.
   */
  watch<Payload>(event: string): Observable<LiveFeedEvent<Payload>> {
    return new Observable<LiveFeedEvent<Payload>>((subscriber) => {
      const socket = io({
        path: HUB_LIVE_SOCKET_PATH,
        transports: LIVE_TRANSPORTS,
      });
      const renewal = this.renewSessionOncePerAdmission(socket, () =>
        subscriber.error(new LiveFeedEndedError()),
      );
      socket.on(event, (payload: Payload) => {
        renewal.markAdmitted();
        subscriber.next({ kind: 'pushed', payload });
      });
      socket.on('connect_error', () => {
        subscriber.next({ kind: 'interrupted' });
        renewal.renewIfSessionEnded();
      });
      socket.on('disconnect', (reason: string) => {
        subscriber.next({ kind: 'interrupted' });
        if (reason === SERVER_ENDED_CONNECTION) {
          renewal.renewAfterServerClose();
        }
      });
      return () => socket.close();
    });
  }

  // Renews at most once between pushes, so a hub that keeps refusing is not asked for a session on every retry.
  private renewSessionOncePerAdmission(
    socket: Socket,
    endFeed: () => void,
  ): {
    renewIfSessionEnded: () => void;
    renewAfterServerClose: () => void;
    markAdmitted: () => void;
  } {
    const renewal = {
      isChecking: false,
      isRenewing: false,
      hasRenewedSinceAdmitted: false,
    };
    const renew = () => {
      if (renewal.isRenewing || renewal.hasRenewedSinceAdmitted) {
        return;
      }
      renewal.isRenewing = true;
      void this.renewSessionFor(socket).then(
        (isRenewed) => {
          renewal.isRenewing = false;
          renewal.hasRenewedSinceAdmitted = isRenewed;
          if (!isRenewed) {
            endFeed();
          }
        },
        () => {
          renewal.isRenewing = false;
          startAgainIfStopped(socket);
        },
      );
    };
    // A WebSocket the hub refused fails just as one the network blocked does, so the hub is asked whether the session holds.
    const renewIfSessionEnded = () => {
      if (renewal.isChecking || renewal.isRenewing) {
        return;
      }
      renewal.isChecking = true;
      void this.auth.isSessionCurrent().then(
        (isCurrent) => {
          renewal.isChecking = false;
          if (isCurrent) {
            startAgainIfStopped(socket);
            return;
          }
          renew();
        },
        () => {
          renewal.isChecking = false;
          startAgainIfStopped(socket);
        },
      );
    };
    return {
      markAdmitted: () => {
        renewal.hasRenewedSinceAdmitted = false;
      },
      renewIfSessionEnded,
      renewAfterServerClose: () => {
        if (renewal.hasRenewedSinceAdmitted) {
          endFeed();
          return;
        }
        renew();
      },
    };
  }

  // The browser sends the renewed cookie on the next upgrade; a socket the hub closed, or that gave up retrying, is started again.
  private async renewSessionFor(socket: Socket): Promise<boolean> {
    const isRenewed = await this.auth.renewSession();
    if (isRenewed) {
      startAgainIfStopped(socket);
    }
    return isRenewed;
  }
}

function startAgainIfStopped(socket: Socket): void {
  if (!socket.active) {
    socket.connect();
  }
}
