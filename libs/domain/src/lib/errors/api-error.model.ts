export enum ApiErrorCode {
  DeviceAlreadyOn = 'DEVICE_ALREADY_ON',
  DeviceAlreadyOff = 'DEVICE_ALREADY_OFF',
  DeviceCooldown = 'DEVICE_COOLDOWN',
  NodeOffline = 'NODE_OFFLINE',
  /** The node drove the pin but read back something else, so state is unknown. */
  ReadbackMismatch = 'READBACK_MISMATCH',
  NodeNotAdmitted = 'NODE_NOT_ADMITTED',
  /** Deleting an admitted node would cascade away its reading history. */
  NodeNotDeletable = 'NODE_NOT_DELETABLE',
  PinNotAvailable = 'PIN_NOT_AVAILABLE',
  HardwareUnreachable = 'HARDWARE_UNREACHABLE',
  /** Not a fault: the operator is on a follower, and the fix is to promote it. */
  ControllerIsFollower = 'CONTROLLER_IS_FOLLOWER',
  /** The node's hello named another environment than this server's, so nothing is sent to it. */
  NodeFromAnotherEnvironment = 'NODE_FROM_ANOTHER_ENVIRONMENT',
  /** The node has not said hello as this server's environment since the server started, so it is sent no command yet. */
  NodeAwaitingHello = 'NODE_AWAITING_HELLO',
  /** The server has no address to give nodes for its release bundles. */
  UpdatesNotConfigured = 'UPDATES_NOT_CONFIGURED',
  UpdateNotAvailable = 'UPDATE_NOT_AVAILABLE',
  /** One node at a time, so a bad release cannot take out every node at once. */
  UpdateInProgress = 'UPDATE_IN_PROGRESS',
  /** What the server would send differs from what the operator confirmed, so it sends nothing. */
  ConfigurationChanged = 'CONFIGURATION_CHANGED',
  /** The node cannot be sent its configuration now, for the reason given. */
  ConfigurationNotSendable = 'CONFIGURATION_NOT_SENDABLE',
  /** The node takes no reboot from here, or is already carrying one out. */
  NodeNotRebootable = 'NODE_NOT_REBOOTABLE',
  ZoneSlugTaken = 'ZONE_SLUG_TAKEN',
  ZoneSlugInvalid = 'ZONE_SLUG_INVALID',
  TimezoneUnknown = 'TIMEZONE_UNKNOWN',
  /** The move would leave roles in the zone it leaves with no sensor, and the request did not acknowledge every one of them. */
  ZoneMoveLeavesRolesWithoutSensor = 'ZONE_MOVE_LEAVES_ROLES_WITHOUT_SENSOR',
  /** No reviewed rule template has that name. */
  RuleTemplateUnknown = 'RULE_TEMPLATE_UNKNOWN',
  /** The template would stop driving heat that is not confirmed on, so the zone keeps its rules; the details name each device. */
  HeatNotConfirmedOn = 'HEAT_NOT_CONFIRMED_ON',
  /** The hub has no live session for this request; sign in again. */
  NotSignedIn = 'NOT_SIGNED_IN',
  /** Only the hub's owner may do this. */
  OwnerOnly = 'OWNER_ONLY',
  PersonAlreadyInvited = 'PERSON_ALREADY_INVITED',
  /** No one the owner invited has that email. */
  PersonNotInvited = 'PERSON_NOT_INVITED',
  /** A site with that slug is already entered. */
  SiteAlreadyEntered = 'SITE_ALREADY_ENTERED',
  /** The person already holds a grant on that site. */
  SiteGrantExists = 'SITE_GRANT_EXISTS',
  /** The signed-in person holds no grant on that site. */
  SiteAccessDenied = 'SITE_ACCESS_DENIED',
  /** The hub could not reach a site's leader over the tailnet. */
  SiteUnreachable = 'SITE_UNREACHABLE',
  /** A viewer asked a site for something other than a look; the hub refused it before the leader saw it. */
  ViewerReadOnly = 'VIEWER_READ_ONLY',
  /** A change came from a page other than the hub's own, such as a site's subdomain. */
  ForeignOrigin = 'FOREIGN_ORIGIN',
  /** A Sync now already waits for the mirror to take it. */
  SyncAlreadyRequested = 'SYNC_ALREADY_REQUESTED',
  /** This machine has no mirror that takes a Sync now, or its server cannot reach the mirror's request folder; the message says which. */
  SyncNowUnavailable = 'SYNC_NOW_UNAVAILABLE',
  /** A release request already waits for the upgrade unit, or the unit is installing one. */
  UpgradeAlreadyRequested = 'UPGRADE_ALREADY_REQUESTED',
  /** A lights device is on, and an HPS lamp that drops out mid-upgrade needs about 15 minutes to restrike. */
  UpgradeBlockedByLights = 'UPGRADE_BLOCKED_BY_LIGHTS',
  /** The server cannot leave a request in the upgrade unit's folder; the message says why. */
  UpgradeUnavailable = 'UPGRADE_UNAVAILABLE',
  /** The machine's upgrade unit predates release requests, and the release asked for is not the one its source offers. */
  UpgradeUnitTooOld = 'UPGRADE_UNIT_TOO_OLD',
  /** The release asked for is not the newer one the source offers. */
  UpgradeNotOffered = 'UPGRADE_NOT_OFFERED',
  /** The hub release would lock out a site, or a site could not be asked; the message names each. */
  UpgradeBlockedBySites = 'UPGRADE_BLOCKED_BY_SITES',
  /** The leader's broker-login helper refused the request; the message gives its reason, and nothing changed. */
  BrokerLoginRefused = 'BROKER_LOGIN_REFUSED',
  /** This machine has no broker-login helper to ask, or it did not answer or failed; the message says which. */
  BrokerLoginUnavailable = 'BROKER_LOGIN_UNAVAILABLE',
  /** A machine of that kind cannot be added yet; the message says why. */
  MachineKindUnavailable = 'MACHINE_KIND_UNAVAILABLE',
  /** This leader's mirror does not serve the join command, so there is nothing to paste on a new machine. */
  JoinCommandNotServed = 'JOIN_COMMAND_NOT_SERVED',
  /** A node already has that name, and the request did not say the machine replaces it. */
  MachineNameTaken = 'MACHINE_NAME_TAKEN',
  /** The request says the machine replaces a node, and no node has that name. */
  NoNodeToReplace = 'NO_NODE_TO_REPLACE',
  /** That name is the leader's own machine, whose login only its install changes. */
  LeadersOwnMachine = 'LEADERS_OWN_MACHINE',
  /** A machine of that name was added and has not joined yet. */
  MachineAlreadyWaiting = 'MACHINE_ALREADY_WAITING',
  /** The code was never made, was used, was cancelled or has expired; the answer never says which. */
  JoinCodeRefused = 'JOIN_CODE_REFUSED',
  /** An offset that large points to a faulty sensor, not one out of calibration. */
  CalibrationBeyondLimit = 'CALIBRATION_BEYOND_LIMIT',
  ValidationFailed = 'VALIDATION_FAILED',
  NotFound = 'NOT_FOUND',
}

export interface ApiError {
  code: ApiErrorCode;
  message: string;
  details?: Record<string, unknown>;
}
