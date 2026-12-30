import { Injectable } from '@nestjs/common';

/** A rules cycle and a template being applied run one at a time, in the order they asked. */
@Injectable()
export class RulesTurn {
  private lastTurn: Promise<unknown> = Promise.resolve();

  run<Result>(task: () => Promise<Result>): Promise<Result> {
    const result = this.lastTurn.then(task);
    this.lastTurn = result.catch(() => undefined);
    return result;
  }
}
