import {
  buildSensorSettings,
  readSensorSettingsForm,
} from './sensor-settings-form';

describe('the sensor settings form', () => {
  it('reads saved settings, one probe a line', () => {
    expect(
      readSensorSettingsForm({
        kind: 'ds18b20',
        probes: [
          { rom: '28-0123456789ab', sensorId: 'floor' },
          { rom: '28-0123456789ac', sensorId: 'bench' },
        ],
      }),
    ).toEqual({
      kind: 'ds18b20',
      sensorId: '',
      sampleIntervalS: null,
      temperatureOffsetC: null,
      altitudeM: null,
      probes: '28-0123456789ab floor\n28-0123456789ac bench',
    });
  });

  it('leaves blank fields out, so the agent keeps its defaults', () => {
    expect(
      buildSensorSettings({
        ...readSensorSettingsForm({ kind: 'scd4x' }),
        sensorId: '  ',
        altitudeM: 640,
      }),
    ).toEqual({ kind: 'scd4x', altitudeM: 640 });
  });

  it('drops what the chosen kind does not show', () => {
    const typedForScd4x = {
      ...readSensorSettingsForm({ kind: 'scd4x' }),
      altitudeM: 640,
      probes: '28-0123456789ab floor',
    };

    expect(buildSensorSettings({ ...typedForScd4x, kind: 'ds18b20' })).toEqual({
      kind: 'ds18b20',
      probes: [{ rom: '28-0123456789ab', sensorId: 'floor' }],
    });
    expect(
      buildSensorSettings({ ...typedForScd4x, kind: 'none', sensorId: 'x' }),
    ).toEqual({ kind: 'none' });
  });

  it('keeps a probe with no sensor id, for the check to name', () => {
    expect(
      buildSensorSettings({
        ...readSensorSettingsForm({ kind: 'ds18b20' }),
        probes: '\n  28-0123456789ab  \n',
      }),
    ).toEqual({
      kind: 'ds18b20',
      probes: [{ rom: '28-0123456789ab', sensorId: '' }],
    });
  });
});
