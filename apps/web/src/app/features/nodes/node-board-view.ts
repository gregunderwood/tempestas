import {
  BoardBus,
  NO_BOARD_SETTINGS,
  NodeKind,
  NodeRebootOutcome,
  isSameBoardSettings,
  type BoardReport,
  type BoardSettings,
  type BootLevel,
  type GpioLevel,
  type Node,
  type NodeConfigSensor,
  type NodeConfigurationLine,
  type NodeConfigurationSummary,
  type OrderedReboot,
} from '@tempestas/domain';
import { findPowerOnLevel } from './power-on-level';

const LEVEL_NAMES: Record<GpioLevel, string> = { 0: 'low', 1: 'high' };

const REBOOT_OUTCOME_LABELS: Record<NodeRebootOutcome, string> = {
  [NodeRebootOutcome.Ordered]: 'ordered',
  [NodeRebootOutcome.Rebooted]: 'done',
  [NodeRebootOutcome.Refused]: 'refused',
  [NodeRebootOutcome.NoAnswer]: 'no answer',
};

enum BootLevelStanding {
  InPlace = 'in-place',
  AtNextReboot = 'at-next-reboot',
  AtAnotherLevel = 'at-another-level',
  NotSet = 'not-set',
}

export interface ShownBootLevel {
  pin: number;
  deviceName: string;
  description: string;
  isInPlace: boolean;
}

export interface ShownProbe {
  rom: string;
  temperatureC: number | null;
  sensorId: string | null;
  isMissing: boolean;
}

/** Why a node has no board to show; null when it reported one. */
export function explainMissingBoard(node: Node): string | null {
  if (node.board) return null;
  if (node.kind !== NodeKind.RaspberryPi) {
    return 'I2C, 1-wire and boot levels are for a Raspberry Pi. This node sets its own pins as it starts.';
  }
  return 'This node’s agent does not say what its board has on. An agent from this release does.';
}

export function explainFixedSettings(board: BoardReport): string | null {
  if (board.takesSettings) return null;
  return 'Its boot settings are changed on the node itself: agent.toml configures it, or its agent was not installed from the tempestas package.';
}

export function describeI2c(
  board: BoardReport,
  summary: NodeConfigurationSummary,
): string {
  if (board.isI2cSetByHand) {
    return `${describeSwitch(board.isI2cOn)}, set by hand in config.txt`;
  }
  const chosen = summary.boardSettings?.isI2cOn ?? board.isI2cOn;
  if (chosen === board.isI2cOn) return describeSwitch(chosen);
  return `${describeSwitch(board.isI2cOn)} now; ${chosen ? 'on' : 'off'} ${describeWhen(board, summary)}`;
}

export function describeOneWire(
  board: BoardReport,
  summary: NodeConfigurationSummary,
): string {
  const running = describeOneWirePin(board.oneWirePin);
  if (board.oneWirePinSetByHand !== null) {
    return board.oneWirePin === null
      ? `Off, though config.txt turns it on by hand on BCM ${board.oneWirePinSetByHand}`
      : `${running}, set by hand in config.txt`;
  }
  const chosenPin = summary.boardSettings
    ? summary.boardSettings.oneWirePin
    : board.oneWirePin;
  if (chosenPin === board.oneWirePin) return running;
  return `${running} now; ${lowerFirst(describeOneWirePin(chosenPin))} ${describeWhen(board, summary)}`;
}

export function listBootLevels(
  board: BoardReport,
  lines: readonly NodeConfigurationLine[],
): ShownBootLevel[] {
  return lines.map((line) => ({
    pin: line.pin,
    deviceName: line.deviceName,
    description: describeBootLevel(board, line),
    isInPlace: findStanding(board, line) === BootLevelStanding.InPlace,
  }));
}

export function describeMissingBus(bus: BoardBus): string {
  return bus === BoardBus.I2c
    ? 'I2C is turned on in config.txt, but it has not started. See dmesg on the node.'
    : '1-wire is turned on in config.txt, but it has not started. See dmesg on the node.';
}

