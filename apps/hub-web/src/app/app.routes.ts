import type { Route } from '@angular/router';
import { ownerOnly, signedInOnly, signedOutOnly } from './core/sign-in-guards';
import { AccessPage } from './features/access/access.page';
import { OpenSitePage } from './features/open-site/open-site.page';
import { RefusedPage } from './features/refused/refused.page';
import { SignInPage } from './features/sign-in/sign-in.page';
import { SitesPage } from './features/sites/sites.page';
import { SystemPage } from './features/system/system.page';

export const appRoutes: Route[] = [
  { path: '', pathMatch: 'full', redirectTo: 'sites' },
  {
    path: 'sites',
    component: SitesPage,
    canActivate: [signedInOnly],
    title: 'Sites · tempestas hub',
  },
  {
    path: 'sites/:slug/open',
    component: OpenSitePage,
    canActivate: [signedInOnly],
    title: 'Opening a site · tempestas hub',
  },
  {
    path: 'access',
    component: AccessPage,
    canActivate: [ownerOnly],
    title: 'Who may view each site · tempestas hub',
  },
  {
    path: 'system',
    component: SystemPage,
    canActivate: [ownerOnly],
    title: 'System · tempestas hub',
  },
  {
    path: 'sign-in',
    component: SignInPage,
    canActivate: [signedOutOnly],
    title: 'Sign in · tempestas hub',
  },
  {
    path: 'refused',
    component: RefusedPage,
    title: "Can't go on · tempestas hub",
  },
  { path: '**', redirectTo: 'sites' },
];
