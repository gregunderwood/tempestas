import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import {
  asyncScheduler,
  BehaviorSubject,
  catchError,
  combineLatest,
  distinctUntilChanged,
  filter,
  map,
  of,
  switchMap,
  type Observable,
  tap,
  throttleTime,
} from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { RouterLink } from '@angular/router';
import {
  GAUGE_METRICS,
  type GaugeMetricKey,
  type DayNightStats,
  type Device,
  type Node,
  type NodeConfigurationRequest,
  type NodeRebootRequest,
  type NodeConfigurationSend,
  type Reading,
  type SegmentStats,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { labelHardware } from '../../shared/hardware-kind';
import { PageHeading } from '../../core/page-heading';
import { RealtimeService } from '../../core/realtime.service';
import { injectLiveDevices } from '../../core/live-devices';
import { injectLiveNodes } from '../../core/live-nodes';
import { injectLiveZones } from '../../core/live-zones';
import {
  areSourcesCurrent,
  hasFallenBehind,
  hasLoadedOnce,
} from '../../core/live-source';
import { refreshAfterSuccess } from '../../core/refresh-after-success';
import { injectLiveReadings } from '../../core/live-readings';
import { injectLiveCalibrations } from '../../core/live-calibrations';
import {
  describeMethod,
  formatOffset,
  labelMetric,
} from '../sensors/calibration-words';
import { Gauge } from '../../shared/gauge/gauge';
import { listNodeMetrics } from '../../shared/metrics';
import { RelayStatePipe } from '../../shared/relay-state';
import { LONGEST_TIMEOUT_MILLISECONDS } from '../../shared/time';
import { FollowerNotice } from '../../shared/follower-notice';
import { isFollowing } from '../../shared/leadership';
import { isHeldOffByInterlock } from '../devices/device-hold';
import { NodeBoardCard } from './node-board-card';
import {
  BOARD_SETTINGS_DIALOG_SIZE,
  BoardSettingsDialog,
  type BoardSettingsDialogData,
} from './board-settings-dialog';
import {
  HOLD_TIME_DIALOG_SIZE,
  HoldTimeDialog,
  type HoldTimeDialogData,
} from './hold-time-dialog';
import { NodeConfigurationCard } from './node-configuration-card';
import { NodeUpdateCard, type UpdateConfirmation } from './node-update-card';
import { buildNodeSensors, countQuietSensors } from './node-sensors';
import { describeReadingsUse, findZoneName } from './node-zone-choice';
import {
  NODE_ZONE_DIALOG_SIZE,
  NodeZoneDialog,
  type NodeZoneDialogData,
} from './node-zone-dialog';
import {
  SENSOR_SETTINGS_DIALOG_SIZE,
  SensorSettingsDialog,
  type SensorSettingsDialogData,
} from './sensor-settings-dialog';

interface SentUpdate {
  nodeId: string;
  lastUpdateIdBefore: string | null;
}

interface FetchedSends {
  nodeId: string | null;
  sends: NodeConfigurationSend[];
}

const NO_FETCHED_SENDS: FetchedSends = { nodeId: null, sends: [] };

interface SentConfiguration {
  nodeId: string;
  lastSendIdBefore: string | null;
}

interface SentReboot {
  nodeId: string;
  lastRebootIdBefore: string | null;
}

// Each refresh is three periods of aggregates on an SD card; a reading arrives every 10 s.
export const STATS_REFRESH_THROTTLE_MILLISECONDS = 60_000;

const TRAILING_THROTTLE = { leading: false, trailing: true };

// A second past the boundary, so the server's own clock has certainly crossed it too.
const BOUNDARY_SLACK_MILLISECONDS = 1_000;

const ABSENT_FIGURE = '—';

const PERIOD_NAMES: Record<SegmentStats['kind'], string> = {
  day: 'Day',
  night: 'Night',
};

const HOUR_MINUTE_FORMAT: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
};