/** The found ones first, then any the sensor names that is not on the bus. */
export function listProbes(
  board: BoardReport,
  sensor: NodeConfigSensor,
): ShownProbe[] {
  const named = sensor.probes ?? [];
  const found = board.probes.map((probe) => ({
    ...probe,
    sensorId:
      named.find((namedProbe) => namedProbe.rom === probe.rom)?.sensorId ??
      null,
    isMissing: false,
  }));
  const missing = named
    .filter(
      (namedProbe) =>
        !board.probes.some((probe) => probe.rom === namedProbe.rom),
    )
    .map((namedProbe) => ({
      ...namedProbe,
      temperatureC: null,
      isMissing: true,
    }));
  return [...found, ...missing];
}

/** What each relay does while the board restarts, for the person about to restart it. */
export function describeRebootRisks(
  board: BoardReport,
  lines: readonly NodeConfigurationLine[],
): string[] {
  return lines.flatMap((line) => {
    const subject = `${line.deviceName} (BCM ${line.pin})`;
    switch (findStanding(board, line)) {
      case BootLevelStanding.InPlace:
        return [];
      case BootLevelStanding.AtNextReboot:
        return [
          `${subject}: its boot level is not in place yet, and this reboot brings it in.`,
        ];
      case BootLevelStanding.AtAnotherLevel:
        return [
          `${subject}: the Pi’s boot settings hold it at another level than its cut-off one until the agent starts.`,
        ];
      case BootLevelStanding.NotSet:
        return [
          `${subject}: its boot level is not in place, so nothing holds it off or on until the agent starts.`,
        ];
    }
  });
}

/** What a send changes in the boot file, for its confirmation. */
export function listBoardChanges(
  summary: NodeConfigurationSummary,
  board: BoardReport | null,
): string[] {
  const settings = summary.boardSettings;
  if (settings === null) return [];
  const sentBefore = summary.runningSend?.boardSettings ?? NO_BOARD_SETTINGS;
  return [
    ...describeBusChanges(sentBefore, settings),
    ...describeNewLevels(summary.lines, board),
    ...listDroppedBootLevels(summary.lines, board).map(describeDroppedLevel),
  ];
}

/** What the boot file still says differently from the page, on a node that can no longer write it. */
export function listStrandedLevelDifferences(
  summary: NodeConfigurationSummary,
): string[] {
  const { strandedBootLevels, lines } = summary;
  if (strandedBootLevels.length === 0) return [];
  const linePins = new Set(lines.map((line) => line.pin));
  return [
    ...lines.flatMap((line) =>
      describeStrandedLine(
        line,
        strandedBootLevels.find((held) => held.pin === line.pin),
      ),
    ),
    ...strandedBootLevels
      .filter((held) => !linePins.has(held.pin))
      .map(describeLevelWithNoDevice),
  ];
}

function describeStrandedLine(
  line: NodeConfigurationLine,
  held: BootLevel | undefined,
): string[] {
  const subject = `${line.deviceName} (BCM ${line.pin})`;
  if (!held) {
    return [`${subject}: nothing holds it while the Pi boots.`];
  }
  if (held.level === line.failsafe) return [];
  const heldLevel = `${subject}: held ${LEVEL_NAMES[held.level]} at every boot`;
  return [
    line.failsafe === null
      ? `${heldLevel}, and its cut-off choice is not made.`
      : `${heldLevel}, not ${LEVEL_NAMES[line.failsafe]}, its cut-off level.`,
  ];
}

function describeLevelWithNoDevice({ pin, level }: BootLevel): string {
  return `BCM ${pin}: still held ${LEVEL_NAMES[level]} at every boot, though no device here uses it now.`;
}

export function isBootLevelInPlace(
  board: BoardReport | null,
  line: NodeConfigurationLine,
): boolean {
  return (
    board !== null && findStanding(board, line) === BootLevelStanding.InPlace
  );
}

export function describeReboot(reboot: OrderedReboot): string {
  return `Last reboot from here: ${REBOOT_OUTCOME_LABELS[reboot.outcome]}`;
}

export function isRebooting(node: Node): boolean {
  return node.lastReboot?.outcome === NodeRebootOutcome.Ordered;
}

