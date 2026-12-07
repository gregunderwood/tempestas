import type { StuckOnControl, SystemStatus } from '@tempestas/domain';
import { summarizeStuckOn } from './stuck-on-summary';

function stuckOn(overrides: Partial<StuckOnControl> = {}): StuckOnControl {
  return {
    zoneSlug: 'greenhouse',
    zoneName: 'Greenhouse',
    role: 'co2_generator' as never,
    turnedOffAt: '2026-01-10T12:00:00.000Z',
    metric: 'co2',
    risenBy: 45.4,
    ...overrides,
  };
}

function statusWith(stuckOnControls: StuckOnControl[]): SystemStatus {
  return { stuckOnControls } as SystemStatus;
}

describe('summarizeStuckOn', () => {
  it('says nothing before the first status', () => {
    expect(summarizeStuckOn(null)).toEqual([]);
  });

  it('says how far CO2 has risen by day, in whole ppm', () => {
    const [line] = summarizeStuckOn(statusWith([stuckOn()]));
    expect(line.rise).toBe('CO₂ has risen 45 ppm');
  });

  it('says how far the temperature has risen by night, to a tenth of a degree', () => {
    const [line] = summarizeStuckOn(
      statusWith([stuckOn({ metric: 'temperature', risenBy: 0.42 })]),
    );
    expect(line.rise).toBe('temperature has risen 0.4 °C');
  });

  it('gives each zone its own line', () => {
    const lines = summarizeStuckOn(
      statusWith([stuckOn(), stuckOn({ zoneSlug: 'shed', zoneName: 'Shed' })]),
    );
    expect(lines.map((line) => line.key)).toEqual([
      'greenhouse:co2_generator',
      'shed:co2_generator',
    ]);
  });
});
