import type { Route } from '@angular/router';
import { ownerOnly, signedInOnly, signedOutOnly } from './core/sign-in-guards';
import { AccessPage } from './features/access/access.page';
import { RefusedPage } from './features/refused/refused.page';
import { SignInPage } from './features/sign-in/sign-in.page';
import { SitesPage } from './features/sites/sites.page';

export const appRoutes: Route[] = [
  { path: '', pathMatch: 'full', redirectTo: 'sites' },
  {
    path: 'sites',
    component: SitesPage,
    canActivate: [signedInOnly],
    title: 'Sites · tempestas hub',
  },
  {
    path: 'access',
    component: AccessPage,
    canActivate: [ownerOnly],
    title: 'Who may view each site · tempestas hub',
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
    title: "Can't sign in · tempestas hub",
  },
  { path: '**', redirectTo: 'sites' },
];
