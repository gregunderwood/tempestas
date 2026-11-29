import type { Repository } from 'typeorm';
import type { StaleSensorPeriodEntity } from './models';

export type StaleSensorPeriodRow = Pick<
  StaleSensorPeriodEntity,
  'id' | 'zoneId' | 'role' | 'policy' | 'startedAt' | 'endedAt'
>;

type PeriodChanges = Pick<StaleSensorPeriodEntity, 'endedAt'>;

export interface FakeStaleSensorPeriodTable {
  rows: StaleSensorPeriodRow[];
  repository: Repository<StaleSensorPeriodEntity>;
  failWrites(): void;
}

// Only what the writer asks: open rows, by id or all of them. Closing a row stands in for `IsNull()`.
export function fakeStaleSensorPeriodTable(
  initialRows: StaleSensorPeriodRow[] = [],
): FakeStaleSensorPeriodTable {
  const rows = initialRows.map((row) => ({ ...row }));
  let isFailingWrites = false;
  let insertCount = 0;

  function failIfAsked(): void {
    if (isFailingWrites) throw new Error('database gone');
  }

  const repository = {
    find: async () => rows.filter((row) => row.endedAt === null),
    insert: async (row: Omit<StaleSensorPeriodRow, 'id'>) => {
      failIfAsked();
      insertCount += 1;
      const insertedId = `period-${insertCount}`;
      rows.push({ ...row, id: insertedId });
      return { identifiers: [{ id: insertedId }] };
    },
    update: async (criteria: { id?: string }, changes: PeriodChanges) => {
      failIfAsked();
      const matching = rows.filter((row) =>
        criteria.id === undefined
          ? row.endedAt === null
          : row.id === criteria.id,
      );
      for (const row of matching) row.endedAt = changes.endedAt;
      return { affected: matching.length };
    },
  } as unknown as Repository<StaleSensorPeriodEntity>;

  return {
    rows,
    repository,
    failWrites: () => {
      isFailingWrites = true;
    },
  };
}
