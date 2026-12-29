import type {
  NoProgressControl,
  RisingMetric,
  SystemStatus,
} from '@tempestas/domain';
import { labelRole } from '../../features/zones/zone-words';

export interface NoProgressLine {
  key: string;
  headline: string;
  turnedOnAt: string;
  change: string;
  possibleCauses: string;
}

const METRIC_NAMES: Readonly<Record<RisingMetric, string>> = {
  co2: 'CO₂',
  temperature: 'temperature',
};

const MISSING_EFFECTS: Readonly<Record<RisingMetric, string>> = {
  co2: 'raising CO₂',
  temperature: 'warming the zone',
};

const CHANGE_AMOUNTS: Readonly<
  Record<RisingMetric, (change: number) => string>
> = {
  co2: (change) => `${Math.round(change)} ppm`,
  temperature: (change) => `${change.toFixed(1)} °C`,
};

const POSSIBLE_CAUSES: Readonly<Record<RisingMetric, string>> = {
  co2: 'Its flame may be out, or a door left open',
  temperature:
    'Its flame may be out, a door left open, or the cold more than it can make up',
};

// Mirrors the windows in the server's PROGRESS_THRESHOLDS, which the web cannot import.
const JUDGED_WINDOW_MINUTES: Readonly<Record<RisingMetric, number>> = {
  co2: 5,
  temperature: 10,
};

export function summarizeNoProgress(
  status: SystemStatus | null,
): NoProgressLine[] {
  return (status?.noProgressControls ?? []).map(describeNoProgress);
}

function describeNoProgress(control: NoProgressControl): NoProgressLine {
  return {
    key: `${control.zoneSlug}:${control.role}`,
    headline: `${control.zoneName}: ${labelRole(control.role)} running without ${MISSING_EFFECTS[control.metric]}`,
    turnedOnAt: control.turnedOnAt,
    change: describeChange(control.metric, control.risenBy),
    possibleCauses: POSSIBLE_CAUSES[control.metric],
  };
}

function describeChange(metric: RisingMetric, risenBy: number): string {
  const name = METRIC_NAMES[metric];
  const amount = CHANGE_AMOUNTS[metric](Math.abs(risenBy));
  const judgedWindow = `in the last ${JUDGED_WINDOW_MINUTES[metric]} min`;
  return risenBy < 0
    ? `${name} has fallen ${amount} ${judgedWindow}`
    : `${name} has risen only ${amount} ${judgedWindow}`;
}
