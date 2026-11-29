import { of, throwError } from 'rxjs';
import { pushDevice } from '../../testing/fake-realtime';
import { device } from '../zones/zone-fixtures';
import { FreezeMarginTab } from './freeze-margin-tab';
import { freezeMarginReport, pumphouseFreezeMargin } from './report-fixtures';
import { renderReportTab } from '../../testing/render-report-tab';

describe('FreezeMarginTab', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows a card per heated zone with each night and its concern', () => {
    const { page } = renderReportTab(FreezeMarginTab, {
      fetchFreezeMargin: [of(freezeMarginReport([pumphouseFreezeMargin()]))],
    });
    const card = page.querySelector('temp-freeze-margin-card');
    expect(card?.textContent).toContain('Pumphouse');
    expect(card?.textContent).toContain('1 night needs a look.');
    expect(card?.textContent).toContain('1.2 °C at 05:00');
    expect(card?.textContent).toContain('Heater off');
    expect(card?.textContent).toContain(
      'Heater was off at the coldest moment, below its 3 °C on-setpoint.',
    );
  });

  it('keeps nights past the first week folded away', () => {
    const zone = pumphouseFreezeMargin();
    const tenNights = Array.from({ length: 10 }, (_, index) => ({
      ...zone.nights[0],
      from: `2026-09-${String(index + 1).padStart(2, '0')}T00:30:00.000Z`,
    }));
    const { page } = renderReportTab(FreezeMarginTab, {
      fetchFreezeMargin: [
        of(freezeMarginReport([{ ...zone, nights: tenNights }])),
      ],
    });
    const tables = page.querySelectorAll('temp-freeze-night-table');
    expect(tables).toHaveLength(2);
    expect(tables[0].querySelectorAll('tbody th[scope="row"]')).toHaveLength(7);
    expect(
      page.querySelectorAll('details temp-freeze-night-table tbody th'),
    ).toHaveLength(3);
  });

  it("fetches again once a heated zone's readings are a bucket past the report", () => {
    const rendered = renderReportTab(FreezeMarginTab, {
      fetchFreezeMargin: [
        of(freezeMarginReport([pumphouseFreezeMargin()])),
        of(freezeMarginReport([pumphouseFreezeMargin()])),
      ],
    });
    rendered.render();
    expect(rendered.requestCount('fetchFreezeMargin')).toBe(1);

    rendered.pushReading('elantris', '2026-09-09T19:30:00Z');
    rendered.pushReading('patji', '2026-09-09T19:05:00Z');
    expect(rendered.requestCount('fetchFreezeMargin')).toBe(1);

    rendered.pushReading('patji', '2026-09-09T19:11:00Z');
    expect(rendered.requestCount('fetchFreezeMargin')).toBe(2);

    rendered.pushReading('patji', '2026-09-09T19:15:00Z');
    expect(rendered.requestCount('fetchFreezeMargin')).toBe(2);
  });

  it('fetches again when a device switches', () => {
    const rendered = renderReportTab(FreezeMarginTab, {
      fetchFreezeMargin: [
        of(freezeMarginReport([pumphouseFreezeMargin()])),
        of(freezeMarginReport([pumphouseFreezeMargin()])),
      ],
    });
    rendered.render();
    pushDevice(rendered.realtime, device());
    rendered.render();
    expect(rendered.requestCount('fetchFreezeMargin')).toBe(2);
  });

  it('says so when no zone has heating', () => {
    const { page } = renderReportTab(FreezeMarginTab, {
      fetchFreezeMargin: [of(freezeMarginReport([]))],
    });
    expect(page.textContent).toContain(
      'No zone has a heater or heat tape yet.',
    );
  });

  it('says it could not load the freeze margin when the request fails', () => {
    const { page } = renderReportTab(FreezeMarginTab, {
      fetchFreezeMargin: [throwError(() => new Error('offline'))],
    });
    expect(page.textContent).toContain('Could not load the freeze margin.');
  });
});
