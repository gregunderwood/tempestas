import { buildPerson } from '../../testing/hub.fixtures';
import type { VerifiedIdentity } from '../identity/identity-provider';
import { decideSignIn } from './sign-in-decision';

const VERIFIED_VISITOR: VerifiedIdentity = {
  subject: 'subject-1',
  email: 'visitor@example.com',
  isEmailVerified: true,
  displayName: 'Vera Visitor',
};

describe('decideSignIn', () => {
  it('admits an invited person with a verified email', () => {
    const person = buildPerson();
    expect(decideSignIn(VERIFIED_VISITOR, person)).toEqual({
      isAdmitted: true,
      person,
    });
  });

  it('refuses someone who was not invited', () => {
    expect(decideSignIn(VERIFIED_VISITOR, null)).toEqual({
      isAdmitted: false,
      refusal: 'not-invited',
    });
  });

  it('refuses an unverified email even when it matches an invitation', () => {
    expect(
      decideSignIn(
        { ...VERIFIED_VISITOR, isEmailVerified: false },
        buildPerson(),
      ),
    ).toEqual({ isAdmitted: false, refusal: 'email-unverified' });
  });
});
