import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const runFile = promisify(execFile);

// tools/lib/hub-stack.sh writes the command, with the stack's own hub settings in it.
function hubCommandFile(): string {
  const commandFile = process.env['HUB_COMMAND_FILE'];
  if (!commandFile) {
    throw new Error(
      'HUB_COMMAND_FILE is not set: record hub walkthroughs through tools/hub-e2e-stack.sh',
    );
  }
  return commandFile;
}

/** Runs one of the hub's shell commands against the walkthrough's hub, as the owner would on its host. */
export async function runHubCommand(
  ...commandArguments: string[]
): Promise<string> {
  const { stdout } = await runFile(hubCommandFile(), commandArguments);
  return stdout.trim();
}
