import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import type { BoxKindOffer, Node, WaitingBox } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { HubContextService } from '../../core/hub-context.service';
import { injectLiveSource } from '../../core/live-source';
import { injectLiveWaitingBoxes } from '../../core/live-waiting-boxes';
import { RealtimeService } from '../../core/realtime.service';
import { refreshAfterSuccess } from '../../core/refresh-after-success';
import { isFollowing, nameLeader } from '../../shared/leadership';
import {
  ADD_BOX_DIALOG_SIZE,
  AddBoxDialog,
  type AddBoxDialogData,
} from './add-box-dialog';
import { describeWaitingBox, findNoKindReason } from './add-box-view';

const THROUGH_HUB_NOTE =
  'Hardware is added on the leader’s own dashboard, on its LAN: this one only shows the site.';

@Component({
  selector: 'temp-add-box-panel',
  imports: [MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="temp-add-box" aria-label="Add hardware">
      @if (isThroughHub()) {
        <p class="temp-muted">{{ throughHubNote }}</p>
      } @else if (isFollower()) {
        <p class="temp-muted">Hardware is added on {{ leaderName() }}.</p>
      } @else {
        <div class="temp-add-box-start">
          <button
            mat-flat-button
            [disabled]="!canAddBox()"
            (click)="openAddBox()"
          >
            Add hardware
          </button>
          @if (noKindReason(); as reason) {
            <p class="temp-muted">{{ reason }}</p>
          }
        </div>
      }
      @if (waitingBoxes().length > 0) {
        <h2>Waiting to join</h2>
        <ul>
          @for (box of waitingBoxes(); track box.id) {
            <li>
              <div>
                <strong>{{ box.name }}</strong> · {{ labelKind(box) }}
                <div class="temp-muted">{{ describeWaitingBox(box) }}</div>
              </div>
              @if (!isThroughHub() && !isFollower()) {
                <button
                  mat-button
                  [attr.aria-label]="'Cancel ' + box.name"
                  (click)="cancel(box)"
                >
                  Cancel
                </button>
              }
            </li>
          }
        </ul>
      }
    </section>
  `,
  styles: `
    .temp-add-box {
      margin-bottom: 1rem;
    }
    .temp-add-box-start {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 1rem;
    }
    p {
      margin: 0;
    }
    h2 {
      margin: 1rem 0 0.25rem;
      font-size: 1rem;
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
      max-width: 40rem;
    }
    li {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 1rem;
      padding: 0.5rem 0;
      border-bottom: 1px solid var(--mat-sys-outline-variant);
    }
    .temp-muted {
      opacity: 0.7;
      font-size: 0.85rem;
    }
  `,
})
export class AddBoxPanel {
  readonly nodes = input.required<Node[]>();

  private readonly api = inject(ApiService);
  private readonly dialog = inject(MatDialog);
  private readonly realtime = inject(RealtimeService);
  private readonly hubContext = inject(HubContextService).context;
  private readonly liveWaitingBoxes = injectLiveWaitingBoxes();
  private readonly kindSource = injectLiveSource((options) =>
    this.api.fetchBoxKinds(options),
  );

  protected readonly waitingBoxes = this.liveWaitingBoxes.boxes;
  private readonly offers = computed<BoxKindOffer[]>(
    () => this.kindSource.latest()?.payload ?? [],
  );
  protected readonly noKindReason = computed(() =>
    findNoKindReason(this.offers()),
  );
  protected readonly canAddBox = computed(
    () => this.offers().length > 0 && this.noKindReason() === null,
  );
  protected readonly throughHubNote = THROUGH_HUB_NOTE;
  protected readonly isThroughHub = computed(() => this.hubContext() !== null);
  protected readonly isFollower = computed(() =>
    isFollowing(this.realtime.status()),
  );

  protected readonly leaderName = computed(() =>
    nameLeader(this.realtime.status()),
  );

  protected readonly describeWaitingBox = describeWaitingBox;

  protected labelKind(box: WaitingBox): string {
    return (
      this.offers().find((offer) => offer.kind === box.kind)?.label ?? box.kind
    );
  }

  protected openAddBox(): void {
    this.dialog
      .open<AddBoxDialog, AddBoxDialogData>(AddBoxDialog, {
        ...ADD_BOX_DIALOG_SIZE,
        data: {
          offers: this.offers,
          waitingBoxes: this.waitingBoxes,
          nodes: this.nodes,
        },
      })
      .afterClosed()
      .subscribe(() => this.liveWaitingBoxes.refresh());
  }

  protected cancel(box: WaitingBox): void {
    refreshAfterSuccess(
      this.api.cancelBox(box.id),
      this.liveWaitingBoxes.refresh,
    );
  }
}
