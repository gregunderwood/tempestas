/** What an upgrade moves and who installs it, in the words its progress is told in. */
export interface UpgradeSubject {
  /** The package whose version the page reports. */
  packageName: string;
  /** As it reads mid-sentence, such as `the server`. */
  app: string;
  installer: string;
  neverTakenReason: string;
}

const MACHINE_NEVER_TAKEN_REASON =
  'The upgrade unit never took the request, so nothing was installed. Check that tempestas-upgrade.path is running on this machine.';

export const LEADER_UPGRADE_SUBJECT: UpgradeSubject = {
  packageName: 'tempestas-server',
  app: 'the server',
  installer: 'the upgrade unit',
  neverTakenReason: MACHINE_NEVER_TAKEN_REASON,
};

export const PACKAGED_HUB_UPGRADE_SUBJECT: UpgradeSubject = {
  packageName: 'tempestas-hub',
  app: 'the hub',
  installer: 'the upgrade unit',
  neverTakenReason:
    'The upgrade unit has not said that it took the request. Check that tempestas-upgrade.path is running on this machine.',
};

export const CONTAINER_HUB_UPGRADE_SUBJECT: UpgradeSubject = {
  packageName: 'tempestas-hub',
  app: 'the hub',
  installer: 'the hub’s host',
  neverTakenReason:
    'The hub’s host has not said that it took the request. Check that nuwa’s release request watcher is running on it.',
};

/** For a subject's words at the start of a sentence. */
export function capitalise(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
