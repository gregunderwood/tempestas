import type { NodeConfigProbe, NodeConfigSensor } from '@tempestas/domain';

export interface SensorSettingsFormValue {
  kind: NodeConfigSensor['kind'];
  sensorId: string;
  sampleIntervalS: number | null;
  temperatureOffsetC: number | null;
  altitudeM: number | null;
  probes: string;
}

const PROBE_SEPARATOR = /\s+/;

export function readSensorSettingsForm(
  sensor: NodeConfigSensor,
): SensorSettingsFormValue {
  return {
    kind: sensor.kind,
    sensorId: sensor.sensorId ?? '',
    sampleIntervalS: sensor.sampleIntervalS ?? null,
    temperatureOffsetC: sensor.temperatureOffsetC ?? null,
    altitudeM: sensor.altitudeM ?? null,
    probes: (sensor.probes ?? [])
      .map((probe) => `${probe.rom} ${probe.sensorId}`)
      .join('\n'),
  };
}

/** Named where the node found them; a probe with a blank name is not read. */
export function writeProbeLines(
  namesByRom: ReadonlyMap<string, string>,
): string {
  return [...namesByRom]
    .map(([rom, name]) => ({ rom, name: name.trim() }))
    .filter(({ name }) => name !== '')
    .map(({ rom, name }) => `${rom} ${name}`)
    .join('\n');
}

export function readProbeNames(
  sensor: NodeConfigSensor,
): ReadonlyMap<string, string> {
  return new Map(
    (sensor.probes ?? []).map((probe) => [probe.rom, probe.sensorId]),
  );
}

export type SensorSetting = Exclude<keyof SensorSettingsFormValue, 'kind'>;

/** What the agent reads for each sensor; it accepts the rest and ignores them. */
const SETTINGS_READ_BY_KIND: Record<
  NodeConfigSensor['kind'],
  readonly SensorSetting[]
> = {
  none: [],
  scd4x: ['sensorId', 'sampleIntervalS', 'temperatureOffsetC', 'altitudeM'],
  ds18b20: ['sampleIntervalS', 'probes'],
  simulated: ['sensorId', 'sampleIntervalS'],
};

export function readsSetting(
  kind: NodeConfigSensor['kind'],
  setting: SensorSetting,
): boolean {
  return SETTINGS_READ_BY_KIND[kind].includes(setting);
}

/** A blank field is left out, so the agent keeps its own default; so is one the sensor does not read. */
export function buildSensorSettings(
  value: SensorSettingsFormValue,
): NodeConfigSensor {
  const isRead = (setting: SensorSetting) => readsSetting(value.kind, setting);
  const sensorId = isRead('sensorId') ? value.sensorId.trim() : '';
  const probes = isRead('probes') ? parseProbes(value.probes) : [];
  const sampleIntervalS = isRead('sampleIntervalS')
    ? value.sampleIntervalS
    : null;
  const temperatureOffsetC = isRead('temperatureOffsetC')
    ? value.temperatureOffsetC
    : null;
  const altitudeM = isRead('altitudeM') ? value.altitudeM : null;
  return {
    kind: value.kind,
    ...(sensorId === '' ? {} : { sensorId }),
    ...(sampleIntervalS === null ? {} : { sampleIntervalS }),
    ...(temperatureOffsetC === null ? {} : { temperatureOffsetC }),
    ...(altitudeM === null ? {} : { altitudeM }),
    ...(probes.length === 0 ? {} : { probes }),
  };
}

// The rest of the line is the sensor id, so the check names a missing or spaced one rather than dropping words.
function parseProbes(text: string): NodeConfigProbe[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const [rom, ...rest] = line.split(PROBE_SEPARATOR);
      return { rom, sensorId: rest.join(' ') };
    });
}

const FIELD_LABELS: Record<string, string> = {
  sensorId: 'Sensor id',
  sampleIntervalS: 'Sample every',
  temperatureOffsetC: 'Temperature offset',
  altitudeM: 'Altitude',
};

/** The domain check names the agent's own fields; the dialog names its labels. */
export function nameFieldsByLabel(problem: string): string {
  return Object.entries(FIELD_LABELS).reduce(
    (text, [field, label]) => text.replace(new RegExp(`\\b${field}\\b`), label),
    problem,
  );
}
