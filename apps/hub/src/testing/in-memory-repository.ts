import { randomUUID } from 'node:crypto';
import {
  type DeleteResult,
  FindOperator,
  type Repository,
  type UpdateResult,
} from 'typeorm';

type Row = Record<string, unknown>;
type Criteria = Record<string, unknown>;
type RelationResolver = (row: Row) => unknown;

interface FindOptions {
  where?: Criteria;
  relations?: Record<string, boolean>;
  order?: Record<string, 'ASC' | 'DESC'>;
}

export interface InMemoryRepositoryOptions<Entity> {
  /** Column defaults the database would fill in, such as timestamps. */
  defaults?: () => Partial<Entity>;
  relations?: Record<string, RelationResolver>;
  /** What the database's ON DELETE CASCADE would remove with a row. */
  onDelete?(row: Entity): Promise<unknown>;
}

/** Enough of TypeORM's Repository for service specs, with the FindOperators the hub uses. */
export class InMemoryRepository<Entity extends object> {
  readonly rows: Entity[] = [];

  constructor(
    private readonly options: InMemoryRepositoryOptions<Entity> = {},
  ) {}

  asRepository(): Repository<Entity> {
    return this as unknown as Repository<Entity>;
  }

  create(values: Partial<Entity>): Entity {
    return { ...values } as Entity;
  }

  async save(entity: Entity): Promise<Entity> {
    const row = this.withDefaults(entity);
    this.rows.push(row);
    return row;
  }

  async insert(values: Partial<Entity>): Promise<void> {
    this.rows.push(this.withDefaults(values));
  }

  async upsert(
    values: Partial<Entity>,
    conflictColumns: string[],
  ): Promise<void> {
    const conflictCriteria = Object.fromEntries(
      conflictColumns.map((column) => [column, (values as Row)[column]]),
    );
    const existing = this.matching(conflictCriteria);
    if (existing.length === 0) {
      await this.insert(values);
      return;
    }
    existing.forEach((row) => Object.assign(row, values));
  }

  async findOneBy(criteria: Criteria): Promise<Entity | null> {
    return this.matching(criteria)[0] ?? null;
  }

  async findOne(options: FindOptions): Promise<Entity | null> {
    return (await this.find(options))[0] ?? null;
  }

  async find(options: FindOptions = {}): Promise<Entity[]> {
    const found = this.matching(options.where ?? {}).map((row) =>
      this.withRelations(row, options.relations ?? {}),
    );
    const [orderColumn, direction] =
      Object.entries(options.order ?? {})[0] ?? [];
    if (!orderColumn) {
      return found;
    }
    const sign = direction === 'DESC' ? -1 : 1;
    return found.sort(
      (left, right) =>
        compare((left as Row)[orderColumn], (right as Row)[orderColumn]) * sign,
    );
  }

  async update(
    criteria: Criteria,
    changes: Partial<Entity>,
  ): Promise<UpdateResult> {
    const matched = this.matching(criteria);
    matched.forEach((row) => Object.assign(row, changes));
    return { affected: matched.length, raw: [], generatedMaps: [] };
  }

  async delete(criteria: Criteria): Promise<DeleteResult> {
    const matched = new Set(this.matching(criteria));
    const kept = this.rows.filter((row) => !matched.has(row));
    this.rows.splice(0, this.rows.length, ...kept);
    for (const row of matched) {
      await this.options.onDelete?.(row);
    }
    return { affected: matched.size, raw: [] };
  }

  private matching(criteria: Criteria): Entity[] {
    return this.rows.filter((row) =>
      Object.entries(criteria).every(([column, expected]) =>
        isMatch((row as Row)[column], expected),
      ),
    );
  }

  private withDefaults(values: Partial<Entity>): Entity {
    return {
      id: randomUUID(),
      ...this.options.defaults?.(),
      ...values,
    } as Entity;
  }

  private withRelations(
    row: Entity,
    relations: Record<string, boolean>,
  ): Entity {
    const resolved = Object.entries(relations)
      .filter(([, isWanted]) => isWanted)
      .map(([name]) => [name, this.options.relations?.[name]?.(row as Row)]);
    return { ...row, ...Object.fromEntries(resolved) };
  }
}

function isMatch(actual: unknown, expected: unknown): boolean {
  if (!(expected instanceof FindOperator)) {
    return actual === expected;
  }
  if (expected.type === 'isNull') {
    return actual === null || actual === undefined;
  }
  if (expected.type === 'lessThan') {
    return compare(actual, expected.value) < 0;
  }
  if (expected.type === 'moreThan') {
    return compare(actual, expected.value) > 0;
  }
  if (expected.type === 'not') {
    return !isMatch(actual, expected.value);
  }
  throw new Error(`The in-memory repository does not support ${expected.type}`);
}

function compare(left: unknown, right: unknown): number {
  const leftValue = left instanceof Date ? left.getTime() : left;
  const rightValue = right instanceof Date ? right.getTime() : right;
  if (leftValue === rightValue) {
    return 0;
  }
  return (leftValue as number) < (rightValue as number) ? -1 : 1;
}
