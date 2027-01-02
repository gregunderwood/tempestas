import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ApiErrorCode } from '@tempestas/domain';
import { describeError } from '../common/describe-error';
import {
  buildBrokerLoginRequestId,
  composeBrokerLoginRequestLine,
  findMachineNameProblem,
  handsOverPassword,
  isRefusedAsExisting,
  parseBrokerLoginOutcome,
  readGeneratedPassword,
  type BrokerLoginKind,
  type BrokerLoginOutcome,
  type BrokerLoginRequest,
} from './broker-login-request';
import { BrokerLoginSettings } from './broker-login-settings';

export const BROKER_LOGIN_REQUEST_FILE = 'request';
const PRIVATE_FILE_MODE = 0o600;
const STATUS_POLL_MILLISECONDS = 200;
const READ_ONLY_FILE_SYSTEM = 'EROFS';

/** The helper took the request and no good answer came, so the broker may hold a login nobody has the password to. */
export class UnsettledBrokerLoginException extends ServiceUnavailableException {
  constructor(message: string) {
    super({ code: ApiErrorCode.BrokerLoginUnavailable, message });
  }
}

/** The broker already holds a login of that name, whoever made it. */
export class BrokerLoginExistsException extends ConflictException {
  constructor(message: string) {
    super({ code: ApiErrorCode.BrokerLoginRefused, message });
  }
}

/** A login the helper made or replaced; its password is held only by whoever asked for it. */
export interface HandedOverLogin {
  login: string;
  password: string;
}

