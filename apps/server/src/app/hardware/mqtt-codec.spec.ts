import {
  AgentApp,
  MQTT_SCHEMAS,
  mqttQos,
  NodeKind,
  UpdatesThrough,
  UpdateState,
  type GpioResultPayload,
} from '@tempestas/domain';
import {
  buildGpioSet,
  buildHelloRequest,
  buildNodeConfig,
  buildReboot,
  buildStatus,
  buildUpdate,
  decodeAlarm,
  decodeGpioState,
  decodeHello,
  decodeNodeConfigResult,
  decodeResult,
  decodeSample,
  decodeSensorRefusal,
  decodeStatus,
  decodeUpdateStatus,
  isCommandTopicKind,
  parseJson,
  parseNodeTopic,
  readCommandIssuer,
  readHelloEnvironment,
  verifyResult,
} from './mqtt-codec';
import type { PinCommand } from './hardware.service';

const NOW = new Date('2026-01-10T12:00:00Z');

function measurement(value: number | null, valid = value !== null) {
  return { value, valid, unit: 'x' };
}

function refusedTemperature(reason: string) {
  return { value: null, valid: false, unit: 'C', reason };
}

function samplePayload(overrides: Record<string, unknown> = {}) {
  return {
    schema: MQTT_SCHEMAS.sample,
    node: 'elantris',
    ts: '2026-01-10T11:59:59Z',
    seq: 42,
    sensor: 'scd4x-0',
    measurements: {
      co2Ppm: measurement(812),
      tempC: measurement(21.5),
      humidityPct: measurement(55.2),
    },
    sensorStatus: { ok: true, consecutiveFailures: 0, lastSuccessTs: null },
    ...overrides,
  } as Record<string, unknown>;
}

function helloPayload(overrides: Record<string, unknown> = {}) {
  return {
    schema: MQTT_SCHEMAS.hello,
    node: 'elantris',
    ts: '2026-01-10T11:59:59Z',
    kind: NodeKind.RaspberryPi,
    agentName: 'agent-linux',
    agentVersion: '1.0.0',
    bootId: 'boot-1',
    capabilities: {
      contractVersion: 1,
      gpio: { pins: [16], supportsReadback: true },
      sensors: [],
      hasRtc: true,
    },
    ...overrides,
  } as Record<string, unknown>;
}

describe('parseNodeTopic', () => {
  it.each([
    ['tempestas/v1/node/elantris/hello', 'hello'],
    ['tempestas/v1/node/elantris/status', 'status'],
    ['tempestas/v1/node/elantris/gpio/set', 'gpio-set'],
    ['tempestas/v1/node/elantris/gpio/result', 'gpio-result'],
    ['tempestas/v1/node/elantris/control/heartbeat', 'heartbeat'],
    ['tempestas/v1/node/elantris/alarm', 'alarm'],
    ['tempestas/v1/node/elantris/update', 'update'],
    ['tempestas/v1/node/elantris/update/status', 'update-status'],
    ['tempestas/v1/node/elantris/config/result', 'node-config-result'],
    ['tempestas/v1/node/elantris/config', 'node-config'],
    ['tempestas/v1/node/elantris/reboot', 'reboot'],
  ])('parses %s as %s', (topic, kind) => {
    expect(parseNodeTopic(topic)).toEqual({ nodeId: 'elantris', kind });
  });

  it('parses a sensor sample and keeps the sensor id', () => {
    expect(
      parseNodeTopic('tempestas/v1/node/elantris/sensor/scd4x-0/sample'),
    ).toEqual({
      nodeId: 'elantris',
      kind: 'sample',
      sensorId: 'scd4x-0',
    });
  });

  it('parses a per-pin state topic and keeps the pin as a number', () => {
    expect(parseNodeTopic('tempestas/v1/node/elantris/gpio/state/16')).toEqual({
      nodeId: 'elantris',
      kind: 'gpio-state',
      pin: 16,
    });
  });

  it('ignores anything outside the node tree, including the server status', () => {
    expect(parseNodeTopic('tempestas/v1/server/status')).toBeNull();
    expect(parseNodeTopic('some/other/topic')).toBeNull();
    expect(parseNodeTopic('tempestas/v1/node/elantris')).toBeNull();
  });

  it('reports an unrecognised subtopic as unknown rather than guessing', () => {
    expect(
      parseNodeTopic('tempestas/v1/node/elantris/gpio/state/abc')?.kind,
    ).toBe('unknown');
    expect(
      parseNodeTopic('tempestas/v1/node/elantris/something/new')?.kind,
    ).toBe('unknown');
  });

  it('treats a gpio/sync as unknown, so a stray one is not a command and raises no conflict', () => {
    const kind = parseNodeTopic('tempestas/v1/node/elantris/gpio/sync')?.kind;
    expect(kind).toBe('unknown');
    expect(isCommandTopicKind(kind ?? 'unknown')).toBe(false);
  });
});

