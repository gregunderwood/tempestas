import { of, throwError, type Observable } from 'rxjs';
import type { EquipmentRuntimeReport } from '@tempestas/domain';
import { pushDevice, pushNode } from '../../testing/fake-realtime';
import { device, node } from '../zones/zone-fixtures';
import { EquipmentRuntimeTab } from './equipment-runtime-tab';
import { PROPANE_UNIT_KEY } from './propane-units';
import {
  burnerRuntime,
  ratedBurnerRuntime,
  runtimeReport,
} from './report-fixtures';
import {
  renderReportTab,
  type RenderedReportTab,
} from '../../testing/render-report-tab';

function renderRuntime(
  ...answers: Observable<EquipmentRuntimeReport>[]
): RenderedReportTab {
  return renderReportTab(EquipmentRuntimeTab, {
    fetchEquipmentRuntime: answers,
  });
}

describe('EquipmentRuntimeTab', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => vi.useRealTimers());

  it('shows a card per device with its totals and shortest run', () => {
    const { page } = renderRuntime(of(runtimeReport([burnerRuntime()])));
    const card = page.querySelector('temp-equipment-runtime-card');
    expect(card?.textContent).toContain('CO2 burner');
    expect(card?.textContent).toContain('CO₂ generator · elantris');
    expect(card?.textContent).toContain('4.0 h');
    expect(card?.textContent).toContain('8');
    expect(card?.textContent).toContain('4.0 min');
    expect(card?.querySelectorAll('svg g')).toHaveLength(2);
  });

  it('counts and lists only the days since a device was added', () => {
    const addedYesterday = burnerRuntime();
    addedYesterday.days[0] = {
      ...addedYesterday.days[0],
      hoursOn: 0,
      hoursOff: 0,
      hoursUnknown: 0,
      starts: 0,
      shortestRunMinutes: null,
      isBeforeDeviceAdded: true,
    };
    const { page } = renderRuntime(of(runtimeReport([addedYesterday])));
    const card = page.querySelector('temp-equipment-runtime-card');
    expect(card?.querySelector('.runtime-legend')?.textContent).toContain(
      '1 day to today',
    );
    expect(card?.querySelectorAll('.runtime-days tbody tr')).toHaveLength(1);
  });

  it('says when a run was cut at the agent going offline', () => {
    const capped = burnerRuntime();
    capped.days[1] = { ...capped.days[1], hasRunCappedAtLastSeen: true };
    const { page } = renderRuntime(of(runtimeReport([capped])));
    expect(page.textContent).toContain(
      'The agent went offline mid-run on 1 day',
    );
  });

  it('says it could not load the report when the request fails', () => {
    const { page } = renderRuntime(throwError(() => new Error('offline')));
    expect(page.textContent).toContain('Could not load the equipment runtime.');
  });

  it('says so when there are no devices', () => {
    const { page } = renderRuntime(of(runtimeReport([])));
    expect(page.textContent).toContain('No devices yet.');
  });

  it('fetches again when a device switches', () => {
    const rendered = renderRuntime(
      of(runtimeReport([burnerRuntime()])),
      of(runtimeReport([burnerRuntime()])),
    );
    rendered.render();
    expect(rendered.requestCount('fetchEquipmentRuntime')).toBe(1);
    pushDevice(rendered.realtime, device());
    rendered.render();
    expect(rendered.requestCount('fetchEquipmentRuntime')).toBe(2);
  });

  it('fetches again when a node goes offline or comes back', () => {
    const rendered = renderRuntime(
      of(runtimeReport([burnerRuntime()])),
      of(runtimeReport([burnerRuntime()])),
    );
    rendered.render();
    expect(rendered.requestCount('fetchEquipmentRuntime')).toBe(1);
    pushNode(rendered.realtime, { ...node('elantris', null), online: false });
    rendered.render();
    expect(rendered.requestCount('fetchEquipmentRuntime')).toBe(2);
  });

  it('still fetches again on a node push after a device push', () => {
    const rendered = renderRuntime(
      of(runtimeReport([burnerRuntime()])),
      of(runtimeReport([burnerRuntime()])),
      of(runtimeReport([burnerRuntime()])),
    );
    rendered.render();
    pushDevice(rendered.realtime, device());
    rendered.render();
    pushNode(rendered.realtime, { ...node('elantris', null), online: false });
    rendered.render();
    expect(rendered.requestCount('fetchEquipmentRuntime')).toBe(3);
  });

  it('asks for nothing but the equipment runtime', () => {
    const rendered = renderRuntime();
    expect(rendered.requestCount('fetchEquipmentRuntime')).toBe(1);
    expect(rendered.requestCount('fetchFreezeMargin')).toBe(0);
    expect(rendered.requestCount('fetchTimeInRange')).toBe(0);
    expect(rendered.requestCount('fetchNodeHealth')).toBe(0);
    expect(rendered.requestCount('fetchCo2Enrichment')).toBe(0);
  });

  describe('propane used', () => {
    function propaneUnitToggles(page: HTMLElement): HTMLButtonElement[] {
      return Array.from(
        page.querySelectorAll<HTMLButtonElement>('.temp-propane-unit button'),
      );
    }

    function propaneTotal(page: HTMLElement): string | undefined {
      return page.querySelector('.runtime-propane')?.textContent?.trim();
    }

    it('shows nothing extra for a device without a burner rating', () => {
      const { page } = renderRuntime(of(runtimeReport([burnerRuntime()])));
      expect(propaneUnitToggles(page)).toHaveLength(0);
      expect(page.textContent).not.toContain('Propane');
    });

    it('shows a rated burner in litres by default, per day and in total', () => {
      const { page } = renderRuntime(of(runtimeReport([ratedBurnerRuntime()])));
      expect(propaneTotal(page)).toBe('6.7 L');
      const dayCells = Array.from(
        page.querySelectorAll('.runtime-days tbody tr td:last-child'),
      ).map((cell) => cell.textContent?.trim());
      expect(dayCells).toEqual(['1.7 L', '5.0 L']);
    });

    it('says the estimate covers known hours only, at the rating', () => {
      const { page } = renderRuntime(of(runtimeReport([ratedBurnerRuntime()])));
      expect(page.textContent).toContain(
        "Propane is estimated at the burner's 40,000 BTU/hr rating, from known hours on only; unknown hours are not estimated.",
      );
    });

    it('switches every card to pounds and remembers the choice', () => {
      const rendered = renderRuntime(of(runtimeReport([ratedBurnerRuntime()])));
      const pounds = propaneUnitToggles(rendered.page).find((toggle) =>
        toggle.textContent?.includes('Pounds'),
      );
      pounds?.click();
      rendered.render();
      expect(propaneTotal(rendered.page)).toBe('7.5 lb');
      expect(localStorage.getItem(PROPANE_UNIT_KEY)).toBe('pounds');
    });

    it('converts only the rated card when a rated and an unrated device share the page', () => {
      const unratedHeatTape = burnerRuntime({
        deviceId: 'heat-tape',
        deviceName: 'Heat tape',
      });
      const rendered = renderRuntime(
        of(runtimeReport([ratedBurnerRuntime(), unratedHeatTape])),
      );
      const [ratedCard, unratedCard] = Array.from(
        rendered.page.querySelectorAll<HTMLElement>(
          'temp-equipment-runtime-card',
        ),
      );
      const unratedCardText = unratedCard.textContent;
      expect(propaneUnitToggles(rendered.page)).toHaveLength(2);
      expect(unratedCardText).not.toContain('Propane');
      expect(unratedCard.querySelector('.runtime-propane')).toBeNull();
      expect(unratedCard.querySelector('.runtime-propane-note')).toBeNull();

      const pounds = propaneUnitToggles(rendered.page).find((toggle) =>
        toggle.textContent?.includes('Pounds'),
      );
      pounds?.click();
      rendered.render();
      expect(
        ratedCard.querySelector('.runtime-propane')?.textContent?.trim(),
      ).toBe('7.5 lb');
      expect(unratedCard.textContent).toBe(unratedCardText);
    });

    it('opens on the unit chosen last time', () => {
      localStorage.setItem(PROPANE_UNIT_KEY, 'pounds');
      const { page } = renderRuntime(of(runtimeReport([ratedBurnerRuntime()])));
      expect(propaneTotal(page)).toBe('7.5 lb');
    });
  });
});