/** Asks the leader's root broker-login helper for one machine's login; the server never holds the broker's admin login. */
@Injectable()
export class BrokerLoginRequestService {
  private readonly logger = new Logger(BrokerLoginRequestService.name);
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly settings: BrokerLoginSettings) {}

  makeLogin(kind: BrokerLoginKind, machine: string): Promise<HandedOverLogin> {
    return this.askForPassword({ action: 'make', kind, machine });
  }

  /** Disconnects whoever holds the old password. */
  replaceLogin(
    kind: BrokerLoginKind,
    machine: string,
  ): Promise<HandedOverLogin> {
    return this.askForPassword({ action: 'replace', kind, machine });
  }

  /** Hands over a login whether or not one of that name was left on the broker. */
  async makeOrReplaceLogin(
    kind: BrokerLoginKind,
    machine: string,
  ): Promise<HandedOverLogin> {
    try {
      return await this.makeLogin(kind, machine);
    } catch (error: unknown) {
      if (!(error instanceof BrokerLoginExistsException)) throw error;
      return this.replaceLogin(kind, machine);
    }
  }

  /** Disconnects the machine at once. */
  async removeLogin(kind: BrokerLoginKind, machine: string): Promise<void> {
    await this.ask({ action: 'remove', kind, machine });
  }

  private async askForPassword(
    request: BrokerLoginRequest,
  ): Promise<HandedOverLogin> {
    const { outcome, password } = await this.ask(request);
    if (password === null) {
      throw new UnsettledBrokerLoginException(
        `The broker-login helper ${outcome.state} ${outcome.login}, but handed over no password it made.`,
      );
    }
    return { login: outcome.login, password };
  }

  // One at a time, as the helper takes them: a second request would wait for the first's answer to be read.
  private async ask(request: BrokerLoginRequest): Promise<Answer> {
    requireUsableMachineName(request.machine);
    const answer = this.queue.then(() => this.askNow(request));
    this.queue = answer.catch(() => undefined);
    return answer;
  }

  private async askNow(request: BrokerLoginRequest): Promise<Answer> {
    this.requireRequestFolder();
    this.forgetUnclaimedPasswords();
    const requestId = buildBrokerLoginRequestId(randomUUID());
    this.leaveRequest(requestId, request);
    const outcome = await this.waitForAnswer(requestId);
    const password = handsOverPassword(outcome.state)
      ? this.takePassword(requestId)
      : null;
    this.logger.log(
      `Broker login for ${request.machine}, ${request.action} ${request.kind}: ${outcome.state}.`,
    );
    requireDone(outcome);
    return { outcome, password };
  }

  private requireRequestFolder(): void {
    const requestFolder = this.settings.requestFolder;
    if (!existsSync(requestFolder)) {
      throw new ServiceUnavailableException({
        code: ApiErrorCode.BrokerLoginUnavailable,
        message: `This machine has no broker-login helper to ask: ${requestFolder} is missing. Install tempestas-server on the leader.`,
      });
    }
    if (existsSync(join(requestFolder, BROKER_LOGIN_REQUEST_FILE))) {
      throw new ServiceUnavailableException({
        code: ApiErrorCode.BrokerLoginUnavailable,
        message:
          'An earlier broker-login request still waits, so the helper is not taking them: check tempestas-broker-login.path.',
      });
    }
  }

  // A password the helper handed over after its asker gave up is one nobody will read.
  private forgetUnclaimedPasswords(): void {
    const passwordFolder = this.settings.passwordFolder;
    if (!existsSync(passwordFolder)) {
      return;
    }
    for (const unclaimed of readdirSync(passwordFolder)) {
      rmSync(join(passwordFolder, unclaimed), { force: true });
    }
  }

  // Written beside the request and renamed onto it, so the helper never reads half of one.
  private leaveRequest(requestId: string, request: BrokerLoginRequest): void {
    const requestFolder = this.settings.requestFolder;
    const partialFile = join(
      requestFolder,
      `.${BROKER_LOGIN_REQUEST_FILE}-${requestId}`,
    );
    try {
      writeFileSync(
        partialFile,
        composeBrokerLoginRequestLine(requestId, request),
        { flag: 'wx', mode: PRIVATE_FILE_MODE },
      );
      renameSync(partialFile, join(requestFolder, BROKER_LOGIN_REQUEST_FILE));
    } catch (error: unknown) {
      rmSync(partialFile, { force: true });
      throw new ServiceUnavailableException({
        code: ApiErrorCode.BrokerLoginUnavailable,
        message: describeUnwritableFolder(requestFolder, error),
      });
    }
  }

  private async waitForAnswer(requestId: string): Promise<BrokerLoginOutcome> {
    const deadline = Date.now() + this.settings.answerWaitMilliseconds;
    while (Date.now() < deadline) {
      const outcome = this.readOutcome();
      if (outcome?.request === requestId) {
        return outcome;
      }
      await sleep(STATUS_POLL_MILLISECONDS);
    }
    const message = `The broker-login helper did not answer within ${this.settings.answerWaitMilliseconds / 1000} s: check tempestas-broker-login.path.`;
    if (!this.withdrawRequest(requestId)) {
      throw new UnsettledBrokerLoginException(message);
    }
    throw new ServiceUnavailableException({
      code: ApiErrorCode.BrokerLoginUnavailable,
      message,
    });
  }

  private readOutcome(): BrokerLoginOutcome | null {
    try {
      return parseBrokerLoginOutcome(
        readFileSync(this.settings.statusFile, 'utf8'),
      );
    } catch {
      return null;
    }
  }

  // False when the helper has already taken it.
  private withdrawRequest(requestId: string): boolean {
    const requestFile = join(
      this.settings.requestFolder,
      BROKER_LOGIN_REQUEST_FILE,
    );
    try {
      if (!readFileSync(requestFile, 'utf8').startsWith(`${requestId} `)) {
        return false;
      }
      rmSync(requestFile);
      return true;
    } catch {
      return false;
    }
  }

  // Read once and deleted at once, so the password is kept nowhere on the machine but in the asker's hands.
  private takePassword(requestId: string): string | null {
    const passwordFile = join(this.settings.passwordFolder, requestId);
    try {
      return readGeneratedPassword(readFileSync(passwordFile, 'utf8'));
    } catch {
      return null;
    } finally {
      rmSync(passwordFile, { force: true });
    }
  }
}

interface Answer {
  outcome: BrokerLoginOutcome;
  password: string | null;
}

function requireUsableMachineName(machine: string): void {
  const problem = findMachineNameProblem(machine);
  if (problem !== null) {
    throw new BadRequestException({
      code: ApiErrorCode.ValidationFailed,
      message: problem,
    });
  }
}

function requireDone(outcome: BrokerLoginOutcome): void {
  if (isRefusedAsExisting(outcome)) {
    throw new BrokerLoginExistsException(outcome.reason);
  }
  if (outcome.state === 'refused') {
    throw new ConflictException({
      code: ApiErrorCode.BrokerLoginRefused,
      message: outcome.reason,
    });
  }
  if (outcome.state === 'failed') {
    throw new UnsettledBrokerLoginException(
      `The broker-login helper failed: ${outcome.reason}`,
    );
  }
}

// The server's sandbox lets it write this one folder outside its state; an older unit file does not.
function describeUnwritableFolder(
  requestFolder: string,
  error: unknown,
): string {
  if ((error as NodeJS.ErrnoException).code === READ_ONLY_FILE_SYSTEM) {
    return `The server's sandbox does not let it write to ${requestFolder}. Reinstall tempestas-server so its unit allows it, then restart it.`;
  }
  return `The server cannot leave a broker-login request in ${requestFolder}: ${describeError(error)}`;
}
