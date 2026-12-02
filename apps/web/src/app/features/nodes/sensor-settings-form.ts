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

/** A blank field is left out, so the agent keeps its own default; so is one the kind does not show. */
export function buildSensorSettings(
  value: SensorSettingsFormValue,
): NodeConfigSensor {
  if (value.kind === 'none') return { kind: 'none' };
  const sensorId = value.sensorId.trim();
  const probes = value.kind === 'ds18b20' ? parseProbes(value.probes) : [];
  const altitudeM = value.kind === 'scd4x' ? value.altitudeM : null;
  return {
    kind: value.kind,
    ...(sensorId === '' ? {} : { sensorId }),
    ...(value.sampleIntervalS === null
      ? {}
      : { sampleIntervalS: value.sampleIntervalS }),
    ...(value.temperatureOffsetC === null
      ? {}
      : { temperatureOffsetC: value.temperatureOffsetC }),
    ...(altitudeM === null ? {} : { altitudeM }),
    ...(probes.length === 0 ? {} : { probes }),
  };
}

// One probe a line, its ROM then its sensor id; a line with only one word keeps an empty id for the check to name.
function parseProbes(text: string): NodeConfigProbe[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const [rom, sensorId = ''] = line.split(PROBE_SEPARATOR);
      return { rom, sensorId };
    });
}
