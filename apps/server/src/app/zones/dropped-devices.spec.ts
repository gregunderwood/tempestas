import { Logger } from '@nestjs/common';
import {
  ApiErrorCode,
  DeviceRole,
  NodeStatus,
  type RuleTemplate,
} from '@tempestas/domain';
import type { DeviceEntity } from '../devices/models';
import { HardwareError } from '../hardware/hardware.service';
import type { TemplateApply } from './dropped-devices';
import {
  buildDevice,
  buildDroppedDevicesBench,
  buildNode,
  FROST_PROTECTION,
  GREENHOUSE_CO2,
  MINIMUM_OFF_ENDS,
  RESTING,
  RUNNING,
  WITHIN_MINIMUM_OFF_TIME,
  type BenchOptions,
} from './dropped-devices.fixtures';
import type { ZoneEntity } from './models';

const BURNER_PIN = 5;
const HEATER_PIN = 6;
const HEAT_TAPE_PIN = 13;
const OFFLINE = new HardwareError(
  ApiErrorCode.NodeOffline,
  'Node "sim-pi" is offline; its last will has fired',
);

function buildBurner(overrides: Partial<DeviceEntity> = {}): DeviceEntity {
  return buildDevice({
    id: 'burner',
    role: DeviceRole.Co2Generator,
    gpio: BURNER_PIN,
    ...RUNNING,
    ...overrides,
  });
}

function buildHeater(overrides: Partial<DeviceEntity> = {}): DeviceEntity {
  return buildDevice({
    id: 'heater',
    role: DeviceRole.Heater,
    gpio: HEATER_PIN,
    ...RESTING,
    ...overrides,
  });
}

function applyTo(
  enabledRoles: DeviceRole[],
  template: RuleTemplate,
): TemplateApply {
  return {
    zone: {
      id: 'zone-id',
      slug: 'greenhouse',
      displayName: 'Greenhouse',
      rulesConfig: { enabledRoles },
    } as ZoneEntity,
    template,
  };
}

const DROPS_THE_BURNER = applyTo([DeviceRole.Co2Generator], FROST_PROTECTION);
const DROPS_THE_HEAT = applyTo(
  [DeviceRole.Heater, DeviceRole.HeatTape],
  GREENHOUSE_CO2,
);

function spyOnLogger() {
  return {
    log: vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
    error: vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined),
  };
}

