import type { DeviceRole } from '../devices/device.model';
import type { EnvironmentName } from '../environment/environment.model';
import type { ReleaseStatus } from '../system/release-status.model';

/** A server that is up but has stopped evaluating rules reports `degraded`. */
export interface HealthReport {
  status: 'ok' | 'degraded';
  db: boolean;
  /** Names the environment, so a script or a phone shortcut can tell a virtual one from production. */
  environment: EnvironmentName;
  /** The deployed release this server runs; null when run from a checkout. */
  releaseId: string | null;
  /** From tools/describe-product-version.sh at deploy; null when run from a checkout. */
  productVersion: string | null;
  /** The hub–site contract this leader and its dashboard speak, as major.minor. */
  hubContract: string;
  /** Never part of the verdict: a mirror that cannot sync is not a greenhouse in trouble. Null until first read. */
  release: ReleaseStatus | null;
  uptimeSeconds: number;
  nodes: { total: number; online: number; pending: number };
  readings: { latestAt: string | null; ageSeconds: number | null };
  rules: {
    lastEvaluationAt: string | null;
    ageSeconds: number | null;
    staleRoles: DeviceRole[];
    rolesWithNoSensor: DeviceRole[];
  };
  /** Empty when the status is ok. */
  problems: string[];
}
