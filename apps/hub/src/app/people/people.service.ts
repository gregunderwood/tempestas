import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ApiErrorCode, type HubPerson } from '@tempestas/domain';
import { Not, Repository } from 'typeorm';
import { Clock } from '../common/clock';
import { normalizeEmail } from '../config/hub-config';
import { toHubPerson } from './hub-person';
import { PersonEntity } from './models';

@Injectable()
export class PeopleService {
  constructor(
    @InjectRepository(PersonEntity)
    private readonly people: Repository<PersonEntity>,
    private readonly clock: Clock,
  ) {}

  /** The configured email is the only owner; changing it hands ownership over at the next boot. */
  async ensureOwner(ownerEmail: string): Promise<void> {
    const email = normalizeEmail(ownerEmail);
    await this.people.upsert({ email, isOwner: true }, ['email']);
    await this.people.update({ email: Not(email) }, { isOwner: false });
  }

  findByEmail(email: string): Promise<PersonEntity | null> {
    return this.people.findOneBy({ email: normalizeEmail(email) });
  }

  findById(personId: string): Promise<PersonEntity | null> {
    return this.people.findOneBy({ id: personId });
  }

  async invite(
    email: string,
    invitedBy: PersonEntity | null,
  ): Promise<HubPerson> {
    const normalizedEmail = normalizeEmail(email);
    if (await this.findByEmail(normalizedEmail)) {
      throw new ConflictException({
        code: ApiErrorCode.PersonAlreadyInvited,
        message: `${normalizedEmail} is already invited`,
      });
    }
    const person = await this.people.save(
      this.people.create({
        email: normalizedEmail,
        invitedByPersonId: invitedBy?.id ?? null,
      }),
    );
    return toHubPerson(person);
  }

  async list(): Promise<HubPerson[]> {
    const people = await this.people.find({ order: { invitedAt: 'ASC' } });
    return people.map(toHubPerson);
  }

  async recordSignIn(
    person: PersonEntity,
    displayName: string | null,
  ): Promise<void> {
    const now = this.clock.now();
    await this.people.update(
      { id: person.id },
      {
        displayName: displayName ?? person.displayName,
        firstSignedInAt: person.firstSignedInAt ?? now,
        lastSignedInAt: now,
      },
    );
  }
}
