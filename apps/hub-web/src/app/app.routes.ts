import type { Route } from '@angular/router';
import { signedInOnly, signedOutOnly } from './core/sign-in-guards';
import { HomePage } from './features/home/home.page';
import { RefusedPage } from './features/refused/refused.page';
import { SignInPage } from './features/sign-in/sign-in.page';

export const appRoutes: Route[] = [
  {
    path: '',
    component: HomePage,
    canActivate: [signedInOnly],
    title: 'tempestas hub',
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
  { path: '**', redirectTo: '' },
];
