import type { PushedEntities, SluggedEntity } from './entity-pushes';
import { isNewerThanFetch, type FetchedPayload } from './live-source';

// A push from before the request that the response lacks is dropped: that entity has since been deleted.
export function applyNewerPushes<Entity extends SluggedEntity>(
  fetched: FetchedPayload<Entity[]> | null,
  pushes: PushedEntities<Entity>,
): Entity[] {
  if (!fetched) return [];
  const fetchedIds = new Set(fetched.payload.map((entity) => entity.id));
  const pushedSinceFetch = [...pushes.values()]
    .filter((pushed) => isNewerThanFetch(pushed, fetched))
    .map((pushed) => pushed.entity);
  const pushedById = new Map(
    pushedSinceFetch.map((entity) => [entity.id, entity]),
  );

  const updated = fetched.payload.map(
    (fetchedEntity) => pushedById.get(fetchedEntity.id) ?? fetchedEntity,
  );
  const addedSinceFetch = pushedSinceFetch.filter(
    (entity) => !fetchedIds.has(entity.id),
  );
  return sortBySlug([...updated, ...addedSinceFetch]);
}

function sortBySlug<Entity extends SluggedEntity>(
  entities: Entity[],
): Entity[] {
  return entities.sort((first, second) =>
    first.slug.localeCompare(second.slug),
  );
}
