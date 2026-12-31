import { of, throwError } from 'rxjs';
import { greenhouseTimeInRange, timeInRangeReport } from './report-fixtures';
import { renderReportTab } from '../../testing/render-report-tab';
import { TimeInRangeTab } from './time-in-range-tab';

describe('TimeInRangeTab', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows a card per zone with its band and each period', () => {
    const { page } = renderReportTab(TimeInRangeTab, {
      fetchTimeInRange: [of(timeInRangeReport([greenhouseTimeInRange()]))],
    });
    const card = page.querySelector('temp-time-in-range-card');
    expect(card?.textContent).toContain('Greenhouse');
    expect(card?.textContent).toContain(
      'No lower bound: no always-on heater or heat tape thermostat here.',
    );
    expect(card?.textContent).toContain(
      "Above: over the exhaust fan's 30 °C on-setpoint, read from the average of every probe.",
    );
    expect(card?.textContent).toContain('Days: 75% in range, 25% above');
    expect(card?.textContent).toContain('High 33.4 °C at 15:00');
    expect(card?.textContent).toContain('High 1450 ppm CO₂ at 09:00');
  });

  it('leaves out the column for a side with no bound', () => {
    const { page } = renderReportTab(TimeInRangeTab, {
      fetchTimeInRange: [of(timeInRangeReport([greenhouseTimeInRange()]))],
    });
    const headers = Array.from(
      page.querySelectorAll('temp-time-in-range-card thead th'),
    ).map((header) => header.textContent?.trim());
    expect(headers).toEqual([
      'Period',
      'Extreme',
      'In range',
      'Above',
      'No readings',
    ]);
  });

  it("fetches again once a zone's readings are three buckets past the report", () => {
    const rendered = renderReportTab(TimeInRangeTab, {
      fetchTimeInRange: [
        of(timeInRangeReport([greenhouseTimeInRange()])),
        of(timeInRangeReport([greenhouseTimeInRange()])),
      ],
    });
    rendered.render();
    rendered.pushReading('elantris', '2026-09-09T19:14:00Z');
    expect(rendered.requestCount('fetchTimeInRange')).toBe(1);
    rendered.pushReading('elantris', '2026-09-09T19:15:00Z');
    expect(rendered.requestCount('fetchTimeInRange')).toBe(2);
  });

  it('says so when no zone has a node', () => {
    const { page } = renderReportTab(TimeInRangeTab, {
      fetchTimeInRange: [of(timeInRangeReport([]))],
    });
    expect(page.textContent).toContain('No zone has an agent yet.');
  });

  it('says it could not load the time in range when the request fails', () => {
    const { page } = renderReportTab(TimeInRangeTab, {
      fetchTimeInRange: [throwError(() => new Error('offline'))],
    });
    expect(page.textContent).toContain('Could not load the time in range.');
  });
});
