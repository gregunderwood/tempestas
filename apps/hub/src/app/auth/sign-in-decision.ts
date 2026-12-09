import type { VerifiedIdentity } from '../identity/identity-provider';
import type { PersonEntity } from '../people/models';

export type SignInRefusal = 'email-unverified' | 'not-invited';

export type SignInDecision =
  | { isAdmitted: true; person: PersonEntity }
  | { isAdmitted: false; refusal: SignInRefusal };

export function decideSignIn(
  identity: VerifiedIdentity,
  invitedPerson: PersonEntity | null,
): SignInDecision {
  // An unverified address could belong to anyone, so it never matches an invitation.
  if (!identity.isEmailVerified) {
    return { isAdmitted: false, refusal: 'email-unverified' };
  }
  if (!invitedPerson) {
    return { isAdmitted: false, refusal: 'not-invited' };
  }
  return { isAdmitted: true, person: invitedPerson };
}
