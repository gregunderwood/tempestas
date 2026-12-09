import { buildIdentity, buildPerson } from '../../testing/hub.fixtures';
import { decideSignIn } from './sign-in-decision';

const VERIFIED_VISITOR = buildIdentity();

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

  it('admits the account that first signed in', () => {
    const person = buildPerson({ subject: VERIFIED_VISITOR.subject });
    expect(decideSignIn(VERIFIED_VISITOR, person)).toEqual({
      isAdmitted: true,
      person,
    });
  });

  it('refuses another account that now holds an invited address', () => {
    expect(
      decideSignIn(
        { ...VERIFIED_VISITOR, subject: 'a-new-account' },
        buildPerson({ subject: VERIFIED_VISITOR.subject }),
      ),
    ).toEqual({ isAdmitted: false, refusal: 'account-mismatch' });
  });
});
