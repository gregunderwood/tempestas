import type { Route } from '@angular/router';
import { openBrowserStorage } from '../../shared/arrange/card-order';
import { readLastReportPath } from './last-report';
import { REPORT_TABS, type ReportTab } from './report-tabs';
import { ReportsPage } from './reports-page';

const REPORTS_HEADING = {
  heading: 'Reports',
  subtitle: 'How the nights went, and how hard the equipment worked',
};

export const REPORTS_ROUTES: Route[] = [
  {
    path: '',
    component: ReportsPage,
    children: [
      {
        path: '',
        pathMatch: 'full',
        redirectTo: () => readLastReportPath(openBrowserStorage()),
      },
      ...REPORT_TABS.map(routeToReportTab),
    ],
  },
];

function routeToReportTab(tab: ReportTab): Route {
  return {
    path: tab.path,
    title: `${tab.label} - Reports - tempestas`,
    data: REPORTS_HEADING,
    loadComponent: tab.loadComponent,
  };
}
