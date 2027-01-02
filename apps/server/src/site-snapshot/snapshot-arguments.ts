import { parseArgs } from 'node:util';
import { DEFAULT_HISTORY_DAYS } from './site-snapshot';

export interface SnapshotArguments {
  sourceController: string;
  output: string;
  serverVersion: string | null;
  historyDays: number;
}

export function parseSnapshotArguments(
  commandLine: string[],
): SnapshotArguments | null {
  const values = readFlags(commandLine);
  if (!values) {
    return null;
  }
  const historyDays = Number(values.days);
  if (
    !values['source-controller'] ||
    !values.output ||
    !isWholeDays(historyDays)
  ) {
    return null;
  }
  return {
    sourceController: values['source-controller'],
    output: values.output,
    serverVersion: values['server-version'] ?? null,
    historyDays,
  };
}

// parseArgs is strict and throws on an unknown flag, which is a usage mistake, not a failed export.
function readFlags(commandLine: string[]) {
  try {
    return parseArgs({
      args: commandLine,
      options: {
        'source-controller': { type: 'string' },
        output: { type: 'string' },
        'server-version': { type: 'string' },
        days: { type: 'string', default: String(DEFAULT_HISTORY_DAYS) },
      },
    }).values;
  } catch {
    return null;
  }
}

function isWholeDays(days: number): boolean {
  return Number.isInteger(days) && days > 0;
}
