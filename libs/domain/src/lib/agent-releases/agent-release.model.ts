import type { AgentApp } from '../hardware/mqtt-contract';

/** A release such as `1.6.3`, or a bench build such as `1.6.3-dev+abc1234`. */
export const AGENT_VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.+-]+)?$/;
export const RELEASED_AGENT_VERSION = /^\d+\.\d+\.\d+$/;
export const SHA256_HEX = /^[0-9a-f]{64}$/;

export interface AgentVersionNumbers {
  major: number;
  minor: number;
  patch: number;
}

export interface AgentReleaseFile {
  /** Relative to the agent's install root, with `/` separators. */
  path: string;
  sha256: string;
}

/** `manifest.json` in a release bundle, written by tools/deploy.sh. */
export interface AgentReleaseManifest {
  app: AgentApp;
  version: string;
  contractMajor: number;
  contractMinor: number;
  files: AgentReleaseFile[];
}

export interface AgentRelease {
  app: AgentApp;
  version: string;
  contractMajor: number;
  contractMinor: number;
  /** Under the server's origin, so a node needs only the server's address. */
  manifestPath: string;
  /** Of the manifest's bytes, as an `update` command pins it. */
  manifestSha256: string;
}

/** Null for anything but `major.minor.patch`, with or without a `-dev` suffix. */
export function parseAgentVersion(version: string): AgentVersionNumbers | null {
  const match = AGENT_VERSION.exec(version);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/** apt writes a bench build's `-dev+<commit>` as `~dev+<commit>`, so it sorts below the release it leads to. */
export function fromDebianVersion(debianVersion: string): string {
  return debianVersion.replace(/~/g, '-');
}

/** Only a clean origin/main build is released; a `-dev` one is never bundled. */
export function isReleasedAgentVersion(version: string): boolean {
  return RELEASED_AGENT_VERSION.test(version);
}

// A -dev build's patch also counts its own branch's commits, so its numbers cannot say whether a release is newer.
export function shouldOfferAgentRelease(
  release: AgentVersionNumbers,
  runningVersion: string,
): boolean {
  const running = parseAgentVersion(runningVersion);
  if (!running) {
    return false;
  }
  if (isReleasedAgentVersion(runningVersion)) {
    return isNewerAgentVersion(release, running);
  }
  return isOnContractAtLeast(release, running);
}

// Going back a contract minor would take away commands the node's own build answers.
function isOnContractAtLeast(
  release: AgentVersionNumbers,
  running: AgentVersionNumbers,
): boolean {
  if (release.major !== running.major) {
    return release.major > running.major;
  }
  return release.minor >= running.minor;
}

/** By number, so 1.0.10 is newer than 1.0.9. */
export function isNewerAgentVersion(
  candidate: AgentVersionNumbers,
  running: AgentVersionNumbers,
): boolean {
  return compareAgentVersions(candidate, running) > 0;
}

export function compareAgentVersions(
  first: AgentVersionNumbers,
  second: AgentVersionNumbers,
): number {
  return (
    first.major - second.major ||
    first.minor - second.minor ||
    first.patch - second.patch
  );
}