describe('parseJson', () => {
  it('rejects a non-object, so a bare number cannot be treated as a payload', () => {
    expect(parseJson('42')).toMatchObject({ ok: false });
    expect(parseJson('[]')).toMatchObject({ ok: false });
    expect(parseJson('not json')).toMatchObject({ ok: false });
  });

  // This is how a retained message is deleted, not a fault.
  it('reports an empty payload distinctly, because that is a retained clear', () => {
    expect(parseJson('')).toEqual({ ok: false, reason: 'empty payload' });
  });
});

describe('schema majors', () => {
  it.each([['sample/2'], ['sample/0'], ['sample'], [''], [undefined], [7]])(
    'refuses schema %s rather than parsing hopefully',
    (schema) => {
      const decoded = decodeSample(
        samplePayload({ schema }),
        'elantris',
        'scd4x-0',
        NOW,
      );
      expect(decoded).toMatchObject({ ok: false });
    },
  );
});

describe('decodeSample', () => {
  it('server-stamps the receipt time and keeps the node seq', () => {
    const decoded = decodeSample(samplePayload(), 'elantris', 'scd4x-0', NOW);
    expect(decoded).toEqual({
      ok: true,
      value: {
        nodeId: 'elantris',
        sensorId: 'scd4x-0',
        receivedAt: NOW,
        temperature: 21.5,
        humidity: 55.2,
        co2: 812,
        nodeSeq: 42,
      },
    });
  });

  // Null, never zero: the burner's daytime branch fails safe on it.
  it('maps an invalid CO2 to null and keeps the sample', () => {
    const payload = samplePayload({
      measurements: {
        co2Ppm: {
          value: null,
          valid: false,
          unit: 'ppm',
          reason: 'ZERO_READING',
        },
        tempC: measurement(21.5),
        humidityPct: measurement(55.2),
      },
    });
    expect(decodeSample(payload, 'elantris', 'scd4x-0', NOW)).toMatchObject({
      ok: true,
      value: { co2: null, temperature: 21.5 },
    });
  });

  // What a DS18B20 sends; dropping it would leave the pumphouse with no temperature.
  it('keeps a temperature-only sample, with humidity and CO2 null', () => {
    const notMeasured = (unit: string) => ({
      value: null,
      valid: false,
      unit,
      reason: 'not-measured',
    });
    const payload = samplePayload({
      measurements: {
        co2Ppm: notMeasured('ppm'),
        tempC: measurement(1.5),
        humidityPct: notMeasured('%'),
      },
    });
    expect(decodeSample(payload, 'pumphouse', 'pipes', NOW)).toMatchObject({
      ok: true,
      value: { sensorId: 'pipes', temperature: 1.5, humidity: null, co2: null },
    });
  });

  // Every rule reads temperature, so a sample without it is nothing.
  it('drops a sample whose temperature is invalid', () => {
    const payload = samplePayload({
      measurements: {
        co2Ppm: measurement(812),
        tempC: { value: null, valid: false, unit: 'C' },
        humidityPct: measurement(55.2),
      },
    });
    expect(decodeSample(payload, 'elantris', 'scd4x-0', NOW)).toMatchObject({
      ok: false,
    });
  });

  it('drops a refused temperature as a reading, even with its reason', () => {
    const payload = samplePayload({
      measurements: {
        co2Ppm: measurement(null),
        tempC: refusedTemperature('PROBE_MISSING'),
        humidityPct: measurement(null),
      },
    });
    expect(decodeSample(payload, 'patji', 'pipes', NOW)).toMatchObject({
      ok: false,
    });
  });

  it('drops a sample claiming valid with a non-finite value', () => {
    const payload = samplePayload({
      measurements: {
        co2Ppm: measurement(812),
        tempC: { value: Number.NaN, valid: true, unit: 'C' },
        humidityPct: measurement(55.2),
      },
    });
    expect(decodeSample(payload, 'elantris', 'scd4x-0', NOW)).toMatchObject({
      ok: false,
    });
  });

  it('drops a sample with no measurements at all', () => {
    expect(
      decodeSample(
        samplePayload({ measurements: undefined }),
        'elantris',
        'scd4x-0',
        NOW,
      ),
    ).toMatchObject({ ok: false });
  });

  it('carries a null seq when the node sends none, rather than inventing one', () => {
    const decoded = decodeSample(
      samplePayload({ seq: undefined }),
      'elantris',
      'scd4x-0',
      NOW,
    );
    expect(decoded).toMatchObject({ ok: true, value: { nodeSeq: null } });
  });
});

