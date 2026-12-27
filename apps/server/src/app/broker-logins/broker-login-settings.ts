import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { join } from 'node:path';

const STATE_FOLDER_SETTING = 'TEMPESTAS_BROKER_LOGIN_FOLDER';
const ANSWER_WAIT_SETTING = 'TEMPESTAS_BROKER_LOGIN_WAIT_MILLISECONDS';
const DEFAULT_STATE_FOLDER = '/var/lib/tempestas-broker-logins';
// The helper's few mosquitto_ctrl calls take a second or two, even on a busy Pi.
const DEFAULT_ANSWER_WAIT_MILLISECONDS = 20_000;

/** Where the leader's broker-login helper takes requests and leaves its answers; moved for a stand-in. */
@Injectable()
export class BrokerLoginSettings {
  readonly requestFolder: string;
  readonly passwordFolder: string;
  readonly statusFile: string;
  readonly answerWaitMilliseconds: number;

  constructor(config: ConfigService) {
    const stateFolder = config.get<string>(
      STATE_FOLDER_SETTING,
      DEFAULT_STATE_FOLDER,
    );
    this.requestFolder = join(stateFolder, 'requests');
    this.passwordFolder = join(stateFolder, 'passwords');
    this.statusFile = join(stateFolder, 'status.json');
    this.answerWaitMilliseconds = Number(
      config.get<string>(
        ANSWER_WAIT_SETTING,
        String(DEFAULT_ANSWER_WAIT_MILLISECONDS),
      ),
    );
  }
}
