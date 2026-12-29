import {
  computed,
  DestroyRef,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { Observable } from 'rxjs';
import type { LiveFeedEvent } from './hub-live.service';

type FeedState = 'live' | 'interrupted' | 'ended';

export type FeedNotices = Readonly<Record<Exclude<FeedState, 'live'>, string>>;

export interface FeedFollower<Payload> {
  readonly isLive: Signal<boolean>;
  readonly isInterrupted: Signal<boolean>;
  /** Why what is on screen may be out of date; null while the feed is live. */
  readonly notice: Signal<string | null>;
  follow(feed: Observable<LiveFeedEvent<Payload>>): void;
}

/** Shows what a feed pushes until the page is left, and says when it stops being live; call it where inject() works. */
export function injectFeedFollower<Payload>(
  notices: FeedNotices,
  show: (payload: Payload) => void,
): FeedFollower<Payload> {
  const destroyRef = inject(DestroyRef);
  const state = signal<FeedState>('live');

  function take(event: LiveFeedEvent<Payload>): void {
    if (event.kind === 'interrupted') {
      state.set('interrupted');
      return;
    }
    show(event.payload);
    state.set('live');
  }

  return {
    isLive: computed(() => state() === 'live'),
    isInterrupted: computed(() => state() === 'interrupted'),
    notice: computed(() => {
      const current = state();
      return current === 'live' ? null : notices[current];
    }),
    follow: (feed) => {
      feed.pipe(takeUntilDestroyed(destroyRef)).subscribe({
        next: take,
        error: () => state.set('ended'),
      });
    },
  };
}