describe('readHelloEnvironment', () => {
  it('reads an agent from before contract 1.4, which sends none, as production', () => {
    expect(readHelloEnvironment({})).toBe('production');
  });

  it('takes whatever the hello names, so an unknown one is never mistaken for this site', () => {
    expect(readHelloEnvironment({ environment: 'staging' })).toBe('staging');
    expect(readHelloEnvironment({ environment: null })).toBe('null');
  });
});

describe('decodeHello', () => {
  it('accepts a well-formed hello', () => {
    expect(decodeHello(helloPayload(), 'elantris', NOW)).toMatchObject({
      ok: true,
      value: {
        nodeId: 'elantris',
        bootId: 'boot-1',
        kind: NodeKind.RaspberryPi,
      },
    });
  });

  it('carries the revision it runs and whether it takes settings from the leader', () => {
    expect(
      decodeHello(
        helloPayload({
          configRevision: 3,
          configId: 'config-3',
          takesConfig: true,
        }),
        'elantris',
        NOW,
      ),
    ).toMatchObject({
      value: { configRevision: 3, configId: 'config-3', takesConfig: true },
    });
  });

  // Agents before contract 1.5 say neither, and a node that does not say it takes settings is never offered them.
  it.each([
    [{}],
    [{ configRevision: null, takesConfig: false }],
    [{ configRevision: 0, configId: 7, takesConfig: 'yes' }],
  ])('reads no revision and no settings from %j', (fields) => {
    expect(decodeHello(helloPayload(fields), 'elantris', NOW)).toMatchObject({
      value: { configRevision: null, configId: null, takesConfig: false },
    });
  });

  it.each([
    [{ deadManS: 600 }, 600],
    [{ deadManS: 45.5 }, 45.5],
    // Before contract 1.7 a hello says nothing, and an unreadable one is not guessed at.
    [{}, null],
    [{ deadManS: null }, null],
    [{ deadManS: '600' }, null],
    [{ deadManS: -1 }, null],
  ])('reads from %j the dead-man the node runs', (fields, deadManS) => {
    expect(decodeHello(helloPayload(fields), 'elantris', NOW)).toMatchObject({
      value: { deadManS },
    });
  });

  it.each([
    [undefined, false],
    [7, false],
    [8, true],
    [9, true],
  ])(
    'with a board in a hello on contract minor %s, believes it: %s',
    (contractMinor, isBelieved) => {
      const decoded = decodeHello(
        helloPayload({
          capabilities: {
            contractVersion: 1,
            contractMinor,
            sensors: [],
            hasRtc: true,
          },
          board: { takesSettings: true, takesReboot: true },
        }),
        'elantris',
        NOW,
      );

      expect(decoded).toMatchObject({
        ok: true,
        value: {
          board: isBelieved ? { takesSettings: true, takesReboot: true } : null,
        },
      });
    },
  );

  it.each([
    [{ updatesThrough: 'apt' }, 'apt'],
    [{ updatesThrough: 'bundle' }, 'bundle'],
    [{}, null],
    [{ updatesThrough: 'snap' }, null],
  ])('reads how the agent updates from %j', (fields, updatesThrough) => {
    expect(decodeHello(helloPayload(fields), 'elantris', NOW)).toMatchObject({
      value: { updatesThrough },
    });
  });

  it('carries the agent name', () => {
    expect(decodeHello(helloPayload(), 'elantris', NOW)).toMatchObject({
      value: { agentName: 'agent-linux' },
    });
  });

  // Agents older than contract 1.0's agent name still say hello.
  it('accepts a hello without an agent name', () => {
    expect(
      decodeHello(helloPayload({ agentName: undefined }), 'elantris', NOW),
    ).toMatchObject({ ok: true, value: { agentName: null } });
  });

  // Without a bootId a reboot is undetectable and the reading dedupe loses its scope.
  it.each([[undefined], ['']])('refuses a hello with bootId %s', (bootId) => {
    expect(
      decodeHello(helloPayload({ bootId }), 'elantris', NOW),
    ).toMatchObject({ ok: false });
  });

  it('refuses a hello with no capabilities, or the wrong contract version', () => {
    expect(
      decodeHello(helloPayload({ capabilities: undefined }), 'elantris', NOW),
    ).toMatchObject({
      ok: false,
    });
    expect(
      decodeHello(
        helloPayload({
          capabilities: { contractVersion: 2, sensors: [], hasRtc: true },
        }),
        'elantris',
        NOW,
      ),
    ).toMatchObject({ ok: false });
  });

  it('refuses a hello with no kind', () => {
    expect(
      decodeHello(helloPayload({ kind: undefined }), 'elantris', NOW),
    ).toMatchObject({
      ok: false,
    });
  });
});

