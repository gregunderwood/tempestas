import type { Type } from '@angular/core';
import { NEVER, of, throwError, type Observable } from 'rxjs';
import {
  renderReportTab,
  type RenderedReportTab,
  type ReportFetchName,
} from '../../testing/render-report-tab';
import { Co2EnrichmentTab } from './co2-enrichment-tab';
import { EquipmentRuntimeTab } from './equipment-runtime-tab';
import { FreezeMarginTab } from './freeze-margin-tab';
import { NodeHealthTab } from './node-health-tab';
import {
  burnerRuntime,
  co2EnrichmentReport,
  freezeMarginReport,
  greenhouseCo2Enrichment,
  greenhouseTimeInRange,
  nodeHealthReport,
  pumphouseFreezeMargin,
  runtimeReport,
  timeInRangeReport,
} from './report-fixtures';
import { TimeInRangeTab } from './time-in-range-tab';

interface ReportUnderTest {
  component: Type<unknown>;
  fetchName: ReportFetchName;
  subject: string;
  buildReport: () => unknown;
}

const REPORTS: readonly ReportUnderTest[] = [
  {
    component: EquipmentRuntimeTab,
    fetchName: 'fetchEquipmentRuntime',
    subject: 'equipment runtime',
    buildReport: () => runtimeReport([burnerRuntime()]),
  },
  {
    component: FreezeMarginTab,
    fetchName: 'fetchFreezeMargin',
    subject: 'freeze margin',
    buildReport: () => freezeMarginReport([pumphouseFreezeMargin()]),
  },
  {
    component: TimeInRangeTab,
    fetchName: 'fetchTimeInRange',
    subject: 'time in range',
    buildReport: () => timeInRangeReport([greenhouseTimeInRange()]),
  },
  {
    component: NodeHealthTab,
    fetchName: 'fetchNodeHealth',
    subject: 'agent health',
    buildReport: () => nodeHealthReport(),
  },
  {
    component: Co2EnrichmentTab,
    fetchName: 'fetchCo2Enrichment',
    subject: 'CO₂ enrichment',
    buildReport: () => co2EnrichmentReport([greenhouseCo2Enrichment()]),
  },
];

function renderWithAnswers(
  report: ReportUnderTest,
  ...answers: Observable<unknown>[]
): RenderedReportTab {
  return renderReportTab(report.component, {
    [report.fetchName]: answers,
  });
}

function refreshAfterReconnect(rendered: RenderedReportTab): void {
  rendered.realtime.reconnectCount.set(1);
  rendered.render();
}

function findSpinner(page: HTMLElement): Element | null {
  return page.querySelector('[data-testid="report-spinner"]');
}

function countPlaceholders(page: HTMLElement): number {
  return page.querySelectorAll('[data-testid="report-placeholder"]').length;
}

function countCards(page: HTMLElement): number {
  return page.querySelectorAll('[data-testid="report-card"]').length;
}

function readLiveRegion(page: HTMLElement): string {
  return page.querySelector('[aria-live="polite"]')?.textContent?.trim() ?? '';
}

describe.each(REPORTS)('$subject while it loads', (report) => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows a spinner and placeholder cards on its first load, and says so politely', () => {
    const { page } = renderWithAnswers(report, NEVER);
    expect(findSpinner(page)).not.toBeNull();
    expect(countPlaceholders(page)).toBeGreaterThan(0);
    expect(countCards(page)).toBe(0);
    expect(readLiveRegion(page)).toBe(`Loading ${report.subject}…`);
    expect(page.querySelector('section')?.getAttribute('aria-busy')).toBe(
      'true',
    );
  });

  it('puts its cards in place of the placeholders once it arrives', () => {
    const { page } = renderWithAnswers(report, of(report.buildReport()));
    expect(findSpinner(page)).toBeNull();
    expect(countPlaceholders(page)).toBe(0);
    expect(countCards(page)).toBeGreaterThan(0);
  });

  it('keeps its cards, with no spinner or placeholders, while it refreshes', () => {
    const rendered = renderWithAnswers(report, of(report.buildReport()), NEVER);
    const cardsBefore = countCards(rendered.page);
    refreshAfterReconnect(rendered);
    expect(rendered.requestCount(report.fetchName)).toBe(2);
    expect(countCards(rendered.page)).toBe(cardsBefore);
    expect(findSpinner(rendered.page)).toBeNull();
    expect(countPlaceholders(rendered.page)).toBe(0);
  });

  it('keeps its cards and says they may be out of date when a refresh fails', () => {
    const rendered = renderWithAnswers(
      report,
      of(report.buildReport()),
      throwError(() => new Error('offline')),
    );
    const cardsBefore = countCards(rendered.page);
    refreshAfterReconnect(rendered);
    expect(readLiveRegion(rendered.page)).toBe(
      `Could not refresh the ${report.subject}; the figures below may be out of date.`,
    );
    expect(countCards(rendered.page)).toBe(cardsBefore);
    expect(countPlaceholders(rendered.page)).toBe(0);
  });

  it('says it could not load, with no placeholders, when the first load fails', () => {
    const { page } = renderWithAnswers(
      report,
      throwError(() => new Error('offline')),
    );
    expect(readLiveRegion(page)).toBe(`Could not load the ${report.subject}.`);
    expect(findSpinner(page)).toBeNull();
    expect(countPlaceholders(page)).toBe(0);
  });
});
