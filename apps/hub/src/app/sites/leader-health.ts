import {
  formatHubContract,
  parseHubContract,
  UNNUMBERED_HUB_CONTRACT,
} from '@tempestas/domain';

/** What the hub keeps from a leader's health report. */
export interface LeaderHealthReading {
  productVersion: string | null;
  hubContract: string;
  availableRelease: string | null;
  reportsRelease: boolean;
}

// Debian version characters, and short: the leader's words end up on a page and in a table.
const VERSION_PATTERN = /^[0-9A-Za-z.+~:-]{1,64}$/;

type ReportFields = Record<string, unknown>;

/** Null when the body is not a health report this hub can read, which counts as not reaching the site. */
export function readLeaderHealth(body: unknown): LeaderHealthReading | null {
  if (!isObject(body)) {
    return null;
  }
  const hubContract = readHubContract(body);
  if (hubContract === null) {
    return null;
  }
  const availableVersion = readAvailableVersion(body['release']);
  return {
    productVersion: readVersion(body['productVersion']),
    hubContract,
    availableRelease: isNewerAvailable(body['release'])
      ? availableVersion
      : null,
    reportsRelease: availableVersion !== null,
  };
}

// A leader from before the contract was numbered says nothing, and serves 1.0.
function readHubContract(body: ReportFields): string | null {
  const reported = body['hubContract'];
  if (reported === undefined) {
    return formatHubContract(UNNUMBERED_HUB_CONTRACT);
  }
  const contract =
    typeof reported === 'string' ? parseHubContract(reported) : null;
  return contract ? formatHubContract(contract) : null;
}

function readAvailableVersion(release: unknown): string | null {
  if (!isObject(release) || !isObject(release['available'])) {
    return null;
  }
  return readVersion(release['available']['version']);
}

function isNewerAvailable(release: unknown): boolean {
  return isObject(release) && release['isNewerAvailable'] === true;
}

function readVersion(value: unknown): string | null {
  return typeof value === 'string' && VERSION_PATTERN.test(value)
    ? value
    : null;
}

function isObject(value: unknown): value is ReportFields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
