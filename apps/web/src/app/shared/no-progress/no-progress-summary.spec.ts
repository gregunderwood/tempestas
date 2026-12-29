import type { NoProgressControl, SystemStatus } from '@tempestas/domain';
import { summarizeNoProgress } from './no-progress-summary';

function noProgress(
  overrides: Partial<NoProgressControl> = {},
): NoProgressControl {
  return {
    zoneSlug: 'greenhouse',
    zoneName: 'Greenhouse',
    role: 'co2_generator' as never,
    turnedOnAt: '2026-01-10T10:00:00.000Z',
    metric: 'temperature',
    risenBy: -0.34,
    ...overrides,
  };
}

function statusWith(noProgressControls: NoProgressControl[]): SystemStatus {
  return { noProgressControls } as SystemStatus;
}

describe('summarizeNoProgress', () => {
  it('says nothing before the first status', () => {
    expect(summarizeNoProgress(null)).toEqual([]);
  });

  it('names the zone and the burner running without warming it', () => {
    const [line] = summarizeNoProgress(statusWith([noProgress()]));
    expect(line.headline).toBe(
      'Greenhouse: CO₂ generator running without warming the zone',
    );
  });

  it('says how far the temperature fell over the night window, to a tenth of a degree', () => {
    const [line] = summarizeNoProgress(statusWith([noProgress()]));
    expect(line.change).toBe(
      'temperature has fallen 0.3 °C in the last 10 min',
    );
  });

  it('says how little CO2 rose over the day window, in whole ppm', () => {
    const [line] = summarizeNoProgress(
      statusWith([noProgress({ metric: 'co2', risenBy: 4.4 })]),
    );
    expect(line.headline).toBe(
      'Greenhouse: CO₂ generator running without raising CO₂',
    );
    expect(line.change).toBe('CO₂ has risen only 4 ppm in the last 5 min');
  });

  it('blames the cold only by night, since cold does not lower CO2', () => {
    const [nightLine] = summarizeNoProgress(statusWith([noProgress()]));
    const [dayLine] = summarizeNoProgress(
      statusWith([noProgress({ metric: 'co2', risenBy: 4.4 })]),
    );
    expect(nightLine.possibleCauses).toContain('the cold');
    expect(dayLine.possibleCauses).toBe(
      'Its flame may be out, or a door left open',
    );
  });

  it('gives each zone its own line', () => {
    const lines = summarizeNoProgress(
      statusWith([
        noProgress(),
        noProgress({ zoneSlug: 'shed', zoneName: 'Shed' }),
      ]),
    );
    expect(lines.map((line) => line.key)).toEqual([
      'greenhouse:co2_generator',
      'shed:co2_generator',
    ]);
  });
});