const PERIOD_START_FORMAT: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  ...HOUR_MINUTE_FORMAT,
};

interface PeriodRow {
  period: string;
  span: string;
  inProgress: boolean;
  minimum: number | null;
  minimumAt: string | null;
  maximum: number | null;
  maximumAt: string | null;
  average: number | null;
}

interface MetricBlock {
  key: GaugeMetricKey;
  label: string;
  unit: string;
  digitsInfo: string;
  periods: PeriodRow[];
}

function describeNodeHeading(slug: string, node: Node | null) {
  if (!node) {
    return { heading: slug, subtitle: '' };
  }
  const reachability = node.online ? 'online' : 'offline';
  return {
    heading: node.displayName,
    subtitle: `${labelHardware(node)} · ${slug} · ${node.kind} · ${reachability}`,
  };
}

@Component({
  selector: 'temp-node-detail',
  imports: [
    MatButtonModule,
    MatCardModule,
    DatePipe,
    RouterLink,
    FollowerNotice,
    Gauge,
    NodeBoardCard,
    NodeConfigurationCard,
    NodeUpdateCard,
    RelayStatePipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="crumb"><a routerLink="/nodes">← All hardware</a></nav>
    <temp-follower-notice />

    <mat-card appearance="outlined">
      <mat-card-header><mat-card-title>Now</mat-card-title></mat-card-header>
      <mat-card-content>
        @if (quietSensorCount() > 0) {
          <p class="quiet-callout" role="status">
            <span aria-hidden="true">&#9888;</span>
            {{ quietSensorCount() }} of {{ sensors().length }}
            {{ sensors().length === 1 ? 'sensor' : 'sensors' }} not reporting.
          </p>
        }
        @for (sensor of sensors(); track sensor.key) {
          <section class="sensor" [class.sensor--quiet]="sensor.isQuiet">
            @if (sensors().length > 1) {
              <h3 class="sensor__name">{{ sensor.sensorId }}</h3>
            }
            @if (sensor.isQuiet) {
              <p class="sensor__quiet">
                @if (sensor.reading; as lastReading) {
                  Not reporting since
                  {{ lastReading.createdAt | date: 'medium' }}
                } @else {
                  Not reporting: no reading in the last day
                }
              </p>
              @if (sensor.reason; as reason) {
                <p class="sensor__reason">{{ reason }}</p>
              }
            }
            @if (sensor.reading; as reading) {
              <div class="gauges">
                @for (metric of sensor.metrics; track metric) {
                  <temp-gauge [metricKey]="metric" [value]="reading[metric]" />
                }
              </div>
              @if (!sensor.isQuiet) {
                <p class="sub taken">
                  Taken {{ reading.createdAt | date: 'medium' }}
                </p>
              }
            }
            <p class="calibration">
              @for (
                calibration of sensor.calibrations;
                track calibration.metric
              ) {
                <span class="calibration__offset"
                  >{{ labelMetric(calibration.metric) }} offset
                  <strong>{{
                    formatOffset(calibration.metric, calibration.offset)
                  }}</strong
                  >&ngsp;<span class="calibration__set"
                    >({{ describeMethod(calibration.method) }},
                    {{ calibration.setAt | date: 'MMM d, HH:mm' }})</span
                  ></span
                >
              } @empty {
                <span class="calibration__offset">No calibration offset.</span>
              }
              @if (!isFollower()) {
                <a routerLink="/sensors">Calibrate on the Sensors page</a>
              }
            </p>
          </section>
        } @empty {
          <p>No readings from this agent.</p>
        }
      </mat-card-content>
    </mat-card>

    @if (node(); as shownNode) {
      <mat-card appearance="outlined" class="zone-card">
        <mat-card-header><mat-card-title>Zone</mat-card-title></mat-card-header>
        <mat-card-content>
          @if (shownNode.zoneId === null) {
            <p>
              In no zone: {{ describeReadingsUse(shownNode, isFollower()) }}
            </p>
          } @else if (zoneName(); as shownZoneName) {
            <p>
              In <a routerLink="/zones">{{ shownZoneName }}</a
              >: {{ describeReadingsUse(shownNode, isFollower()) }}
            </p>
          }
          @if (isFollower()) {
            <p class="sub">Only the leader moves an agent between zones.</p>
          } @else if (hasNoZoneToChoose()) {
            <p class="sub">
              Create a zone on the <a routerLink="/zones">zones page</a> first.
            </p>
          } @else if (haveZoneSourcesFallenBehind()) {
            <p class="sub">
              The zones, agents or relays are not up to date, so Change zone
              waits for them.
            </p>
          }
        </mat-card-content>
        @if (!isFollower()) {
          <mat-card-actions>
            <button
              mat-button
              type="button"
              [disabled]="!canChangeZone()"
              (click)="changeZone(shownNode)"
            >
              Change zone
            </button>
          </mat-card-actions>
        }
      </mat-card>
      <temp-node-update-card
        [node]="shownNode"
        [isSending]="isSendingUpdate(shownNode)"
        (confirmed)="sendUpdate(shownNode, $event)"
      />
      <temp-node-configuration-card
        [node]="shownNode"
        [devices]="devices()"
        [sends]="configurationSends()"
        [isFollower]="isFollower()"
        [isSending]="isSendingConfiguration(shownNode)"
        (confirmed)="sendConfiguration(shownNode, $event)"
        (sensorEditRequested)="editSensor(shownNode)"
        (holdTimeEditRequested)="editHoldTime(shownNode)"
      />
      <temp-node-board-card
        [node]="shownNode"
        [isFollower]="isFollower()"
        [isSendingReboot]="isSendingReboot(shownNode)"
        (settingsEditRequested)="editBoard(shownNode)"
        (rebootConfirmed)="sendReboot(shownNode, $event)"
      />
    }

    @if (devices().length > 0) {
      <mat-card appearance="outlined">
        <mat-card-header
          ><mat-card-title>Relays</mat-card-title></mat-card-header
        >
        <mat-card-content>
          <ul class="relays">
            @for (device of devices(); track device.id) {
              <li class="relay" [class.relay--on]="device.isOn">
                <div class="relay__head">
                  <span class="relay__name">{{ device.name }}</span>
                  <span class="relay__state">{{
                    device.isOn | relayState
                  }}</span>
                </div>
                <div class="relay__facts">
                  <span>BCM {{ device.gpio }}</span>
                  @if (device.role) {
                    <span>{{ device.role }}</span>
                  }
                  <span>{{
                    device.rulesEnabled ? 'automatic' : 'manual'
                  }}</span>
                  @if (findLastSwitchedAt(device); as switchedAt) {
                    <span>since {{ switchedAt | date: 'HH:mm' }}</span>
                  }
                </div>
                @if (isHeldOffByInterlock(device)) {
                  <div class="relay__hold">
                    held off until
                    {{ device.canTurnOnAt | date: 'HH:mm:ss' }} ({{
                      device.onDelayDuration
                    }}s minimum off)
                  </div>
                }
              </li>
            }
          </ul>
        </mat-card-content>
      </mat-card>
    }

    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>Day and night</mat-card-title>
        @if (stats(); as dayNightStats) {
          <mat-card-subtitle>
            Daylight {{ dayNightStats.daylight.startTime }}–{{
              dayNightStats.daylight.endTime
            }}
            · {{ dayNightStats.daylight.timezone }}
          </mat-card-subtitle>
        }
      </mat-card-header>
      <mat-card-content>
        @if (blocks().length === 0) {
          <p>No day or night period to show.</p>
        } @else {
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Period</th>
                  <th scope="col">Min</th>
                  <th scope="col">Max</th>
                  <th scope="col">Average</th>
                </tr>
              </thead>
              @for (block of blocks(); track block.key) {
                <tbody>
                  <tr class="metric">
                    <th scope="rowgroup" colspan="4">
                      {{ block.label }}
                      <span class="unit">{{ block.unit }}</span>
                    </th>
                  </tr>
                  @for (row of block.periods; track row.period) {
                    <tr [class.running]="row.inProgress">
                      <th scope="row" class="period">
                        {{ row.period }}
                        <span class="span">{{ row.span }}</span>
                      </th>
                      <td class="num">
                        {{ formatFigure(row.minimum, block.digitsInfo) }}
                        @if (row.minimumAt) {
                          <span class="at">{{
                            row.minimumAt | date: 'HH:mm'
                          }}</span>
                        }
                      </td>
                      <td class="num">
                        {{ formatFigure(row.maximum, block.digitsInfo) }}
                        @if (row.maximumAt) {
                          <span class="at">{{
                            row.maximumAt | date: 'HH:mm'
                          }}</span>
                        }
                      </td>
                      <td class="num">
                        {{ formatFigure(row.average, block.digitsInfo) }}
                      </td>
                    </tr>
                  }
                </tbody>
              }
            </table>
          </div>
        }
      </mat-card-content>
    </mat-card>
  `,
  styles: `
    :host {
      display: block;
    }
    .crumb {
      margin-bottom: 0.5rem;
      font-size: 0.9rem;
    }
    .crumb a {
      color: var(--mat-sys-primary);
      text-decoration: none;
    }
    .crumb a:hover,
    .crumb a:focus-visible {
      text-decoration: underline;
    }
    .sub {
      opacity: 0.75;
      margin: 0 0 1rem;
      font-size: 0.9rem;
    }
    mat-card {
      margin-bottom: 1rem;
      max-width: 46rem;
    }
    .gauges {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 0.25rem;
      /* Three 9rem gauges and gaps, so they stay one grouped measurement. */
      max-width: 30rem;
    }
    /* Otherwise the timestamp reads as part of the CO2 gauge's caption. */
    .taken {
      margin-top: 1rem;
      margin-bottom: 0;
    }
    .calibration {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem 1rem;
      margin: 0.5rem 0 0;
      font-size: 0.9rem;
    }
    .calibration__set {
      opacity: 0.7;
      font-size: 0.85em;
    }
    .calibration a {
      color: var(--mat-sys-primary);
    }
    .sensor + .sensor {
      margin-top: 1.25rem;
    }
    .sensor__name {
      margin: 0 0 0.25rem;
      font-size: 0.95rem;
      font-weight: 500;
    }
    .quiet-callout {
      margin: 0 0 1rem;
      padding: 0.6rem 0.8rem;
      border-radius: 0.5rem;
      background: var(--mat-sys-error-container);
      color: var(--mat-sys-on-error-container);
      font-weight: 500;
    }
    .sensor--quiet .sensor__name,
    .sensor__quiet {
      color: var(--mat-sys-error);
    }
    .sensor__quiet {
      margin: 0 0 0.5rem;
      font-weight: 500;
    }
    .sensor__reason {
      margin: -0.25rem 0 0.5rem;
      color: var(--mat-sys-error);
    }
    .sensor__reason::first-letter {
      text-transform: uppercase;
    }
    /* The last value stays readable, but cannot pass for a current one. */
    .sensor--quiet .gauges {
      opacity: 0.45;
      filter: grayscale(1);
    }
    .relays {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    .relay {
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 0.5rem;
      padding: 0.6rem 0.8rem;
    }
    .relay--on {
      border-color: var(--temp-gauge-orange);
      background: color-mix(in srgb, var(--temp-gauge-orange) 12%, transparent);
    }
    .relay__head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 1rem;
    }
    .relay__name {
      font-weight: 500;
    }
    .relay__state {
      font-weight: 700;
      letter-spacing: 0.06em;
      opacity: 0.7;
    }
    .relay--on .relay__state {
      color: var(--temp-gauge-orange);
      opacity: 1;
    }
    .relay__facts {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
      font-size: 0.8rem;
      opacity: 0.75;
      margin-top: 0.15rem;
    }
    .relay__hold {
      font-size: 0.8rem;
      margin-top: 0.35rem;
      color: var(--temp-gauge-orange);
    }
    .table-scroll {
      overflow-x: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-variant-numeric: tabular-nums;
    }
    th,
    td {
      padding: 0.6rem 0.5rem;
      text-align: right;
      border-bottom: 1px solid var(--mat-sys-outline-variant);
      white-space: nowrap;
    }
    thead th {
      font-size: 0.75rem;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      opacity: 0.75;
      font-weight: 500;
    }
    th[scope='row'],
    thead th:first-child {
      text-align: left;
    }
    .metric th {
      text-align: left;
      padding-top: 1rem;
      font-size: 1rem;
      border-bottom: 2px solid var(--mat-sys-outline-variant);
    }
    tbody:first-of-type .metric th {
      padding-top: 0.35rem;
    }
    .period {
      font-weight: 400;
      opacity: 0.85;
      padding-left: 1rem;
      white-space: normal;
    }
    .span {
      display: block;
      font-size: 0.7rem;
      opacity: 0.6;
    }
    .running .period {
      font-weight: 600;
      opacity: 1;
    }
    tbody tr:last-child th,
    tbody tr:last-child td {
      border-bottom: none;
    }
    .unit {
      opacity: 0.6;
      font-weight: 400;
      font-size: 0.85em;
    }
    .num {
      font-size: 1.05rem;
    }
    .at {
      display: block;
      font-size: 0.7rem;
      opacity: 0.6;
      font-weight: 400;
    }
  `,
})
export class NodeDetail {
  private readonly api = inject(ApiService);
  private readonly pageHeading = inject(PageHeading);
  private readonly dialog = inject(MatDialog);
  private readonly realtime = inject(RealtimeService);

  // Bound from the route, so the component works from a deep link.
  readonly slug = input.required<string>();

  private readonly destroyRef = inject(DestroyRef);
  private readonly reload = new BehaviorSubject<void>(undefined);
  private boundaryTimer: ReturnType<typeof setTimeout> | undefined;
  private newestReadingInStatsMilliseconds = Number.POSITIVE_INFINITY;

  private readonly liveReadings = injectLiveReadings().readings;
  private readonly calibrations = injectLiveCalibrations().calibrations;
  private readonly liveDevices = injectLiveDevices();
  private readonly allDevices = this.liveDevices.devices;
  private readonly liveNodes = injectLiveNodes();
  private readonly nodes = this.liveNodes.nodes;
  private readonly liveZones = injectLiveZones();
  protected readonly zones = this.liveZones.zones;
  private readonly zoneSourceStates = computed(() => [
    this.liveZones.sourceState(),
    this.liveNodes.sourceState(),
    this.liveDevices.sourceState(),
  ]);
  // The no-sensor warning reads the zones, nodes and relays, so a stale copy of any of them could hide it.
  protected readonly areZoneSourcesCurrent = computed(() =>
    areSourcesCurrent(this.zoneSourceStates(), this.realtime.connected()),
  );
  protected readonly haveZoneSourcesFallenBehind = computed(
    () =>
      !this.realtime.connected() ||
      this.zoneSourceStates().some(hasFallenBehind),
  );
  protected readonly hasNoZoneToChoose = computed(
    () =>
      hasLoadedOnce(this.liveZones.sourceState()) && this.zones().length === 0,
  );
  protected readonly canChangeZone = computed(
    () => this.areZoneSourcesCurrent() && this.zones().length > 0,
  );

  protected readonly stats = signal<DayNightStats | null>(null);
  private readonly sentUpdate = signal<SentUpdate | null>(null);
  private readonly sentConfiguration = signal<SentConfiguration | null>(null);
  private readonly sentReboot = signal<SentReboot | null>(null);
  private readonly fetchedSends = signal<FetchedSends>(NO_FETCHED_SENDS);
  // Keyed by node, so moving to another node never shows the last one's sends while its own load.
  protected readonly configurationSends = computed(() => {
    const fetched = this.fetchedSends();
    return fetched.nodeId === this.node()?.id ? fetched.sends : [];
  });
  protected readonly isFollower = computed(() =>
    isFollowing(this.realtime.status()),
  );
  protected readonly isHeldOffByInterlock = isHeldOffByInterlock;
  protected readonly describeReadingsUse = describeReadingsUse;
  protected readonly labelMetric = labelMetric;
  protected readonly formatOffset = formatOffset;
  protected readonly describeMethod = describeMethod;

  protected readonly node = computed(
    () => this.nodes().find((node) => node.slug === this.slug()) ?? null,
  );

  protected readonly zoneName = computed(() =>
    findZoneName(this.zones(), this.node()?.zoneId ?? null),
  );

  protected readonly sensors = computed(() =>
    buildNodeSensors(
      this.slug(),
      this.node(),
      this.liveReadings(),
      this.realtime.status()?.quietSensors ?? [],
      this.calibrations(),
    ),
  );

  protected readonly quietSensorCount = computed(() =>
    countQuietSensors(this.sensors()),
  );

  private readonly lastSendKey = computed(() => {
    const node = this.node();
    const lastSend = node?.configuration.lastSend;
    return [node?.id, lastSend?.id, lastSend?.outcome].join(':');
  });

  private readonly newestReadingAt = computed(() =>
    findNewestReadingAt(
      this.sensors().flatMap((sensor) =>
        sensor.reading ? [sensor.reading] : [],
      ),
    ),
  );

  protected readonly devices = computed<Device[]>(() =>
    this.allDevices().filter((device) => device.nodeId === this.slug()),
  );

  protected readonly blocks = computed<MetricBlock[]>(() => {
    const segments = sortNewestFirst(this.stats()?.periods ?? []);
    if (segments.length === 0) return [];
    return listNodeMetrics(this.node()).map((key) =>
      buildMetricBlock(key, segments),
    );
  });

  private readonly decimalPipe = new DecimalPipe('en-US');

  constructor() {
    this.showNodeInHeading();
    this.followDayNightStats();
    this.refreshStatsOnNewReadings();
    this.followConfigurationSends();
    this.destroyRef.onDestroy(() => clearTimeout(this.boundaryTimer));
  }

  protected formatFigure(value: number | null, digitsInfo: string): string {
    if (value === null) return ABSENT_FIGURE;
    return this.decimalPipe.transform(value, digitsInfo) ?? ABSENT_FIGURE;
  }

  protected sendUpdate(
    node: Node,
    { action, version }: UpdateConfirmation,
  ): void {
    const request =
      action === 'update'
        ? this.api.updateNode(node.id, { version })
        : this.api.rollBackNode(node.id, { version });
    this.sentUpdate.set({
      nodeId: node.id,
      lastUpdateIdBefore: node.updateSummary.lastUpdate?.id ?? null,
    });
    refreshAfterSuccess(
      request.pipe(tap({ error: () => this.sentUpdate.set(null) })),
      this.liveNodes.refresh,
    );
  }

  // Until the node itself shows the new update, or the button would come back before its progress.
  protected isSendingUpdate(node: Node): boolean {
    const sent = this.sentUpdate();
    return (
      sent?.nodeId === node.id &&
      (node.updateSummary.lastUpdate?.id ?? null) === sent.lastUpdateIdBefore
    );
  }

  protected sendConfiguration(
    node: Node,
    confirmed: NodeConfigurationRequest,
  ): void {
    this.sentConfiguration.set({
      nodeId: node.id,
      lastSendIdBefore: node.configuration.lastSend?.id ?? null,
    });
    refreshAfterSuccess(
      this.api
        .sendNodeConfiguration(node.id, confirmed)
        .pipe(tap({ error: () => this.sentConfiguration.set(null) })),
      this.liveNodes.refresh,
    );
  }

  // Until the node shows the new send, or the button would come back before its answer is awaited.
  protected isSendingConfiguration(node: Node): boolean {
    const sent = this.sentConfiguration();
    return (
      sent?.nodeId === node.id &&
      (node.configuration.lastSend?.id ?? null) === sent.lastSendIdBefore
    );
  }

  protected editSensor(node: Node): void {
    this.dialog
      .open<SensorSettingsDialog, SensorSettingsDialogData, Node>(
        SensorSettingsDialog,
        {
          ...SENSOR_SETTINGS_DIALOG_SIZE,
          data: { node: computed(() => this.node() ?? node) },
        },
      )
      .afterClosed()
      .subscribe((saved) => {
        if (saved) this.liveNodes.refresh();
      });
  }

  protected editBoard(node: Node): void {
    if (!node.board) return;
    this.dialog
      .open<BoardSettingsDialog, BoardSettingsDialogData, Node>(
        BoardSettingsDialog,
        {
          ...BOARD_SETTINGS_DIALOG_SIZE,
          data: { node, board: node.board, devices: this.devices() },
        },
      )
      .afterClosed()
      .subscribe((saved) => {
        if (saved) this.liveNodes.refresh();
      });
  }

  protected editHoldTime(node: Node): void {
    this.dialog
      .open<HoldTimeDialog, HoldTimeDialogData, Node>(HoldTimeDialog, {
        ...HOLD_TIME_DIALOG_SIZE,
        data: { node },
      })
      .afterClosed()
      .subscribe((saved) => {
        if (saved) this.liveNodes.refresh();
      });
  }

  protected sendReboot(node: Node, shown: NodeRebootRequest): void {
    this.sentReboot.set({
      nodeId: node.id,
      lastRebootIdBefore: node.lastReboot?.id ?? null,
    });
    refreshAfterSuccess(
      this.api
        .rebootNode(node.id, shown)
        .pipe(tap({ error: () => this.sentReboot.set(null) })),
      this.liveNodes.refresh,
    );
  }

  // Until the node shows the order, or the button would come back before it goes.
  protected isSendingReboot(node: Node): boolean {
    const sent = this.sentReboot();
    return (
      sent?.nodeId === node.id &&
      (node.lastReboot?.id ?? null) === sent.lastRebootIdBefore
    );
  }

  protected changeZone(node: Node): void {
    this.dialog
      .open<NodeZoneDialog, NodeZoneDialogData, Node>(NodeZoneDialog, {
        ...NODE_ZONE_DIALOG_SIZE,
        data: {
          node: computed(() => this.node() ?? node),
          zones: this.zones,
          nodes: this.nodes,
          devices: this.allDevices,
          areSourcesCurrent: this.areZoneSourcesCurrent,
          purpose: 'move',
        },
      })
      .afterClosed()
      .subscribe((saved) => {
        if (saved) this.liveNodes.refresh();
      });
  }

  protected findLastSwitchedAt(device: Device): string | null {
    if (device.isOn && device.onAt) return device.onAt;
    return device.offAt;
  }

  private showNodeInHeading(): void {
    effect(() =>
      this.pageHeading.showPage(describeNodeHeading(this.slug(), this.node())),
    );
  }

  private followDayNightStats(): void {
    combineLatest([toObservable(this.slug), this.reload])
      .pipe(
        tap(() => this.rememberNewestReadingInStats()),
        switchMap(([slug]) => this.api.fetchDayNightStats({ nodeId: slug })),
        takeUntilDestroyed(),
      )
      .subscribe((stats) => {
        this.stats.set(stats);
        this.armBoundaryRefresh(stats.nextBoundary);
      });
  }

  private followConfigurationSends(): void {
    toObservable(this.lastSendKey)
      .pipe(
        distinctUntilChanged(),
        switchMap(() => this.fetchConfigurationSends()),
        takeUntilDestroyed(),
      )
      .subscribe((fetched) => this.fetchedSends.set(fetched));
  }

  private fetchConfigurationSends(): Observable<FetchedSends> {
    const node = this.node();
    if (!node?.configuration.lastSend) return of(NO_FETCHED_SENDS);
    return this.api.fetchNodeConfigurations(node.id).pipe(
      map((sends) => ({ nodeId: node.id, sends })),
      catchError(() => of(NO_FETCHED_SENDS)),
    );
  }

  private refreshStatsOnNewReadings(): void {
    toObservable(this.newestReadingAt)
      .pipe(
        filter((newestReadingAt) => this.isMissingFromStats(newestReadingAt)),
        throttleTime(
          STATS_REFRESH_THROTTLE_MILLISECONDS,
          asyncScheduler,
          TRAILING_THROTTLE,
        ),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.reload.next());
  }

  // Compared with the server's own timestamps, so the browser's clock cannot skew the throttle.
  private rememberNewestReadingInStats(): void {
    const newestReadingAt = this.newestReadingAt();
    this.newestReadingInStatsMilliseconds =
      newestReadingAt === null
        ? Number.NEGATIVE_INFINITY
        : Date.parse(newestReadingAt);
  }

  private isMissingFromStats(readingCreatedAt: string | null): boolean {
    if (readingCreatedAt === null) return false;
    return Date.parse(readingCreatedAt) > this.newestReadingInStatsMilliseconds;
  }

  private armBoundaryRefresh(nextBoundary: string | null): void {
    clearTimeout(this.boundaryTimer);
    if (!nextBoundary) return;
    const delay =
      new Date(nextBoundary).getTime() -
      Date.now() +
      BOUNDARY_SLACK_MILLISECONDS;
    if (isOutsideTimeoutRange(delay)) return;
    this.boundaryTimer = setTimeout(() => this.reload.next(), delay);
  }
}

function findNewestReadingAt(readings: readonly Reading[]): string | null {
  const timestamps = readings.map((reading) => reading.createdAt).sort();
  return timestamps[timestamps.length - 1] ?? null;
}

function isOutsideTimeoutRange(delay: number): boolean {
  return delay <= 0 || delay > LONGEST_TIMEOUT_MILLISECONDS;
}

function sortNewestFirst(segments: readonly SegmentStats[]): SegmentStats[] {
  return [...segments].reverse();
}

function buildMetricBlock(
  key: GaugeMetricKey,
  segments: readonly SegmentStats[],
): MetricBlock {
  const metric = GAUGE_METRICS[key];
  return {
    key,
    label: metric.label,
    unit: metric.unit,
    digitsInfo: `1.${metric.decimals}-${metric.decimals}`,
    periods: segments.map((segment) => buildPeriodRow(segment, key)),
  };
}

function buildPeriodRow(segment: SegmentStats, key: GaugeMetricKey): PeriodRow {
  const { min: minimum, max: maximum, average } = segment.stats;
  return {
    period: labelPeriod(segment),
    span: describePeriodSpan(segment),
    inProgress: segment.inProgress,
    minimum: minimum[key]?.[key] ?? null,
    minimumAt: minimum[key]?.createdAt ?? null,
    maximum: maximum[key]?.[key] ?? null,
    maximumAt: maximum[key]?.createdAt ?? null,
    average: average[key],
  };
}

function labelPeriod(segment: SegmentStats): string {
  const name = PERIOD_NAMES[segment.kind];
  return segment.inProgress ? `${name} so far` : name;
}

function describePeriodSpan(segment: SegmentStats): string {
  const started = new Date(segment.from).toLocaleString(
    undefined,
    PERIOD_START_FORMAT,
  );
  if (segment.inProgress) {
    return `${started} – now`;
  }
  const ended = new Date(segment.to).toLocaleTimeString(
    undefined,
    HOUR_MINUTE_FORMAT,
  );
  return `${started} – ${ended}`;
}
