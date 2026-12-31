import type { Type } from '@angular/core';

export interface ReportTab {
  path: string;
  label: string;
  loadComponent: () => Promise<Type<unknown>>;
}

export const REPORT_TABS: readonly ReportTab[] = [
  {
    path: 'runtime',
    label: 'Runtime',
    loadComponent: () =>
      import('./equipment-runtime-tab').then(
        (module) => module.EquipmentRuntimeTab,
      ),
  },
  {
    path: 'freeze-margin',
    label: 'Freeze margin',
    loadComponent: () =>
      import('./freeze-margin-tab').then((module) => module.FreezeMarginTab),
  },
  {
    path: 'time-in-range',
    label: 'Time in range',
    loadComponent: () =>
      import('./time-in-range-tab').then((module) => module.TimeInRangeTab),
  },
  {
    path: 'node-health',
    label: 'Agent health',
    loadComponent: () =>
      import('./node-health-tab').then((module) => module.NodeHealthTab),
  },
  {
    path: 'co2-enrichment',
    label: 'CO₂ enrichment',
    loadComponent: () =>
      import('./co2-enrichment-tab').then((module) => module.Co2EnrichmentTab),
  },
];

export const FIRST_REPORT_PATH = REPORT_TABS[0].path;
