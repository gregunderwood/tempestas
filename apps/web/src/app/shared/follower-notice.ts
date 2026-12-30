import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { RealtimeService } from '../core/realtime.service';
import { describeFollowing, isFollowing, nameLeader } from './leadership';

@Component({
  selector: 'temp-follower-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (isFollower()) {
      <p class="follower" role="status">{{ notice() }}</p>
    }
  `,
  styles: `
    .follower {
      margin: 0 0 0.75rem;
      font-weight: 500;
    }
  `,
})
export class FollowerNotice {
  private readonly realtime = inject(RealtimeService);

  protected readonly isFollower = computed(() =>
    isFollowing(this.realtime.status()),
  );
  protected readonly notice = computed(() =>
    describeFollowing(nameLeader(this.realtime.status())),
  );
}
