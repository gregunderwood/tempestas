import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import {
  AgentApp,
  compareAgentVersions,
  fromDebianVersion,
  isReleasedAgentVersion,
  parseAgentVersion,
  shouldOfferAgentRelease,
  type AgentVersionNumbers,
} from '@tempestas/domain';
import { describeError } from '../common/describe-error';
import {
  describeWhyNotUpdatable,
  type RunningAgent,
} from './agent-releases.service';

const AGENT_PACKAGE_INDEXES_SETTING = 'AGENT_PACKAGE_INDEXES';
const OWN_MIRROR_INDEX = 'http://127.0.0.1:8642/release/';
const AGENT_PACKAGE = 'tempestas-agent';
const INDEX_REFRESH_MS = 5 * 60_000;
const INDEX_FETCH_TIMEOUT_MS = 10_000;

export interface PackagedAgentVersion {
  version: string;
  numbers: AgentVersionNumbers;
}

/** The tempestas-agent versions the leader's mirror serves, which an agent installed from the package can update to. */
@Injectable()
export class AgentPackagesService implements OnModuleInit {
  private readonly logger = new Logger(AgentPackagesService.name);
  private readonly indexAddresses: string[];
  private versions: PackagedAgentVersion[] = [];
  private problem: string | null = null;
  private loggedProblems = new Set<string>();

  constructor(config: ConfigService) {
    this.indexAddresses = readIndexAddresses(
      config.get<string>(AGENT_PACKAGE_INDEXES_SETTING, OWN_MIRROR_INDEX),
    );
  }

  // Not awaited, so a missing mirror never holds up the server's start.
  onModuleInit(): void {
    void this.refresh();
  }

  @Interval(INDEX_REFRESH_MS)
  async refresh(): Promise<void> {
    const results = await Promise.all(
      this.indexAddresses.map((address) => this.readIndex(address)),
    );
    const failures = results.filter((result) => 'problem' in result);
    this.logNewProblems(failures.map((failure) => failure.problem));
    const found = results.flatMap((result) =>
      'versions' in result ? result.versions : [],
    );
    this.versions = sortNewestFirst(removeRepeats(found));
    this.problem =
      failures.length === results.length
        ? failures.map((failure) => failure.problem).join(' ')
        : null;
  }

  describeProblem(): string | null {
    return this.problem;
  }

  isOffered(version: string): boolean {
    return this.versions.some((offered) => offered.version === version);
  }

  findAvailableUpdate(agent: RunningAgent): string | null {
    if (agent.agentName !== AgentApp.Linux) return null;
    if (describeWhyNotUpdatable(agent) !== null) return null;
    const newest = this.versions.find(
      (offered) => offered.numbers.major === agent.capabilities.contractVersion,
    );
    if (!newest || newest.version === agent.agentVersion) return null;
    return shouldOfferAgentRelease(newest.numbers, agent.agentVersion ?? '')
      ? newest.version
      : null;
  }

  private async readIndex(
    address: string,
  ): Promise<{ versions: PackagedAgentVersion[] } | { problem: string }> {
    const packagesUrl = new URL('Packages', address).toString();
    try {
      const response = await fetch(packagesUrl, {
        signal: AbortSignal.timeout(INDEX_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        return { problem: `${packagesUrl} answered ${response.status}.` };
      }
      return { versions: readAgentVersions(await response.text()) };
    } catch (error: unknown) {
      return {
        problem: `${packagesUrl} could not be read: ${describeError(error)}.`,
      };
    }
  }

  // Each refresh repeats a lasting problem, so it is logged once until it clears.
  private logNewProblems(problems: string[]): void {
    for (const problem of problems) {
      if (!this.loggedProblems.has(problem)) {
        this.logger.warn(`No agent packages from the mirror: ${problem}`);
      }
    }
    this.loggedProblems = new Set(problems);
  }
}

function readIndexAddresses(setting: string): string[] {
  return setting
    .split(',')
    .map((address) => address.trim())
    .filter((address) => address !== '')
    .map((address) => (address.endsWith('/') ? address : `${address}/`));
}

/** The agent's versions in an apt `Packages` index, in the agent's own form. */
export function readAgentVersions(index: string): PackagedAgentVersion[] {
  return index
    .split(/\n\s*\n/)
    .map(readStanzaFields)
    .filter((fields) => fields.get('Package') === AGENT_PACKAGE)
    .map((fields) => fromDebianVersion(fields.get('Version') ?? ''))
    .flatMap((version) => {
      const numbers = parseAgentVersion(version);
      return numbers ? [{ version, numbers }] : [];
    });
}

function readStanzaFields(stanza: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of stanza.split('\n')) {
    const separator = line.indexOf(':');
    if (separator > 0 && !line.startsWith(' ')) {
      fields.set(line.slice(0, separator), line.slice(separator + 1).trim());
    }
  }
  return fields;
}

function removeRepeats(
  versions: PackagedAgentVersion[],
): PackagedAgentVersion[] {
  const seen = new Set<string>();
  return versions.filter((offered) => {
    if (seen.has(offered.version)) return false;
    seen.add(offered.version);
    return true;
  });
}

// A bench build shares its numbers with the release it leads to, which sorts first.
function sortNewestFirst(
  versions: PackagedAgentVersion[],
): PackagedAgentVersion[] {
  return [...versions].sort(
    (first, second) =>
      compareAgentVersions(second.numbers, first.numbers) ||
      Number(isReleasedAgentVersion(second.version)) -
        Number(isReleasedAgentVersion(first.version)),
  );
}
