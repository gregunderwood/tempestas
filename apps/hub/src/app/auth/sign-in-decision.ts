import type { SignInRefusal } from '@tempestas/domain';
import type { VerifiedIdentity } from '../identity/identity-provider';
import type { PersonEntity } from '../people/models';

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
  if (isAnotherAccount(identity, invitedPerson)) {
    return { isAdmitted: false, refusal: 'account-mismatch' };
  }
  return { isAdmitted: true, person: invitedPerson };
}

// An address can change hands, so after the first sign-in only that account's subject gets in.
function isAnotherAccount(
  identity: VerifiedIdentity,
  invitedPerson: PersonEntity,
): boolean {
  return (
    invitedPerson.subject !== null && invitedPerson.subject !== identity.subject
  );
}
