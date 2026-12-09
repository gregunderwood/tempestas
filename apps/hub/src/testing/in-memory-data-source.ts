import type { DataSource, EntityManager } from 'typeorm';
import type { InMemoryRepository } from './in-memory-repository';

/** Enough of a DataSource for a service that writes inside a transaction; the work runs straight against the tables. */
export function createInMemoryDataSource(
  tables: Map<unknown, InMemoryRepository<object>>,
): DataSource {
  const manager = {
    getRepository: (entity: unknown) => {
      const table = tables.get(entity);
      if (!table) {
        throw new Error(
          'The in-memory data source has no table for that entity',
        );
      }
      return table.asRepository();
    },
  } as unknown as EntityManager;
  return {
    transaction: <Result>(
      work: (transactionManager: EntityManager) => Promise<Result>,
    ): Promise<Result> => work(manager),
  } as unknown as DataSource;
}
