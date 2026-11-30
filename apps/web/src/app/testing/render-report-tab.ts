import { provideZonelessChangeDetection, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NEVER } from 'rxjs';
import { ApiService } from '../core/api.service';
import { RealtimeService } from '../core/realtime.service';
import { createFakeRealtime, type FakeRealtime } from './fake-realtime';
import { latestReading } from '../features/reports/report-fixtures';

export type ReportFetchName =
  | 'fetchEquipmentRuntime'
  | 'fetchFreezeMargin'
  | 'fetchTimeInRange'
  | 'fetchNodeHealth'
  | 'fetchCo2Enrichment';

export type ReportAnswers = {
  [Name in ReportFetchName]?: ReturnType<ApiService[Name]>[];
};

export interface FakeReportsApi {
  api: Pick<ApiService, ReportFetchName>;
  requestCount(name: ReportFetchName): number;
}

export interface RenderedReportTab {
  page: HTMLElement;
  realtime: FakeRealtime;
  requestCount(name: ReportFetchName): number;
  render(): void;
  pushReading(nodeId: string, createdAt: string): void;
}

// An unanswered request stays pending, as a slow Pi would leave it.
export function fakeReportsApi(answers: ReportAnswers = {}): FakeReportsApi {
  const requestCounts = new Map<ReportFetchName, number>();
  const answerNext = <Name extends ReportFetchName>(
    name: Name,
  ): ReturnType<ApiService[Name]> => {
    requestCounts.set(name, (requestCounts.get(name) ?? 0) + 1);
    return answers[name]?.shift() ?? (NEVER as ReturnType<ApiService[Name]>);
  };
  return {
    api: {
      fetchEquipmentRuntime: () => answerNext('fetchEquipmentRuntime'),
      fetchFreezeMargin: () => answerNext('fetchFreezeMargin'),
      fetchTimeInRange: () => answerNext('fetchTimeInRange'),
      fetchNodeHealth: () => answerNext('fetchNodeHealth'),
      fetchCo2Enrichment: () => answerNext('fetchCo2Enrichment'),
    },
    requestCount: (name) => requestCounts.get(name) ?? 0,
  };
}

export function renderReportTab(
  component: Type<unknown>,
  answers: ReportAnswers = {},
): RenderedReportTab {
  const reportsApi = fakeReportsApi(answers);
  const realtime = createFakeRealtime();
  TestBed.configureTestingModule({
    imports: [component],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: reportsApi.api },
      { provide: RealtimeService, useValue: realtime },
    ],
  });
  const fixture = TestBed.createComponent(component);
  fixture.detectChanges();
  const render = (): void => {
    TestBed.tick();
    fixture.detectChanges();
  };
  return {
    page: fixture.nativeElement as HTMLElement,
    realtime,
    requestCount: reportsApi.requestCount,
    render,
    pushReading: (nodeId, createdAt) => {
      realtime.readings.update((readings) => ({
        ...readings,
        [nodeId]: { ...latestReading(nodeId), createdAt },
      }));
      render();
    },
  };
}