describe('decodeStatus', () => {
  it.each([
    ['online', true],
    ['offline', false],
  ])('maps %s', (state, online) => {
    expect(
      decodeStatus(
        { schema: MQTT_SCHEMAS.status, node: 'elantris', ts: '', state },
        'elantris',
        NOW,
      ),
    ).toEqual({ ok: true, value: { nodeId: 'elantris', online, at: NOW } });
  });

  // Stale is not off, and guessing online is worse still.
  it('refuses an unknown state rather than defaulting', () => {
    expect(
      decodeStatus(
        {
          schema: MQTT_SCHEMAS.status,
          node: 'elantris',
          ts: '',
          state: 'maybe',
        },
        'elantris',
        NOW,
      ),
    ).toMatchObject({ ok: false });
  });
});

describe('decodeGpioState', () => {
  const TS = '2026-09-10T20:50:00.000Z';

  it("records a known level and the node's own timestamp", () => {
    const raw = {
      schema: MQTT_SCHEMAS.gpioState,
      node: 'e',
      ts: TS,
      pin: 16,
      level: 0,
      known: true,
    };
    expect(decodeGpioState(raw, 16)).toEqual({
      ok: true,
      value: { pin: 16, level: 0, known: true, observedAt: new Date(TS) },
    });
  });

  // Defaulting to our clock would restart a burner's cooldown from receipt.
  it.each([
    ['', 'empty'],
    ['not-a-date', 'garbage'],
  ])('refuses an unparseable ts (%s)', (ts) => {
    const raw = {
      schema: MQTT_SCHEMAS.gpioState,
      node: 'e',
      ts,
      pin: 16,
      level: 0,
      known: true,
    };
    expect(decodeGpioState(raw, 16)).toMatchObject({
      ok: false,
      reason: /unparseable ts/,
    });
  });

  // `known: false` is a first-class state, not an error. Stale is not off.
  it('accepts an explicitly unknown line', () => {
    const raw = {
      schema: MQTT_SCHEMAS.gpioState,
      node: 'e',
      ts: TS,
      pin: 16,
      level: null,
      known: false,
    };
    expect(decodeGpioState(raw, 16)).toEqual({
      ok: true,
      value: {
        pin: 16,
        level: null,
        known: false,
        observedAt: new Date(TS),
      },
    });
  });

  it('refuses a line claiming to be known with no usable level', () => {
    const raw = {
      schema: MQTT_SCHEMAS.gpioState,
      node: 'e',
      ts: '',
      pin: 16,
      level: null,
      known: true,
    };
    expect(decodeGpioState(raw, 16)).toMatchObject({ ok: false });
  });
});