describe('DroppedDevices', () => {
  afterEach(() => vi.restoreAllMocks());

  describe('findByPlan', () => {
    it('finds nothing to switch when the template drives every role the zone does', async () => {
      const { droppedDevices } = buildDroppedDevicesBench([buildHeater()]);

      expect(
        await droppedDevices.findByPlan(
          applyTo([DeviceRole.Heater], FROST_PROTECTION),
        ),
      ).toEqual({ 'end-on': [], 'switch-off': [], 'leave-held': [] });
    });

    it('leaves alone a device in a role the zone did not own', async () => {
      const lights = buildDevice({ id: 'lights', role: DeviceRole.Lights });
      const burner = buildBurner();
      const { droppedDevices } = buildDroppedDevicesBench([lights, burner]);

      const plan = await droppedDevices.findByPlan(DROPS_THE_BURNER);

      expect(plan['switch-off']).toEqual([burner]);
    });

    it('separates heat, other loads and what a person holds', async () => {
      const heater = buildHeater();
      const heldHeater = buildHeater({
        id: 'held heater',
        rulesEnabled: false,
      });
      const fan = buildDevice({ id: 'fan', role: DeviceRole.ExhaustFan });
      const { droppedDevices } = buildDroppedDevicesBench([
        heater,
        heldHeater,
        fan,
      ]);

      expect(
        await droppedDevices.findByPlan(
          applyTo([DeviceRole.Heater, DeviceRole.ExhaustFan], GREENHOUSE_CO2),
        ),
      ).toEqual({
        'end-on': [heater],
        'switch-off': [fan],
        'leave-held': [heldHeater],
      });
    });
  });

  describe('switchOff', () => {
    async function switchOff(devices: DeviceEntity[], options?: BenchOptions) {
      const bench = buildDroppedDevicesBench(devices, options);
      const dropped = await bench.droppedDevices.switchOff(
        devices,
        DROPS_THE_BURNER,
      );
      return { dropped, setPin: bench.setPin };
    }

    it('switches a running burner off and logs the template that did it', async () => {
      const logger = spyOnLogger();

      const { dropped, setPin } = await switchOff([buildBurner()]);

      expect(setPin).toHaveBeenCalledExactlyOnceWith(
        'sim-pi',
        expect.objectContaining({ pin: BURNER_PIN, level: 1 }),
      );
      expect(dropped).toEqual([
        {
          deviceId: 'burner',
          deviceName: 'burner',
          role: DeviceRole.Co2Generator,
          outcome: 'switched-off',
          reason: null,
        },
      ]);
      expect(logger.log).toHaveBeenCalledWith(
        'Template "frost-protection" on zone "greenhouse": burner switched off',
      );
    });

    it('calls a burner already off only because its node reports it off', async () => {
      const { dropped, setPin } = await switchOff([buildBurner(RESTING)]);

      expect(setPin).not.toHaveBeenCalled();
      expect(dropped[0]).toMatchObject({
        outcome: 'already-off',
        reason: null,
      });
    });

    it.each([
      ['unknown', null],
      ['on', 0 as const],
    ])(
      'does not call a burner off when its row says off and its node says %s',
      async (_description, level) => {
        const { dropped } = await switchOff([buildBurner(RESTING)], {
          reportedLevels: new Map([[BURNER_PIN, level]]),
        });

        expect(dropped[0]).toMatchObject({
          outcome: 'not-confirmed-off',
          reason: 'Its agent does not report it off now',
        });
      },
    );

    it('does not take the word of a node that has gone offline', async () => {
      const { dropped } = await switchOff([
        buildBurner({ ...RESTING, node: buildNode({ online: false }) }),
      ]);

      expect(dropped[0].outcome).toBe('not-confirmed-off');
    });

    it('names a running burner whose agent is offline, and logs it as an error', async () => {
      const logger = spyOnLogger();

      const { dropped } = await switchOff([buildBurner()], {
        failuresByPin: new Map([[BURNER_PIN, OFFLINE]]),
      });

      expect(dropped[0]).toMatchObject({
        deviceName: 'burner',
        outcome: 'not-confirmed-off',
        reason: OFFLINE.message,
      });
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('burner is NOT confirmed off'),
      );
    });

    it('switches the rest of a role off when one of its agents does not answer', async () => {
      const { dropped } = await switchOff(
        [buildBurner(), buildBurner({ id: 'second burner', gpio: 16 })],
        { failuresByPin: new Map([[BURNER_PIN, OFFLINE]]) },
      );

      expect(dropped.map(({ outcome }) => outcome)).toEqual([
        'not-confirmed-off',
        'switched-off',
      ]);
    });
  });

  describe('endHeatOn', () => {
    function endHeatOn(devices: DeviceEntity[], options?: BenchOptions) {
      const bench = buildDroppedDevicesBench(devices, options);
      return {
        ending: bench.droppedDevices.endHeatOn(devices, DROPS_THE_HEAT),
        setPin: bench.setPin,
      };
    }

    it('switches a resting heater on and logs it', async () => {
      const logger = spyOnLogger();

      const { ending, setPin } = endHeatOn([buildHeater()]);

      expect(await ending).toEqual([
        expect.objectContaining({ outcome: 'switched-on', reason: null }),
      ]);
      expect(setPin).toHaveBeenCalledExactlyOnceWith(
        'sim-pi',
        expect.objectContaining({ pin: HEATER_PIN, level: 0 }),
      );
      expect(logger.log).toHaveBeenCalledWith(
        'Template "greenhouse-co2" on zone "greenhouse": heater switched on',
      );
    });

    it('leaves a running heater on without a command', async () => {
      const { ending, setPin } = endHeatOn([buildHeater(RUNNING)]);

      expect((await ending)[0].outcome).toBe('already-on');
      expect(setPin).not.toHaveBeenCalled();
    });

    it('refuses, never forces, a heater inside its minimum off time and says when it ends', async () => {
      const { ending, setPin } = endHeatOn([
        buildHeater(WITHIN_MINIMUM_OFF_TIME),
      ]);

      await expect(ending).rejects.toMatchObject({
        status: 409,
        response: {
          code: ApiErrorCode.HeatNotConfirmedOn,
          details: {
            devices: [
              {
                deviceId: 'heater',
                deviceName: 'heater',
                role: DeviceRole.Heater,
                reason: 'heater is within its minimum-off time',
                canTurnOnAt: MINIMUM_OFF_ENDS,
              },
            ],
          },
        },
      });
      expect(setPin).not.toHaveBeenCalled();
    });

    it.each([
      ['its agent is offline', buildHeater(), { failure: OFFLINE }],
      [
        'its agent is not admitted',
        buildHeater({ node: buildNode({ status: NodeStatus.Pending }) }),
        {},
      ],
      [
        'its row says on and its agent is offline',
        buildHeater({ ...RUNNING, node: buildNode({ online: false }) }),
        {},
      ],
      [
        'its row says on and its agent is not admitted',
        buildHeater({
          ...RUNNING,
          node: buildNode({ status: NodeStatus.Disabled }),
        }),
        {},
      ],
    ])(
      'refuses when %s',
      async (_description, heater, { failure }: { failure?: Error }) => {
        const { ending } = endHeatOn([heater], {
          failuresByPin: failure ? new Map([[HEATER_PIN, failure]]) : undefined,
        });

        await expect(ending).rejects.toMatchObject({
          response: {
            code: ApiErrorCode.HeatNotConfirmedOn,
            details: { devices: [{ deviceName: 'heater', canTurnOnAt: null }] },
          },
        });
      },
    );

    describe('with two heat devices', () => {
      function buildHeatTape(
        overrides: Partial<DeviceEntity> = {},
      ): DeviceEntity {
        return buildDevice({
          id: 'heat tape',
          role: DeviceRole.HeatTape,
          gpio: HEAT_TAPE_PIN,
          ...RESTING,
          ...overrides,
        });
      }

      it.each([
        ['is inside its minimum off time', WITHIN_MINIMUM_OFF_TIME],
        ['is on an offline agent', { node: buildNode({ online: false }) }],
        [
          'is on an agent not admitted',
          { node: buildNode({ status: NodeStatus.Pending }) },
        ],
        [
          'is on by its row, on an offline agent',
          { ...RUNNING, node: buildNode({ online: false }) },
        ],
      ])(
        'switches neither on when one %s',
        async (_description, heatTapeOverrides) => {
          const { ending, setPin } = endHeatOn([
            buildHeater(),
            buildHeatTape(heatTapeOverrides),
          ]);

          await expect(ending).rejects.toMatchObject({
            response: {
              details: {
                devices: [{ deviceName: 'heat tape' }],
                switchedOn: [],
              },
            },
          });
          expect(setPin).not.toHaveBeenCalled();
        },
      );

      it('switches neither on when the node does not report one that is on by its row', async () => {
        const { ending, setPin } = endHeatOn(
          [buildHeater(), buildHeatTape(RUNNING)],
          { reportedLevels: new Map([[HEAT_TAPE_PIN, null]]) },
        );

        await expect(ending).rejects.toMatchObject({
          response: {
            details: {
              devices: [{ reason: 'Its agent does not report it on now' }],
            },
          },
        });
        expect(setPin).not.toHaveBeenCalled();
      });

      it('names the heat it did switch on when the other command then fails', async () => {
        const { ending } = endHeatOn([buildHeater(), buildHeatTape()], {
          failuresByPin: new Map([[HEAT_TAPE_PIN, OFFLINE]]),
        });

        await expect(ending).rejects.toMatchObject({
          response: {
            message: expect.stringContaining(
              "back under the zone's rules: heater.",
            ),
            details: {
              devices: [{ deviceName: 'heat tape' }],
              switchedOn: ['heater'],
            },
          },
        });
      });
    });
  });

  it('leaves a device alone that a person took off the rules after it was found', async () => {
    const burner = buildBurner();
    const heater = buildHeater();
    const { droppedDevices, setPin } = buildDroppedDevicesBench([
      burner,
      heater,
    ]);
    const found = [{ ...burner }, { ...heater }];
    burner.rulesEnabled = false;
    heater.rulesEnabled = false;

    const dropped = [
      ...(await droppedDevices.switchOff([found[0]], DROPS_THE_BURNER)),
      ...(await droppedDevices.endHeatOn([found[1]], DROPS_THE_HEAT)),
    ];

    expect(dropped.map(({ outcome }) => outcome)).toEqual([
      'held-by-hand',
      'held-by-hand',
    ]);
    expect(setPin).not.toHaveBeenCalled();
  });

  it('switches nothing a person holds, and says it is held', () => {
    const held = buildBurner({ rulesEnabled: false });
    const { droppedDevices, setPin } = buildDroppedDevicesBench([held]);

    expect(droppedDevices.reportHeld([held], DROPS_THE_BURNER)).toEqual([
      expect.objectContaining({ outcome: 'held-by-hand', reason: null }),
    ]);
    expect(setPin).not.toHaveBeenCalled();
  });
});
