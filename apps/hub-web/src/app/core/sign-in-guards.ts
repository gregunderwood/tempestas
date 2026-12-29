import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { HUB_PAGE_PATHS } from '@tempestas/domain';
import { HubAuthService } from './hub-auth.service';

// Both injected before awaiting, as inject() only works in the guard's synchronous start.
export const signedInOnly: CanActivateFn = async () => {
  const auth = inject(HubAuthService);
  const router = inject(Router);
  const person = await auth.loadPerson();
  return person ? true : router.parseUrl(HUB_PAGE_PATHS.signIn);
};

export const signedOutOnly: CanActivateFn = async () => {
  const auth = inject(HubAuthService);
  const router = inject(Router);
  const person = await auth.loadPerson();
  return person ? router.parseUrl(HUB_PAGE_PATHS.sites) : true;
};

/** Only a convenience: the hub itself refuses every owner request from anyone else. */
export const ownerOnly: CanActivateFn = async () => {
  const auth = inject(HubAuthService);
  const router = inject(Router);
  const person = await auth.loadPerson();
  if (!person) {
    return router.parseUrl(HUB_PAGE_PATHS.signIn);
  }
  return person.isOwner ? true : router.parseUrl(HUB_PAGE_PATHS.sites);
};
