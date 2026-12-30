import { Route } from '@angular/router';

export const appRoutes: Route[] = [
  { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
  {
    path: 'dashboard',
    title: 'Dashboard - tempestas',
    data: {
      heading: 'Dashboard',
      subtitle: 'Every zone, agent and relay, live',
    },
    loadComponent: () =>
      import('./features/dashboard/dashboard').then(
        (module) => module.Dashboard,
      ),
  },
  {
    path: 'reports',
    loadChildren: () =>
      import('./features/reports/reports.routes').then(
        (module) => module.REPORTS_ROUTES,
      ),
  },
  { path: 'readings', redirectTo: 'reports' },
  {
    path: 'zones',
    title: 'Zones - tempestas',
    data: {
      heading: 'Zones',
      subtitle: 'What each zone sees, and what its rules decided',
    },
    loadComponent: () =>
      import('./features/zones/zones-page').then((module) => module.ZonesPage),
  },
  {
    path: 'devices',
    title: 'Devices - tempestas',
    data: {
      heading: 'Devices',
      subtitle: 'Every relay, its state and its automation',
    },
    loadComponent: () =>
      import('./features/devices/devices-page').then(
        (module) => module.DevicesPage,
      ),
  },
  {
    path: 'sensors',
    title: 'Sensors - tempestas',
    data: {
      heading: 'Sensors',
      subtitle: 'Every sensor, its calibration, and calibrating in one medium',
    },
    loadComponent: () =>
      import('./features/sensors/sensors-page').then(
        (module) => module.SensorsPage,
      ),
  },
  {
    path: 'nodes/:slug',
    title: 'Hardware - tempestas',
    data: {
      heading: 'Hardware',
      subtitle: 'Live readings and day and night statistics',
    },
    loadComponent: () =>
      import('./features/nodes/node-detail').then(
        (module) => module.NodeDetail,
      ),
  },
  {
    path: 'nodes',
    title: 'Hardware - tempestas',
    data: {
      heading: 'Hardware',
      subtitle: 'Every controller and agent that has announced itself',
    },
    loadComponent: () =>
      import('./features/nodes/nodes-page').then((module) => module.NodesPage),
  },
  {
    path: 'system',
    title: 'System - tempestas',
    data: {
      heading: 'System',
      subtitle: 'What this controller runs, and upgrading it to a release',
    },
    loadComponent: () =>
      import('./features/system/system-page').then(
        (module) => module.SystemPage,
      ),
  },
  { path: '**', redirectTo: 'dashboard' },
];
