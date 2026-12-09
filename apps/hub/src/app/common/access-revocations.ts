import { Injectable, Logger } from '@nestjs/common';

/** Access that has just ended, so anything still open on it can be closed at once. */
export type AccessRevocation =
  | { kind: 'grant'; siteId: string; personId: string }
  | { kind: 'session'; sessionId: string };

type RevocationListener = (revocation: AccessRevocation) => void;

@Injectable()
export class AccessRevocations {
  private readonly logger = new Logger(AccessRevocations.name);
  private readonly listeners = new Set<RevocationListener>();

  subscribe(listener: RevocationListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // Never throws: the revoke it follows has already been committed.
  announce(revocation: AccessRevocation): void {
    for (const listener of this.listeners) {
      try {
        listener(revocation);
      } catch (error) {
        this.logger.error(`A revocation listener failed: ${String(error)}`);
      }
    }
  }
}
