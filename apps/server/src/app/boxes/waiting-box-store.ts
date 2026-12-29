import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  IsNull,
  LessThan,
  MoreThan,
  Not,
  QueryFailedError,
  type Repository,
} from 'typeorm';
import type { BoxKind } from '@tempestas/domain';
import { NodeEntity } from '../nodes/models';
import { WaitingBoxEntity } from './models';

const UNIQUE_VIOLATION = '23505';

export interface NewWaitingBox {
  name: string;
  kind: BoxKind;
  replacesNode: boolean;
  codeHash: string;
  createdAt: Date;
  expiresAt: Date;
}

// Each change is one conditional statement, so two requests at once can never both win it.
@Injectable()
export class WaitingBoxStore {
  constructor(
    @InjectRepository(WaitingBoxEntity)
    private readonly boxes: Repository<WaitingBoxEntity>,
    @InjectRepository(NodeEntity)
    private readonly nodes: Repository<NodeEntity>,
  ) {}

  /** The boxes to show: a code that expired unused is already as good as gone. */
  listWaiting(now: Date): Promise<WaitingBoxEntity[]> {
    return this.boxes.find({
      where: [{ codeUsedAt: Not(IsNull()) }, { expiresAt: MoreThan(now) }],
      order: { createdAt: 'ASC' },
    });
  }

  listAll(): Promise<WaitingBoxEntity[]> {
    return this.boxes.find();
  }

  find(id: string): Promise<WaitingBoxEntity | null> {
    return this.boxes.findOneBy({ id });
  }

  findByName(name: string): Promise<WaitingBoxEntity | null> {
    return this.boxes.findOneBy({ name });
  }

  hasNodeNamed(name: string): Promise<boolean> {
    return this.nodes.existsBy({ slug: name });
  }

  /** Null when a box of that name is already waiting. */
  async insert(box: NewWaitingBox): Promise<WaitingBoxEntity | null> {
    try {
      return await this.boxes.save(
        this.boxes.create({
          ...box,
          codeUsedAt: null,
          loginMadeAt: null,
          isLoginUnsettled: false,
        }),
      );
    } catch (error: unknown) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  /** Takes a working code out of use, for the one caller that gets the box back. */
  async claimCode(
    codeHash: string,
    now: Date,
  ): Promise<WaitingBoxEntity | null> {
    const claim = await this.boxes
      .createQueryBuilder()
      .update()
      .set({ codeUsedAt: now })
      .where({ codeHash, codeUsedAt: IsNull(), expiresAt: MoreThan(now) })
      .returning('id')
      .execute();
    const [claimed] = claim.raw as { id: string }[];
    return claimed ? this.find(claimed.id) : null;
  }

  async releaseCode(id: string, isLoginUnsettled: boolean): Promise<void> {
    await this.boxes.update(
      { id, loginMadeAt: IsNull() },
      { codeUsedAt: null, isLoginUnsettled },
    );
  }

  /** An exchange the server died in the middle of may have made its login. */
  async releaseInterruptedCodes(): Promise<void> {
    await this.boxes.update(
      { codeUsedAt: Not(IsNull()), loginMadeAt: IsNull() },
      { codeUsedAt: null, isLoginUnsettled: true },
    );
  }

  /** False when the box was cancelled while its login was being made. */
  async recordLogin(id: string, madeAt: Date): Promise<boolean> {
    const recorded = await this.boxes.update(
      { id, loginMadeAt: IsNull() },
      { loginMadeAt: madeAt, codeHash: null, isLoginUnsettled: false },
    );
    return recorded.affected === 1;
  }

  /** False when its code was used, or may have been, before this. */
  async deleteUnused(id: string): Promise<boolean> {
    const deleted = await this.boxes.delete({
      id,
      codeUsedAt: IsNull(),
      isLoginUnsettled: false,
    });
    return deleted.affected === 1;
  }

  async delete(id: string): Promise<void> {
    await this.boxes.delete({ id });
  }

  /** A hello from before the login was made is the old box's, not this one's. */
  hasLoginMadeBefore(name: string, helloAt: Date): Promise<boolean> {
    return this.boxes.existsBy({ name, loginMadeAt: LessThan(helloAt) });
  }

  async deleteByName(name: string): Promise<void> {
    await this.boxes.delete({ name });
  }
}

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const driverError = error.driverError as { code?: unknown } | undefined;
  return driverError?.code === UNIQUE_VIOLATION;
}