describe('verifyResult', () => {
  const requested: PinCommand[] = [{ pin: 16, level: 0 }];

  function result(
    overrides: Partial<GpioResultPayload> = {},
  ): GpioResultPayload {
    return {
      schema: MQTT_SCHEMAS.gpioResult,
      node: 'elantris',
      ts: '',
      id: 'cmd-1',
      ok: true,
      lines: [{ pin: 16, requested: 0, readback: 0, ok: true }],
      ...overrides,
    };
  }

  it('passes when every requested pin read back what was asked', () => {
    expect(verifyResult(result(), requested)).toBeNull();
  });

  // The old system updated the row anyway, and the UI showed a heater running.
  it('fails on a readback that disagrees with the command', () => {
    const mismatch = result({
      lines: [{ pin: 16, requested: 0, readback: 1, ok: true }],
    });
    expect(verifyResult(mismatch, requested)).toMatchObject({ ok: false });
  });

  // `null` means unknown, and unknown on a burner relay must not be believed.
  it('fails on an unknown readback, even when the node says ok', () => {
    const unknown = result({
      lines: [{ pin: 16, requested: 0, readback: null, ok: true }],
    });
    expect(verifyResult(unknown, requested)).toMatchObject({ ok: false });
  });

  it('fails when the node reports overall failure', () => {
    const failed = result({
      ok: false,
      lines: [
        {
          pin: 16,
          requested: 0,
          readback: null,
          ok: false,
          error: 'GPIO_LINE_BUSY',
        },
      ],
    });
    expect(verifyResult(failed, requested)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('GPIO_LINE_BUSY'),
    });
  });

  it('fails when a requested pin is missing from the result entirely', () => {
    const other = result({
      lines: [{ pin: 20, requested: 0, readback: 0, ok: true }],
    });
    expect(verifyResult(other, requested)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('no result for pin 16'),
    });
  });
});

