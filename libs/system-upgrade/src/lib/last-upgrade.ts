import type { UpgradeOutcome } from '@tempestas/domain';
import { isRefusedForOldUnit } from './upgrade-progress';
import {
  LEADER_UPGRADE_SUBJECT,
  capitalise,
  type UpgradeSubject,
} from './upgrade-subject';

export const OLD_UNIT_REFUSAL_WORDS =
  'The upgrade unit refused a release request: it is older than release requests, so nothing changed. Upgrade the unit first, then the release.';

/** The last upgrade the installer recorded, in the owner's words, with apt's or the installer's reason on its own. */
export interface LastUpgradeWords {
  headline: string;
  reason: string | null;
}

export function describeLastUpgrade(
  outcome: UpgradeOutcome,
  subject: UpgradeSubject = LEADER_UPGRADE_SUBJECT,
): LastUpgradeWords {
  if (isRefusedForOldUnit(outcome)) {
    return { headline: OLD_UNIT_REFUSAL_WORDS, reason: null };
  }
  const target = outcome.release ?? `${outcome.package} ${outcome.version}`;
  switch (outcome.state) {
    case 'installing':
      return { headline: `Installing ${target}.`, reason: null };
    case 'installed':
      return { headline: `Installed ${target}.`, reason: null };
    case 'refused':
      return {
        headline: `${capitalise(subject.installer)} refused ${target}:`,
        reason: outcome.reason,
      };
    case 'failed':
      return {
        headline: `Upgrading to ${target} failed:`,
        reason: outcome.reason,
      };
    case 'rolled-back':
      return {
        headline: `${target} did not come up, so ${subject.installer} put the release before it back:`,
        reason: outcome.reason,
      };
  }
}
