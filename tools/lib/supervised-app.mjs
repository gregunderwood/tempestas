// The app a stand-in installer runs as its child, restarted onto each release it installs.

import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const RESTART_GAP_MILLISECONDS = 2_000;
const ANSWER_POLL_MILLISECONDS = 500;
const ANSWER_ATTEMPTS = 120;
const RUNNING_RELEASE_SETTING = 'TEMPESTAS_STAND_IN_RUNNING_RELEASE';

export function requireSetting(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`${process.argv[1]}: ${name} is not set`);
    process.exit(2);
  }
  return value;
}

export async function waitUntilAnswering(address) {
  for (let attempt = 0; attempt < ANSWER_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(address);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(ANSWER_POLL_MILLISECONDS);
  }
  throw new Error(`${address} never answered`);
}

export async function endChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  await exited;
}

export class SupervisedApp {
  runningRelease = requireSetting(RUNNING_RELEASE_SETTING);
  #command;
  #answersAt;
  #child;
  #isStopping = false;

  constructor(command, answersAt) {
    this.#command = command;
    this.#answersAt = answersAt;
    this.#child = this.#start();
    for (const signal of ['SIGTERM', 'SIGINT']) {
      process.on(signal, () => void this.stop().then(() => process.exit(0)));
    }
  }

  get isStopping() {
    return this.#isStopping;
  }

  async restartOnto(release) {
    this.runningRelease = release;
    await this.#end();
    await sleep(RESTART_GAP_MILLISECONDS);
    this.#child = this.#start();
    await waitUntilAnswering(this.#answersAt);
  }

  async stop() {
    this.#isStopping = true;
    await this.#end();
  }

  #start() {
    const child = spawn(this.#command[0], this.#command.slice(1), {
      env: { ...process.env, [RUNNING_RELEASE_SETTING]: this.runningRelease },
      stdio: 'inherit',
    });
    child.on('exit', (code, signal) => {
      if (child === this.#child && !this.#isStopping) {
        console.error(`${process.argv[1]}: the app exited (${code ?? signal})`);
        process.exit(1);
      }
    });
    return child;
  }

  async #end() {
    const child = this.#child;
    this.#child = null;
    await endChild(child);
  }
}
