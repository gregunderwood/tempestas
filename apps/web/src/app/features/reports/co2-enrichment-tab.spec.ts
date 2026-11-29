import { of, throwError } from 'rxjs';
import { Co2EnrichmentTab } from './co2-enrichment-tab';
import {
  co2EnrichmentReport,
  greenhouseCo2Enrichment,
} from './report-fixtures';
import { renderReportTab } from '../../testing/render-report-tab';

describe('Co2EnrichmentTab', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows a card per enriched zone with its target and each day', () => {
    const { page } = renderReportTab(Co2EnrichmentTab, {
      fetchCo2Enrichment: [
        of(co2EnrichmentReport([greenhouseCo2Enrichment()])),
      ],
    });
    const card = page.querySelector('temp-co2-enrichment-card');
    expect(card?.textContent).toContain('Greenhouse');
    expect(card?.textContent).toContain(
      "Target: the CO₂ generator's 1400 ppm on-setpoint",
    );
    const cells = Array.from(card?.querySelectorAll('tbody td') ?? []).map(
      (cell) => cell.textContent?.trim(),
    );
    expect(cells).toEqual(['1320 ppm', '5.0 h', '3.5 h', '0%']);
  });

  it('leaves out the exhaust column for a zone with no exhaust fan', () => {
    const { page } = renderReportTab(Co2EnrichmentTab, {
      fetchCo2Enrichment: [
        of(co2EnrichmentReport([greenhouseCo2Enrichment()])),
      ],
    });
    const headers = Array.from(
      page.querySelectorAll('temp-co2-enrichment-card thead th'),
    ).map((header) => header.textContent?.trim());
    expect(headers).toEqual([
      'Day',
      'Average CO₂',
      'Below target',
      'Generator on',
      'No readings',
    ]);
    expect(page.textContent).not.toContain('Exhaust while on');
  });

  it("fetches again once a zone's readings are three buckets past the report", () => {
    const rendered = renderReportTab(Co2EnrichmentTab, {
      fetchCo2Enrichment: [
        of(co2EnrichmentReport([greenhouseCo2Enrichment()])),
        of(co2EnrichmentReport([greenhouseCo2Enrichment()])),
      ],
    });
    rendered.render();
    rendered.pushReading('elantris', '2026-09-09T19:14:00Z');
    expect(rendered.requestCount('fetchCo2Enrichment')).toBe(1);
    rendered.pushReading('elantris', '2026-09-09T19:15:00Z');
    expect(rendered.requestCount('fetchCo2Enrichment')).toBe(2);
  });

  it('says so when no zone is enriched', () => {
    const { page } = renderReportTab(Co2EnrichmentTab, {
      fetchCo2Enrichment: [of(co2EnrichmentReport([]))],
    });
    expect(page.textContent).toContain(
      'No zone has a CO₂ probe and a CO₂ generator yet.',
    );
  });

  it('says it could not load the CO2 enrichment when the request fails', () => {
    const { page } = renderReportTab(Co2EnrichmentTab, {
      fetchCo2Enrichment: [throwError(() => new Error('offline'))],
    });
    expect(page.textContent).toContain('Could not load the CO₂ enrichment.');
  });
});
