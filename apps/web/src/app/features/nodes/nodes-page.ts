import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatChipsModule } from '@angular/material/chips';
import { MatDialog } from '@angular/material/dialog';
import { RouterLink } from '@angular/router';
import { ApiService } from '../../core/api.service';
import { injectLiveNodes } from '../../core/live-nodes';
import { injectLiveDevices } from '../../core/live-devices';
import { areSourcesCurrent, hasLoadedOnce } from '../../core/live-source';
import { injectLiveZones } from '../../core/live-zones';
import { RealtimeService } from '../../core/realtime.service';
import { FollowerNotice } from '../../shared/follower-notice';
import {
  describeUnrecordedNode,
  isFollowing,
  nameLeader,
} from '../../shared/leadership';
import { labelHardware } from '../../shared/hardware-kind';
import { refreshAfterSuccess } from '../../core/refresh-after-success';
import { AddHardwarePanel } from './add-hardware-panel';
import {
  NODE_ZONE_DIALOG_SIZE,
  NodeZoneDialog,
  type NodeZoneDialogData,
} from './node-zone-dialog';
import {
  describeAgent,
  NodeStatus,
  type ContractStanding,
  type Node,
} from '@tempestas/domain';

const CONTRACT_STANDING_NOTES: Record<
  Exclude<ContractStanding, 'current'>,
  string
> = {
  behind: 'On an older contract minor: the server’s newer additions go unused.',
  ahead:
    'On a newer contract minor: its additions go unused until the server catches up.',
};

@Component({
  selector: 'temp-nodes-page',
  imports: [
    AddHardwarePanel,
    FollowerNotice,
    MatCardModule,
    MatButtonModule,
    MatChipsModule,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <temp-follower-notice />
    <temp-add-hardware-panel [nodes]="nodes()" />
    <div class="temp-cards">
      @for (node of nodes(); track node.id) {
        <mat-card appearance="outlined">
          <mat-card-header>
            <mat-card-title>
              <a [routerLink]="['/nodes', node.slug]">{{ node.displayName }}</a>
            </mat-card-title>
            <mat-card-subtitle
              >{{ labelHardware(node) }} · {{ node.slug }} ·
              {{ node.kind }}</mat-card-subtitle
            >
          </mat-card-header>
          <mat-card-content>
            <mat-chip-set>
              <mat-chip [highlighted]="isPending(node)">{{
                node.status
              }}</mat-chip>
              <mat-chip>{{ node.online ? 'online' : 'offline' }}</mat-chip>
            </mat-chip-set>
            @if (isPending(node) && isFollower()) {
              <p class="temp-muted">{{ unrecordedNote() }}</p>
            } @else if (isPending(node)) {
              <p class="temp-warn">
                Receiving no commands, and its readings are discarded, until it
                is admitted.
              </p>
            }
            <p class="temp-muted">
              {{ node.deviceCount }} device(s) · {{ describeAgent(node) }}
              @if (node.availableUpdate) {
                ·
                <span class="temp-update-available"
                  >{{ node.availableUpdate }} available</span
                >
              }
            </p>
            @if (node.contractStanding !== 'current') {
              <p class="temp-muted">
                {{ describeContractStanding(node.contractStanding) }}
              </p>
            }
          </mat-card-content>
          @if (!isFollower()) {
            <mat-card-actions>
              @if (isPending(node)) {
                <button
                  mat-flat-button
                  [disabled]="isAdmitWaitingForZones()"
                  (click)="admit(node)"
                >
                  Admit
                </button>
              } @else {
                <button mat-button (click)="disable(node)">Disable</button>
              }
            </mat-card-actions>
          }
        </mat-card>
      }
    </div>
  `,
  styles: `
    .temp-cards {
      display: flex;
      flex-wrap: wrap;
      gap: 1rem;
    }
    .temp-muted {
      opacity: 0.7;
      font-size: 0.85rem;
    }
    mat-card-title a {
      color: inherit;
      text-decoration-color: var(--mat-sys-outline);
      text-underline-offset: 4px;
    }
    .temp-warn {
      color: var(--mat-sys-error);
    }
    .temp-update-available {
      color: var(--mat-sys-primary);
      font-weight: 500;
    }
  `,
})
export class NodesPage {
  private readonly api = inject(ApiService);
  private readonly dialog = inject(MatDialog);
  private readonly liveNodes = injectLiveNodes();
  private readonly realtime = inject(RealtimeService);
  private readonly liveZones = injectLiveZones();
  private readonly zones = this.liveZones.zones;
  private readonly liveDevices = injectLiveDevices();
  private readonly areZoneSourcesCurrent = computed(() =>
    areSourcesCurrent(
      [
        this.liveZones.sourceState(),
        this.liveNodes.sourceState(),
        this.liveDevices.sourceState(),
      ],
      this.realtime.connected(),
    ),
  );
  protected readonly nodes = this.liveNodes.nodes;

  protected readonly isFollower = computed(() =>
    isFollowing(this.realtime.status()),
  );

  protected readonly unrecordedNote = computed(() =>
    describeUnrecordedNode(nameLeader(this.realtime.status())),
  );

  // Before the zones arrive, an empty list would admit with no zone and never ask which.
  protected readonly isAdmitWaitingForZones = computed(
    () => !hasLoadedOnce(this.liveZones.sourceState()),
  );

  protected readonly describeAgent = describeAgent;
  protected readonly labelHardware = labelHardware;

  protected describeContractStanding(
    standing: Exclude<ContractStanding, 'current'>,
  ): string {
    return CONTRACT_STANDING_NOTES[standing];
  }

  protected isPending(node: Node): boolean {
    return node.status === NodeStatus.Pending;
  }

  protected admit(node: Node): void {
    if (this.zones().length === 0) {
      refreshAfterSuccess(this.api.admitNode(node.id), this.liveNodes.refresh);
      return;
    }
    this.chooseZoneAndAdmit(node);
  }

  protected disable(node: Node): void {
    refreshAfterSuccess(this.api.disableNode(node.id), this.liveNodes.refresh);
  }

  private chooseZoneAndAdmit(node: Node): void {
    this.dialog
      .open<NodeZoneDialog, NodeZoneDialogData, Node>(NodeZoneDialog, {
        ...NODE_ZONE_DIALOG_SIZE,
        data: {
          node: computed(
            () => this.nodes().find((listed) => listed.id === node.id) ?? node,
          ),
          zones: this.zones,
          nodes: this.nodes,
          devices: this.liveDevices.devices,
          areSourcesCurrent: this.areZoneSourcesCurrent,
          purpose: 'admit',
        },
      })
      .afterClosed()
      .subscribe((admitted) => {
        if (admitted) this.liveNodes.refresh();
      });
  }
}
