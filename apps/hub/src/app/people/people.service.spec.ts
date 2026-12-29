import { ConflictException } from '@nestjs/common';
import { ApiErrorCode } from '@tempestas/domain';
import {
  buildIdentity,
  buildPerson,
  createHubRepositories,
  type HubRepositories,
  SIGN_IN_INSTANT,
} from '../../testing/hub.fixtures';
import { PeopleService } from './people.service';

describe('PeopleService', () => {
  let tables: HubRepositories;
  let people: PeopleService;

  beforeEach(() => {
    tables = createHubRepositories();
    people = new PeopleService(tables.people.asRepository(), tables.clock);
  });

  it('makes the configured email the only owner', async () => {
    tables.people.rows.push(
      buildPerson({ id: 'old-owner', email: 'old@example.com', isOwner: true }),
    );
    await people.ensureOwner(' Owner@Example.com ');
    await people.ensureOwner('owner@example.com');
    const owners = tables.people.rows.filter((person) => person.isOwner);
    expect(owners.map((person) => person.email)).toEqual(['owner@example.com']);
    expect(tables.people.rows).toHaveLength(2);
  });

  it('finds the owner, and nobody before one is configured', async () => {
    expect(await people.findOwner()).toBeNull();
    await people.ensureOwner('owner@example.com');
    expect((await people.findOwner())?.email).toBe('owner@example.com');
  });

  it('invites by a normalized email and records who invited', async () => {
    const owner = buildPerson({
      id: 'owner',
      email: 'owner@example.com',
      isOwner: true,
    });
    const invited = await people.invite(' Visitor@Example.com', owner);
    expect(invited).toMatchObject({
      email: 'visitor@example.com',
      isOwner: false,
      firstSignedInAt: null,
      invitedAt: SIGN_IN_INSTANT.toISOString(),
    });
    expect(tables.people.rows[0].invitedByPersonId).toBe('owner');
    expect(await people.findByEmail('VISITOR@example.com')).not.toBeNull();
  });

  it('refuses to invite the same email twice', async () => {
    await people.invite('visitor@example.com', null);
    const secondInvitation = people.invite('Visitor@example.com', null);
    await expect(secondInvitation).rejects.toBeInstanceOf(ConflictException);
    await expect(secondInvitation).rejects.toMatchObject({
      response: { code: ApiErrorCode.PersonAlreadyInvited },
    });
  });

  it('records the first and latest sign-in, keeping a known name when the provider sends none', async () => {
    const person = buildPerson({ displayName: 'Vera' });
    tables.people.rows.push(person);
    await people.recordSignIn(person, buildIdentity({ displayName: null }));
    expect(person).toMatchObject({
      displayName: 'Vera',
      firstSignedInAt: SIGN_IN_INSTANT,
      lastSignedInAt: SIGN_IN_INSTANT,
    });
    tables.clock.advanceMilliseconds(60_000);
    await people.recordSignIn({ ...person }, buildIdentity());
    expect(person.firstSignedInAt).toEqual(SIGN_IN_INSTANT);
    expect(person.lastSignedInAt).toEqual(tables.clock.now());
    expect(person.displayName).toBe('Vera Visitor');
  });

  it('binds the first account to sign in, and then admits only that account', async () => {
    const person = buildPerson();
    tables.people.rows.push(person);
    expect(await people.bindSubject({ ...person }, 'first-account')).toBe(true);
    expect(person.subject).toBe('first-account');
    expect(await people.bindSubject({ ...person }, 'first-account')).toBe(true);
    expect(await people.bindSubject({ ...person }, 'second-account')).toBe(
      false,
    );
  });

  it('lets the subject stored by a sign-in that won the race decide', async () => {
    const person = buildPerson();
    tables.people.rows.push(person);
    const readBeforeTheRace = { ...person };
    await people.bindSubject({ ...person }, 'winning-account');
    expect(await people.bindSubject(readBeforeTheRace, 'losing-account')).toBe(
      false,
    );
    expect(await people.bindSubject(readBeforeTheRace, 'winning-account')).toBe(
      true,
    );
    expect(person.subject).toBe('winning-account');
  });

  it('lists people in the order they were invited', async () => {
    await people.invite('first@example.com', null);
    tables.clock.advanceMilliseconds(1_000);
    await people.invite('second@example.com', null);
    expect((await people.list()).map((person) => person.email)).toEqual([
      'first@example.com',
      'second@example.com',
    ]);
    expect(await people.findById(tables.people.rows[0].id)).toMatchObject({
      email: 'first@example.com',
    });
  });
});