describe('builders', () => {
  it('stamps every command with an expiry', () => {
    const payload = buildGpioSet(
      { nodeId: 'elantris', now: NOW },
      'cmd-1',
      'ctl',
      [{ pin: 16, level: 0 }],
      15_000,
    );
    expect(payload).toMatchObject({
      schema: MQTT_SCHEMAS.gpioSet,
      node: 'elantris',
      id: 'cmd-1',
      issuedBy: 'ctl',
      expiresAt: '2026-01-10T12:00:15.000Z',
      lines: [{ pin: 16, level: 0 }],
    });
  });

  it('builds an update that expires and names this server as its issuer', () => {
    const payload = buildUpdate(
      { nodeId: 'patji', now: NOW },
      'nestjs-1',
      {
        id: 'update-1',
        app: AgentApp.Linux,
        version: '1.1.1',
        manifestUrl:
          'http://elantris:7000/api/agent-releases/agent-linux/1.1.1/manifest.json',
        manifestSha256: 'a'.repeat(64),
      },
      30_000,
    );
    expect(payload).toEqual({
      schema: MQTT_SCHEMAS.update,
      node: 'patji',
      ts: NOW.toISOString(),
      id: 'update-1',
      issuedBy: 'nestjs-1',
      expiresAt: '2026-01-10T12:00:30.000Z',
      app: AgentApp.Linux,
      version: '1.1.1',
      manifestUrl:
        'http://elantris:7000/api/agent-releases/agent-linux/1.1.1/manifest.json',
      manifestSha256: 'a'.repeat(64),
    });
  });

  it('builds an apt update with no manifest, since apt checks the signed index', () => {
    const payload = buildUpdate(
      { nodeId: 'taldain', now: NOW },
      'nestjs-1',
      {
        id: 'update-2',
        app: AgentApp.Linux,
        version: '1.6.3',
        through: UpdatesThrough.Apt,
      },
      30_000,
    );
    expect(payload).toEqual({
      schema: MQTT_SCHEMAS.update,
      node: 'taldain',
      ts: NOW.toISOString(),
      id: 'update-2',
      issuedBy: 'nestjs-1',
      expiresAt: '2026-01-10T12:00:30.000Z',
      app: AgentApp.Linux,
      version: '1.6.3',
      through: UpdatesThrough.Apt,
    });
  });

  it('builds a configuration that expires and names this server as its issuer', () => {
    const payload = buildNodeConfig(
      { nodeId: 'taldain', now: NOW },
      'nestjs-1',
      {
        id: 'config-1',
        revision: 4,
        sensor: { kind: 'scd4x', sampleIntervalS: 10 },
        lines: [{ pin: 20, failsafe: 1 }],
        deadManS: 600,
        boardSettings: { isI2cOn: false, oneWirePin: 17 },
      },
      30_000,
    );
    expect(payload).toEqual({
      schema: MQTT_SCHEMAS.nodeConfig,
      node: 'taldain',
      ts: NOW.toISOString(),
      id: 'config-1',
      issuedBy: 'nestjs-1',
      expiresAt: '2026-01-10T12:00:30.000Z',
      revision: 4,
      sensor: { kind: 'scd4x', sampleIntervalS: 10 },
      lines: [{ pin: 20, failsafe: 1 }],
      deadManS: 600,
      boardSettings: { isI2cOn: false, oneWirePin: 17 },
    });
  });

  it('leaves the dead-man and the board settings out when none are to be sent', () => {
    const payload = buildNodeConfig(
      { nodeId: 'taldain', now: NOW },
      'nestjs-1',
      {
        id: 'config-1',
        revision: 4,
        sensor: { kind: 'none' },
        lines: [],
        deadManS: null,
        boardSettings: null,
      },
      30_000,
    );
    expect(payload).not.toHaveProperty('deadManS');
    expect(payload).not.toHaveProperty('boardSettings');
  });

  it('builds a reboot order that expires, names its issuer and carries nothing else', () => {
    expect(
      buildReboot(
        { nodeId: 'taldain', now: NOW },
        'nestjs-1',
        'reboot-1',
        30_000,
      ),
    ).toEqual({
      schema: MQTT_SCHEMAS.reboot,
      node: 'taldain',
      ts: NOW.toISOString(),
      id: 'reboot-1',
      issuedBy: 'nestjs-1',
      expiresAt: '2026-01-10T12:00:30.000Z',
    });
    expect(mqttQos.reboot).toEqual({ qos: 1, retain: false });
  });

  it('builds the server status the LWT uses', () => {
    expect(buildStatus('server', 'offline', NOW)).toEqual({
      schema: MQTT_SCHEMAS.status,
      node: 'server',
      ts: NOW.toISOString(),
      state: 'offline',
    });
  });

  it('builds a hello request naming the server that asks', () => {
    expect(buildHelloRequest('nestjs-7', NOW)).toEqual({
      schema: MQTT_SCHEMAS.helloRequest,
      node: 'server',
      ts: NOW.toISOString(),
      requestedBy: 'nestjs-7',
    });
  });
});

describe('decodeAlarm', () => {
  it('accepts a well-formed alarm', () => {
    const raw = {
      schema: MQTT_SCHEMAS.alarm,
      node: 'elantris',
      ts: '',
      code: 'DEADMAN_TRIPPED',
      severity: 'critical',
      message: 'no heartbeat',
    };
    expect(decodeAlarm(raw)).toMatchObject({
      ok: true,
      value: { code: 'DEADMAN_TRIPPED' },
    });
  });

  it('refuses an alarm with no code or message', () => {
    expect(
      decodeAlarm({
        schema: MQTT_SCHEMAS.alarm,
        node: 'e',
        ts: '',
        severity: 'info',
      }),
    ).toMatchObject({ ok: false });
  });
});

describe('decodeResult', () => {
  it('refuses a result with no id or lines', () => {
    expect(
      decodeResult({ schema: MQTT_SCHEMAS.gpioResult, node: 'e', ts: '' }),
    ).toMatchObject({
      ok: false,
    });
  });
});

describe('decodeUpdateStatus', () => {
  const status = {
    schema: MQTT_SCHEMAS.updateStatus,
    node: 'patji',
    ts: '2026-01-10T12:00:00Z',
    id: 'update-1',
    state: UpdateState.RolledBack,
    reason: 'no heartbeat after the restart',
  };

  it('accepts a status with an id and a known state', () => {
    expect(decodeUpdateStatus(status)).toEqual({ ok: true, value: status });
  });

  it('refuses a state the contract does not name', () => {
    expect(decodeUpdateStatus({ ...status, state: 'exploded' })).toMatchObject({
      ok: false,
    });
  });

  it('refuses another contract major', () => {
    expect(
      decodeUpdateStatus({ ...status, schema: 'updateStatus/2' }),
    ).toMatchObject({ ok: false });
  });
});

