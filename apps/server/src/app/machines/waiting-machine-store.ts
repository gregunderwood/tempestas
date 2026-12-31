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
import type { MachineKind } from '@tempestas/domain';
import { NodeEntity } from '../nodes/models';
import { WaitingMachineEntity } from './models';

const UNIQUE_VIOLATION = '23505';

export interface NewWaitingMachine {
  name: string;
  kind: MachineKind;
  replacesNode: boolean;
  codeHash: string;
  createdAt: Date;
  expiresAt: Date;
}

// Each change is one conditional statement, so two requests at once can never both win it.
@Injectable()
export class WaitingMachineStore {
  constructor(
    @InjectRepository(WaitingMachineEntity)
    private readonly machines: Repository<WaitingMachineEntity>,
    @InjectRepository(NodeEntity)
    private readonly nodes: Repository<NodeEntity>,
  ) {}

  /** The machines to show: a code that expired unused is already as good as gone. */
  listWaiting(now: Date): Promise<WaitingMachineEntity[]> {
    return this.machines.find({
      where: [{ codeUsedAt: Not(IsNull()) }, { expiresAt: MoreThan(now) }],
      order: { createdAt: 'ASC' },
    });
  }

  listAll(): Promise<WaitingMachineEntity[]> {
    return this.machines.find();
  }

  find(id: string): Promise<WaitingMachineEntity | null> {
    return this.machines.findOneBy({ id });
  }

  findByName(name: string): Promise<WaitingMachineEntity | null> {
    return this.machines.findOneBy({ name });
  }

  hasNodeNamed(name: string): Promise<boolean> {
    return this.nodes.existsBy({ slug: name });
  }

  /** Null when a machine of that name is already waiting. */
  async insert(
    machine: NewWaitingMachine,
  ): Promise<WaitingMachineEntity | null> {
    try {
      return await this.machines.save(
        this.machines.create({
          ...machine,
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

  /** Takes a working code out of use, for the one caller that gets the machine back. */
  async claimCode(
    codeHash: string,
    now: Date,
  ): Promise<WaitingMachineEntity | null> {
    const claim = await this.machines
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
    await this.machines.update(
      { id, loginMadeAt: IsNull() },
      { codeUsedAt: null, isLoginUnsettled },
    );
  }

  /** An exchange the server died in the middle of may have made its login. */
  async releaseInterruptedCodes(): Promise<void> {
    await this.machines.update(
      { codeUsedAt: Not(IsNull()), loginMadeAt: IsNull() },
      { codeUsedAt: null, isLoginUnsettled: true },
    );
  }

  /** False when the machine was cancelled while its login was being made. */
  async recordLogin(id: string, madeAt: Date): Promise<boolean> {
    const recorded = await this.machines.update(
      { id, loginMadeAt: IsNull() },
      { loginMadeAt: madeAt, codeHash: null, isLoginUnsettled: false },
    );
    return recorded.affected === 1;
  }

  /** False when its code was used, or may have been, before this. */
  async deleteUnused(id: string): Promise<boolean> {
    const deleted = await this.machines.delete({
      id,
      codeUsedAt: IsNull(),
      isLoginUnsettled: false,
    });
    return deleted.affected === 1;
  }

  async delete(id: string): Promise<void> {
    await this.machines.delete({ id });
  }

  /** A hello from before the login was made is the old machine's, not this one's. */
  hasLoginMadeBefore(name: string, helloAt: Date): Promise<boolean> {
    return this.machines.existsBy({ name, loginMadeAt: LessThan(helloAt) });
  }

  async deleteByName(name: string): Promise<void> {
    await this.machines.delete({ name });
  }
}

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const driverError = error.driverError as { code?: unknown } | undefined;
  return driverError?.code === UNIQUE_VIOLATION;
}
