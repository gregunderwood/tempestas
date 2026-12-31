import { randomUUID } from 'node:crypto';
import { mayHaveLogin, type WaitingMachineEntity } from './models';
import type {
  NewWaitingMachine,
  WaitingMachineStore,
} from './waiting-machine-store';

// The database's part, in memory; that its statements are each atomic is proven against Postgres.
export class InMemoryWaitingMachineStore implements Pick<
  WaitingMachineStore,
  keyof WaitingMachineStore
> {
  rows: WaitingMachineEntity[] = [];
  readonly nodeNames = new Set<string>();

  async listWaiting(now: Date): Promise<WaitingMachineEntity[]> {
    return this.rows.filter(
      (row) => row.codeUsedAt !== null || row.expiresAt > now,
    );
  }

  async listAll(): Promise<WaitingMachineEntity[]> {
    return this.rows.map((row) => ({ ...row }));
  }

  async find(id: string): Promise<WaitingMachineEntity | null> {
    return this.copyWhere((row) => row.id === id);
  }

  async findByName(name: string): Promise<WaitingMachineEntity | null> {
    return this.copyWhere((row) => row.name === name);
  }

  async hasNodeNamed(name: string): Promise<boolean> {
    return this.nodeNames.has(name);
  }

  async insert(
    machine: NewWaitingMachine,
  ): Promise<WaitingMachineEntity | null> {
    if (this.rows.some((row) => row.name === machine.name)) return null;
    const row: WaitingMachineEntity = {
      ...machine,
      id: randomUUID(),
      codeUsedAt: null,
      loginMadeAt: null,
      isLoginUnsettled: false,
    };
    this.rows.push(row);
    return { ...row };
  }

  async claimCode(
    codeHash: string,
    now: Date,
  ): Promise<WaitingMachineEntity | null> {
    const claimed = this.rows.find(
      (row) =>
        row.codeHash === codeHash &&
        row.codeUsedAt === null &&
        row.expiresAt > now,
    );
    if (claimed === undefined) return null;
    claimed.codeUsedAt = now;
    return { ...claimed };
  }

  async releaseCode(id: string, isLoginUnsettled: boolean): Promise<void> {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined || row.loginMadeAt !== null) return;
    Object.assign(row, { codeUsedAt: null, isLoginUnsettled });
  }

  async releaseInterruptedCodes(): Promise<void> {
    for (const row of this.rows) {
      if (row.codeUsedAt === null || row.loginMadeAt !== null) continue;
      Object.assign(row, { codeUsedAt: null, isLoginUnsettled: true });
    }
  }

  async recordLogin(id: string, madeAt: Date): Promise<boolean> {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined || row.loginMadeAt !== null) return false;
    Object.assign(row, {
      loginMadeAt: madeAt,
      codeHash: null,
      isLoginUnsettled: false,
    });
    return true;
  }

  async deleteUnused(id: string): Promise<boolean> {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined || mayHaveLogin(row)) return false;
    await this.delete(id);
    return true;
  }

  async delete(id: string): Promise<void> {
    this.rows = this.rows.filter((row) => row.id !== id);
  }

  async hasLoginMadeBefore(name: string, helloAt: Date): Promise<boolean> {
    return this.rows.some(
      (row) =>
        row.name === name &&
        row.loginMadeAt !== null &&
        row.loginMadeAt < helloAt,
    );
  }

  async deleteByName(name: string): Promise<void> {
    this.rows = this.rows.filter((row) => row.name !== name);
  }

  private copyWhere(
    isWanted: (row: WaitingMachineEntity) => boolean,
  ): WaitingMachineEntity | null {
    const row = this.rows.find(isWanted);
    return row === undefined ? null : { ...row };
  }
}
