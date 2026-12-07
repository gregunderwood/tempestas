import type {
  RisingMetric,
  StuckOnControl,
  SystemStatus,
} from '@tempestas/domain';
import { labelRole } from '../../features/zones/zone-words';

export interface StuckOnLine {
  key: string;
  headline: string;
  turnedOffAt: string;
  rise: string;
}

const RISE_WORDS: Readonly<Record<RisingMetric, (risenBy: number) => string>> =
  {
    co2: (risenBy) => `CO₂ has risen ${Math.round(risenBy)} ppm`,
    temperature: (risenBy) => `temperature has risen ${risenBy.toFixed(1)} °C`,
  };

export function summarizeStuckOn(status: SystemStatus | null): StuckOnLine[] {
  return (status?.stuckOnControls ?? []).map(describeStuckOn);
}

function describeStuckOn(control: StuckOnControl): StuckOnLine {
  return {
    key: `${control.zoneSlug}:${control.role}`,
    headline: `${control.zoneName}: ${labelRole(control.role)} still running after it was turned off`,
    turnedOffAt: control.turnedOffAt,
    rise: RISE_WORDS[control.metric](control.risenBy),
  };
}
