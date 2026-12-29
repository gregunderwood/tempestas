import type { HubPerson } from '@tempestas/domain';
import type { PersonEntity } from './models';

export function toHubPerson(person: PersonEntity): HubPerson {
  return {
    id: person.id,
    email: person.email,
    displayName: person.displayName,
    isOwner: person.isOwner,
    invitedAt: person.invitedAt.toISOString(),
    firstSignedInAt: person.firstSignedInAt?.toISOString() ?? null,
  };
}
