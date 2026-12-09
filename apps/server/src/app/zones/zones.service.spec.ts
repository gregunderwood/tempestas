import { ConfigService } from '@nestjs/config';
import { QueryFailedError, type Repository } from 'typeorm';
import { ApiErrorCode, type ZoneRulesConfig } from '@tempestas/domain';
import type { HardwareService } from '../hardware/hardware.service';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import type { ZoneEntity } from './models';
import { ZonesService } from './zones.service';

const CONFIG = {
  enabledRoles: ['heater'],
  sensorPolicy: { default: { source: 'min', maxAgeMs: 120_000 } },
  rules: {
    heater: {
      kind: 'thermostat',
      mode: 'heat',
      onAtC: 2,
      offAtC: 5,
      onStale: 'on',
    },
  },
  timezone: 'America/Vancouver',
} as ZoneRulesConfig;

const SAVED_AT = new Date('2026-12-08T18:00:00Z');

const SEED_ROOM = {
  slug: 'seed-room',
  displayName: 'Seed room',
  timezone: 'America/Edmonton',
};

interface ServiceOptions {
  isLeader?: boolean;
  isSlugTaken?: boolean;
  saveError?: unknown;
  rows?: Partial<ZoneEntity>[];
}

function makeService(options: ServiceOptions = {}) {
  const find = vi.fn().mockResolvedValue(options.rows ?? []);
  const existsBy = vi.fn().mockResolvedValue(options.isSlugTaken ?? false);
  const create = vi.fn((fields: Partial<ZoneEntity>) => fields);
  const save = vi.fn(async (fields: Partial<ZoneEntity>) => {
    if (options.saveError) throw options.saveError;
    return { ...fields, id: 'new-zone-id', updatedAt: SAVED_AT };
  });
  const publishZoneState = vi.fn();
  const service = new ZonesService(
    { find, existsBy, create, save } as unknown as Repository<ZoneEntity>,
    { isLeader: options.isLeader ?? true } as HardwareService,
    { publishZoneState } as unknown as RealtimeGateway,
    new ConfigService({ TEMPESTAS_TZ: 'America/Winnipeg' }),
  );
  return { service, find, save, publishZoneState };
}

function buildUniqueViolation(): QueryFailedError {
  return new QueryFailedError('INSERT INTO zones', [], {
    code: '23505',
  } as unknown as Error);
}

describe('ZonesService', () => {
  it('returns each zone with its config as stored and when it last changed', async () => {
    const { service, find } = makeService({
      rows: [
        {
          id: 'z1',
          slug: 'pumphouse',
          displayName: 'Pumphouse',
          rulesConfig: CONFIG,
          updatedAt: new Date('2026-11-17T23:15:57Z'),
        },
      ],
    });

    expect(await service.findAll()).toEqual([
      {
        id: 'z1',
        slug: 'pumphouse',
        displayName: 'Pumphouse',
        rulesConfig: CONFIG,
        updatedAt: '2026-11-17T23:15:57.000Z',
      },
    ]);
    expect(find).toHaveBeenCalledWith({ order: { slug: 'ASC' } });
  });

  it("starts a new zone on the server's own timezone", () => {
    const { service } = makeService();

    expect(service.findNewZoneDefaults()).toEqual({
      timezone: 'America/Winnipeg',
    });
  });

  describe('create', () => {
    it('creates a zone with every rule off on the chosen timezone', async () => {
      const { service, save } = makeService();

      const zone = await service.create(SEED_ROOM);

      expect(zone).toEqual({
        id: 'new-zone-id',
        slug: 'seed-room',
        displayName: 'Seed room',
        rulesConfig: {
          enabledRoles: [],
          sensorPolicy: { default: { source: 'mean', maxAgeMs: 120_000 } },
          rules: {},
          timezone: 'America/Edmonton',
        },
        updatedAt: SAVED_AT.toISOString(),
      });
      expect(save).toHaveBeenCalledOnce();
    });

    it('publishes the new zone, so every open zones page shows it', async () => {
      const { service, publishZoneState } = makeService();

      const zone = await service.create(SEED_ROOM);

      expect(publishZoneState).toHaveBeenCalledWith(zone);
    });

    it('trims the name and stores the timezone by its proper name', async () => {
      const { service } = makeService();

      const zone = await service.create({
        ...SEED_ROOM,
        displayName: '  Seed room  ',
        timezone: 'america/vancouver',
      });

      expect(zone.displayName).toBe('Seed room');
      expect(zone.rulesConfig.timezone).toBe('America/Vancouver');
    });

    it.each(['Seed Room', 'seed_room', 'seed--room', '-seed', 'seed-', ''])(
      'refuses the slug %j as not kebab-case',
      async (slug) => {
        const { service, save } = makeService();

        await expect(
          service.create({ ...SEED_ROOM, slug }),
        ).rejects.toMatchObject({
          status: 400,
          response: { code: ApiErrorCode.ZoneSlugInvalid },
        });
        expect(save).not.toHaveBeenCalled();
      },
    );

    it.each(['Mars/Olympus', '+05:00', '', 'Not a zone'])(
      'refuses the timezone %j as not an IANA name',
      async (timezone) => {
        const { service, save } = makeService();

        await expect(
          service.create({ ...SEED_ROOM, timezone }),
        ).rejects.toMatchObject({
          status: 400,
          response: { code: ApiErrorCode.TimezoneUnknown },
        });
        expect(save).not.toHaveBeenCalled();
      },
    );

    it('refuses a slug another zone already has', async () => {
      const { service, save, publishZoneState } = makeService({
        isSlugTaken: true,
      });

      await expect(service.create(SEED_ROOM)).rejects.toMatchObject({
        status: 409,
        response: { code: ApiErrorCode.ZoneSlugTaken },
      });
      expect(save).not.toHaveBeenCalled();
      expect(publishZoneState).not.toHaveBeenCalled();
    });

    it('refuses a slug taken between the check and the insert', async () => {
      const { service, publishZoneState } = makeService({
        saveError: buildUniqueViolation(),
      });

      await expect(service.create(SEED_ROOM)).rejects.toMatchObject({
        status: 409,
        response: { code: ApiErrorCode.ZoneSlugTaken },
      });
      expect(publishZoneState).not.toHaveBeenCalled();
    });

    it('passes on a database failure that is not a clash', async () => {
      const failure = new Error('connection lost');
      const { service } = makeService({ saveError: failure });

      await expect(service.create(SEED_ROOM)).rejects.toBe(failure);
    });

    it('refuses on a follower, which writes no policy', async () => {
      const { service, save } = makeService({ isLeader: false });

      await expect(service.create(SEED_ROOM)).rejects.toMatchObject({
        status: 409,
        response: { code: ApiErrorCode.ControllerIsFollower },
      });
      expect(save).not.toHaveBeenCalled();
    });
  });
});
