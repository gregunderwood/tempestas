import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import type { MachineKindOffer, Node, WaitingMachine } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { HubContextService } from '../../core/hub-context.service';
import { injectLiveSource } from '../../core/live-source';
import { injectLiveWaitingMachines } from '../../core/live-waiting-machines';
import { RealtimeService } from '../../core/realtime.service';
import { refreshAfterSuccess } from '../../core/refresh-after-success';
import { isFollowing, nameLeader } from '../../shared/leadership';
import {
  ADD_HARDWARE_DIALOG_SIZE,
  AddHardwareDialog,
  type AddHardwareDialogData,
} from './add-hardware-dialog';
import { describeWaitingMachine, findNoKindReason } from './add-hardware-view';

const THROUGH_HUB_NOTE =
  'Hardware is added on the leader’s own dashboard, on its LAN: this one only shows the site.';

@Component({
  selector: 'temp-add-hardware-panel',
  imports: [MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="temp-add-hardware" aria-label="Add hardware">
      @if (isThroughHub()) {
        <p class="temp-muted">{{ throughHubNote }}</p>
      } @else if (isFollower()) {
        <p class="temp-muted">Hardware is added on {{ leaderName() }}.</p>
      } @else {
        <div class="temp-add-hardware-start">
          <button
            mat-flat-button
            [disabled]="!canAddHardware()"
            (click)="openAddHardware()"
          >
            Add hardware
          </button>
          @if (noKindReason(); as reason) {
            <p class="temp-muted">{{ reason }}</p>
          }
        </div>
      }
      @if (waitingMachines().length > 0) {
        <h2>Waiting to join</h2>
        <ul>
          @for (machine of waitingMachines(); track machine.id) {
            <li>
              <div>
                <strong>{{ machine.name }}</strong> · {{ labelKind(machine) }}
                <div class="temp-muted">
                  {{ describeWaitingMachine(machine) }}
                </div>
              </div>
              @if (!isThroughHub() && !isFollower()) {
                <button
                  mat-button
                  [attr.aria-label]="'Cancel ' + machine.name"
                  (click)="cancel(machine)"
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
    .temp-add-hardware {
      margin-bottom: 1rem;
    }
    .temp-add-hardware-start {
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
export class AddHardwarePanel {
  readonly nodes = input.required<Node[]>();

  private readonly api = inject(ApiService);
  private readonly dialog = inject(MatDialog);
  private readonly realtime = inject(RealtimeService);
  private readonly hubContext = inject(HubContextService).context;
  private readonly liveWaitingMachines = injectLiveWaitingMachines();
  private readonly kindSource = injectLiveSource((options) =>
    this.api.fetchMachineKinds(options),
  );

  protected readonly waitingMachines = this.liveWaitingMachines.machines;
  private readonly offers = computed<MachineKindOffer[]>(
    () => this.kindSource.latest()?.payload ?? [],
  );
  protected readonly noKindReason = computed(() =>
    findNoKindReason(this.offers()),
  );
  protected readonly canAddHardware = computed(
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

  protected readonly describeWaitingMachine = describeWaitingMachine;

  protected labelKind(machine: WaitingMachine): string {
    return (
      this.offers().find((offer) => offer.kind === machine.kind)?.label ??
      machine.kind
    );
  }

  protected openAddHardware(): void {
    this.dialog
      .open<AddHardwareDialog, AddHardwareDialogData>(AddHardwareDialog, {
        ...ADD_HARDWARE_DIALOG_SIZE,
        data: {
          offers: this.offers,
          waitingMachines: this.waitingMachines,
          nodes: this.nodes,
        },
      })
      .afterClosed()
      .subscribe(() => this.liveWaitingMachines.refresh());
  }

  protected cancel(machine: WaitingMachine): void {
    refreshAfterSuccess(
      this.api.cancelMachine(machine.id),
      this.liveWaitingMachines.refresh,
    );
  }
}
