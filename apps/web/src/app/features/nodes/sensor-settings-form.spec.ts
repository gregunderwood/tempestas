import {
  buildSensorSettings,
  nameFieldsByLabel,
  readSensorSettingsForm,
  readsSetting,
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

  it('leaves out what the chosen sensor does not read', () => {
    const everything = {
      kind: 'scd4x' as const,
      sensorId: 'probe',
      sampleIntervalS: 10,
      temperatureOffsetC: -1.5,
      altitudeM: 640,
      probes: '28-0123456789ab floor',
    };

    expect(buildSensorSettings({ ...everything, kind: 'simulated' })).toEqual({
      kind: 'simulated',
      sensorId: 'probe',
      sampleIntervalS: 10,
    });
    expect(buildSensorSettings({ ...everything, kind: 'ds18b20' })).toEqual({
      kind: 'ds18b20',
      sampleIntervalS: 10,
      probes: [{ rom: '28-0123456789ab', sensorId: 'floor' }],
    });
    expect(readsSetting('scd4x', 'temperatureOffsetC')).toBe(true);
    expect(readsSetting('ds18b20', 'temperatureOffsetC')).toBe(false);
  });

  it('keeps every word after the ROM, so the check refuses a spaced sensor id', () => {
    expect(
      buildSensorSettings({
        ...readSensorSettingsForm({ kind: 'ds18b20' }),
        probes: '28-0123456789ab floor pipe',
      }).probes,
    ).toEqual([{ rom: '28-0123456789ab', sensorId: 'floor pipe' }]);
  });

  it('names a field by its label in a problem', () => {
    expect(nameFieldsByLabel('sampleIntervalS must be from 5 to 15 s')).toBe(
      'Sample every must be from 5 to 15 s',
    );
  });
});