function describeBootLevel(
  board: BoardReport,
  line: NodeConfigurationLine,
): string {
  if (line.failsafe === null) return 'cut-off choice not made';
  const levelName = LEVEL_NAMES[line.failsafe];
  switch (findStanding(board, line)) {
    case BootLevelStanding.InPlace:
      return `held ${levelName} while the Pi boots`;
    case BootLevelStanding.AtNextReboot:
      return `held ${levelName} while the Pi boots, from the next reboot`;
    case BootLevelStanding.AtAnotherLevel:
      return `not held ${levelName} while the Pi boots, but at the other level`;
    case BootLevelStanding.NotSet:
      return 'not set, so nothing holds it while the Pi boots';
  }
}

function findStanding(
  board: BoardReport,
  line: NodeConfigurationLine,
): BootLevelStanding {
  if (!holdsLine(board.nextBootLevels, line)) {
    return board.nextBootLevels.some((held) => held.pin === line.pin)
      ? BootLevelStanding.AtAnotherLevel
      : BootLevelStanding.NotSet;
  }
  return holdsLine(board.bootLevels, line)
    ? BootLevelStanding.InPlace
    : BootLevelStanding.AtNextReboot;
}

function holdsLine(
  levels: readonly BootLevel[],
  line: NodeConfigurationLine,
): boolean {
  return levels.some(
    (held) => held.pin === line.pin && held.level === line.failsafe,
  );
}

function describeSwitch(isOn: boolean): string {
  return isOn ? 'On' : 'Off';
}

function describeOneWirePin(pin: number | null): string {
  return pin === null ? 'Off' : `On, BCM ${pin}`;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function describeWhen(
  board: BoardReport,
  summary: NodeConfigurationSummary,
): string {
  const isSent = isSameBoardSettings(
    summary.boardSettings,
    summary.runningSend?.boardSettings,
  );
  if (!isSent) return 'once sent and rebooted';
  return board.problem
    ? 'once its boot settings can be written'
    : 'after a reboot';
}

function describeBusChanges(
  before: BoardSettings,
  after: BoardSettings,
): string[] {
  return [
    ...(before.isI2cOn === after.isI2cOn
      ? []
      : [`Turns I2C ${after.isI2cOn ? 'on' : 'off'} from the next reboot.`]),
    ...(before.oneWirePin === after.oneWirePin
      ? []
      : [describeOneWireChange(after.oneWirePin)]),
  ];
}

function describeOneWireChange(pin: number | null): string {
  return pin === null
    ? 'Turns 1-wire off from the next reboot.'
    : `Turns 1-wire on from the next reboot, on BCM ${pin}.`;
}

function describeNewLevels(
  lines: readonly NodeConfigurationLine[],
  board: BoardReport | null,
): string[] {
  const newLevels = lines
    .filter((line) => !holdsLine(board?.nextBootLevels ?? [], line))
    .flatMap((line) =>
      line.failsafe === null
        ? []
        : [`BCM ${line.pin} ${LEVEL_NAMES[line.failsafe]}`],
    );
  if (newLevels.length === 0) return [];
  return [
    `Writes cut-off levels into the Pi’s boot settings: ${newLevels.join(', ')}. From the next reboot the Pi holds them from about a second after power-on.`,
  ];
}

function listDroppedBootLevels(
  lines: readonly NodeConfigurationLine[],
  board: BoardReport | null,
): number[] {
  const keptPins = new Set([
    ...lines.map((line) => line.pin),
    ...(board?.bootLevelPinsSetByHand ?? []),
  ]);
  return (board?.nextBootLevels ?? [])
    .map((held) => held.pin)
    .filter((pin) => !keptPins.has(pin));
}

function describeDroppedLevel(pin: number): string {
  return `Drops BCM ${pin}’s boot level at the next reboot${describePullDownRisk(pin)}.`;
}

function describePullDownRisk(pin: number): string {
  return findPowerOnLevel(pin) === 0
    ? ': the pin then rests low, so an active-low relay still wired to it may switch on'
    : ': the pin then rests high, so an active-high relay still wired to it may switch on';
}
