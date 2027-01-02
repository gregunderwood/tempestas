import { Injectable } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { isThisMachinesAddress } from '@tempestas/machine-upgrade';
import { readMirrorRoot } from '@tempestas/release-source';
import { SystemSettings } from '../system/system-settings';
import { AddMachineSettings } from './add-machine-settings';

const JOIN_COMMAND_PATH = 'join';
const MIRROR_ANSWER_MILLISECONDS = 3_000;
const NO_MIRROR_REASON =
  'Add hardware needs this leader’s own mirror of tempestas releases, and this controller installs from somewhere else. Install tempestas-mirror here first.';
const NOT_SERVED_REASON =
  'This leader’s mirror does not serve the join command yet, so there would be nothing to paste on the new machine.';

export type JoinCommandAvailability =
  { isServed: true; url: string } | { isServed: false; reason: string };

/** Finds the join command on this leader's own mirror, as a new machine on the LAN will ask for it. */
@Injectable()
export class JoinCommandSource {
  constructor(
    private readonly systemSettings: SystemSettings,
    private readonly addMachineSettings: AddMachineSettings,
  ) {}

  async find(): Promise<JoinCommandAvailability> {
    const mirrorRoot = this.readOwnMirrorRoot();
    if (mirrorRoot === null) {
      return { isServed: false, reason: NO_MIRROR_REASON };
    }
    if (!(await isServed(new URL(JOIN_COMMAND_PATH, mirrorRoot)))) {
      return { isServed: false, reason: NOT_SERVED_REASON };
    }
    return {
      isServed: true,
      url: buildLanJoinUrl(mirrorRoot, this.addMachineSettings.lanHostName),
    };
  }

  private readOwnMirrorRoot(): string | null {
    const mirrorRoot = readMirrorRoot(
      readTextOrEmpty(this.systemSettings.aptSourceFile),
    );
    return mirrorRoot !== null && isThisMachinesAddress(readHost(mirrorRoot))
      ? mirrorRoot
      : null;
  }
}

/** The one line to paste on the new machine. */
export function composeJoinCommand(joinUrl: string, code: string): string {
  return `curl -fsS ${joinUrl} | sudo sh -s -- ${code}`;
}

export function buildLanJoinUrl(
  mirrorRoot: string,
  lanHostName: string,
): string {
  const { protocol, port } = new URL(mirrorRoot);
  return `${protocol}//${lanHostName}${port ? `:${port}` : ''}/${JOIN_COMMAND_PATH}`;
}

async function isServed(joinUrl: URL): Promise<boolean> {
  try {
    const answer = await fetch(joinUrl, {
      method: 'HEAD',
      signal: AbortSignal.timeout(MIRROR_ANSWER_MILLISECONDS),
    });
    return answer.ok;
  } catch {
    return false;
  }
}

function readHost(url: string): string {
  return new URL(url).hostname.replace(/^\[(.*)\]$/, '$1');
}

function readTextOrEmpty(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}