describe('decodeNodeConfigResult', () => {
  const result = {
    schema: MQTT_SCHEMAS.nodeConfigResult,
    node: 'taldain',
    ts: '2026-01-10T12:00:00Z',
    id: 'config-1',
    revision: 4,
    accepted: false,
    reason: 'it names pins this node will not claim',
    refusedPins: [{ pin: 3, reason: 'BCM 3: it carries the I2C bus' }],
  };

  it('accepts a refusal naming each refused pin', () => {
    expect(decodeNodeConfigResult(result)).toEqual({ ok: true, value: result });
  });

  it('reads an acceptance with no refused pins as an empty list', () => {
    const acceptance = {
      schema: result.schema,
      node: result.node,
      ts: result.ts,
      id: result.id,
      revision: result.revision,
      accepted: true,
    };
    expect(decodeNodeConfigResult(acceptance)).toMatchObject({
      ok: true,
      value: { accepted: true, refusedPins: [] },
    });
  });

  it.each([
    [{ id: undefined }],
    [{ revision: 0 }],
    [{ accepted: 'no' }],
    [{ refusedPins: [{ pin: 'three' }] }],
    [{ schema: 'nodeConfigResult/2' }],
  ])('refuses %j', (fields) => {
    expect(decodeNodeConfigResult({ ...result, ...fields })).toMatchObject({
      ok: false,
    });
  });
});

describe('the command topics', () => {
  it('include the update and config commands alongside gpio', () => {
    expect(isCommandTopicKind('gpio-set')).toBe(true);
    expect(isCommandTopicKind('update')).toBe(true);
    expect(isCommandTopicKind('node-config')).toBe(true);
    expect(isCommandTopicKind('reboot')).toBe(true);
    expect(isCommandTopicKind('alarm')).toBe(false);
    expect(isCommandTopicKind('unknown')).toBe(false);
  });

  it('read the issuer from the field each command names it in', () => {
    const command = { issuedBy: 'laptop' };

    expect(readCommandIssuer('gpio-set', command)).toBe('laptop');
    expect(readCommandIssuer('update', command)).toBe('laptop');
    expect(readCommandIssuer('node-config', command)).toBe('laptop');
    expect(readCommandIssuer('reboot', command)).toBe('laptop');
  });
});

describe('decodeSensorRefusal', () => {
  function refusedSample(tempC: unknown, overrides = {}) {
    return samplePayload({
      measurements: {
        co2Ppm: measurement(null),
        tempC,
        humidityPct: measurement(null),
      },
      ...overrides,
    });
  }

  it('reads why a node refused a temperature, server-stamped', () => {
    const payload = refusedSample(refusedTemperature('PROBE_MISSING'));
    expect(decodeSensorRefusal(payload, 'patji', 'pipes', NOW)).toEqual({
      nodeId: 'patji',
      sensorId: 'pipes',
      receivedAt: NOW,
      reason: 'PROBE_MISSING',
    });
  });

  it('is nothing for a sample with a valid temperature', () => {
    expect(
      decodeSensorRefusal(samplePayload(), 'elantris', 'scd4x-0', NOW),
    ).toBeNull();
  });

  it.each([
    ['no reason', { value: null, valid: false, unit: 'C' }],
    ['an empty reason', refusedTemperature('')],
    ['a reason that is not text', { ...refusedTemperature('x'), reason: 7 }],
    ['no temperature at all', undefined],
  ])('is nothing for a temperature with %s', (_description, tempC) => {
    expect(
      decodeSensorRefusal(refusedSample(tempC), 'patji', 'pipes', NOW),
    ).toBeNull();
  });

  it('is nothing for a sample in an unknown schema', () => {
    const payload = refusedSample(refusedTemperature('PROBE_MISSING'), {
      schema: 'sample/9',
    });
    expect(decodeSensorRefusal(payload, 'patji', 'pipes', NOW)).toBeNull();
  });
});
