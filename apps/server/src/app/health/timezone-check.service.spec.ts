import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { Clock, FixedClock } from '../common/clock';
import { VirtualEnvironmentClock } from '../common/virtual-environment-clock';
import { ZoneEntity } from '../zones/models';
import {
  HOST_CLOCK,
  readSystemOffsetFromDate,
  SYSTEM_OFFSET_READER,
  TimezoneCheckService,
} from './timezone-check.service';

const WINTER = new Date('2027-01-15T20:00:00Z');
const SUMMER = new Date('2027-07-15T20:00:00Z');
const LONDON_WINTER_OFFSET = '+00:00';

function makeCheck(
  systemOffset: string | null,
  zoneTimezones = ['Europe/London'],
) {
  const zones = {
    find: vi.fn(async () =>
      zoneTimezones.map((timezone) => ({ rulesConfig: { timezone } })),
    ),
  } as unknown as Repository<ZoneEntity>;
  return new TimezoneCheckService(
    zones,
    new FixedClock(WINTER),
    () => systemOffset,
  );
}

describe('TimezoneCheckService', () => {
  it('remembers a disagreement until the next check', async () => {
    const check = makeCheck('+01:00');
    await check.check();
    expect(check.findDisagreements()).toEqual([
      {
        timezone: 'Europe/London',
        serverOffset: '+00:00',
        systemOffset: '+01:00',
      },
    ]);
  });

  it('has nothing to report when they agree', async () => {
    const check = makeCheck('+00:00');
    await check.check();
    expect(check.findDisagreements()).toEqual([]);
  });

  it('keeps the last answer when the zones cannot be read', async () => {
    const check = makeCheck('+01:00');
    await check.check();
    const zonesUnreadable = check as unknown as {
      zones: { find: () => Promise<never> };
    };
    zonesUnreadable.zones.find = async () => {
      throw new Error('db gone');
    };
    await check.check();
    expect(check.findDisagreements()).toHaveLength(1);
  });
});

describe('TimezoneCheckService in a virtual environment', () => {
  // The OS reads the host's now; a world across a DST change from it must not look like a disagreement.
  it("asks Node about the host's instant, not the world's", async () => {
    const worldClock = await VirtualEnvironmentClock.start(
      async () => ({ worldTime: SUMMER, speed: 1 }),
      () => 0,
    );
    const testingModule = await Test.createTestingModule({
      providers: [
        TimezoneCheckService,
        { provide: Clock, useValue: worldClock },
        { provide: HOST_CLOCK, useValue: new FixedClock(WINTER) },
        {
          provide: SYSTEM_OFFSET_READER,
          useValue: () => LONDON_WINTER_OFFSET,
        },
        {
          provide: getRepositoryToken(ZoneEntity),
          useValue: {
            find: async () => [{ rulesConfig: { timezone: 'Europe/London' } }],
          },
        },
      ],
    }).compile();
    const check = testingModule.get(TimezoneCheckService);

    await check.check();

    expect(check.findDisagreements()).toEqual([]);
  });
});

describe('readSystemOffsetFromDate', () => {
  it('asks the OS for a zone with no DST', () => {
    expect(readSystemOffsetFromDate('Etc/GMT+5')).toBe('-05:00');
  });
});
