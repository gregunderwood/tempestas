import { FIRST_REPORT_PATH, REPORT_TABS } from './report-tabs';

export type LastReportStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const LAST_REPORT_KEY = 'tempestas.last-report.reports';

export function readLastReportPath(storage: LastReportStorage | null): string {
  try {
    const stored = storage?.getItem(LAST_REPORT_KEY) ?? null;
    return isReportPath(stored) ? stored : FIRST_REPORT_PATH;
  } catch {
    return FIRST_REPORT_PATH;
  }
}

// A full or blocked storage costs only the remembered tab, never the page.
export function writeLastReportPath(
  storage: LastReportStorage | null,
  path: string,
): void {
  try {
    storage?.setItem(LAST_REPORT_KEY, path);
  } catch {
    return;
  }
}

function isReportPath(candidate: string | null): candidate is string {
  return REPORT_TABS.some((tab) => tab.path === candidate);
}
