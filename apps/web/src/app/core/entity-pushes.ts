export interface SluggedEntity {
  id: string;
  slug: string;
}

export interface PushedEntity<Entity> {
  entity: Entity;
  receivedAt: number;
}

export type PushedEntities<Entity> = ReadonlyMap<string, PushedEntity<Entity>>;

export function recordEntityPush<Entity extends SluggedEntity>(
  pushes: PushedEntities<Entity>,
  entity: Entity,
  receivedAt: number,
): PushedEntities<Entity> {
  return new Map(pushes).set(entity.id, { entity, receivedAt });
}
