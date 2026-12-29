import {
  BoardBus,
  type BoardReport,
  type BootLevel,
  type FoundProbe,
  type RebootAnswer,
} from '@tempestas/domain';

const TEXT_LIMIT = 300;
const LIST_LIMIT = 64;
const BUSES = new Set<unknown>(Object.values(BoardBus));

type JsonObject = Record<string, unknown>;

/** Null for a node that reports no board. A part that cannot be read is left out rather than guessed. */
export function decodeBoardReport(raw: unknown): BoardReport | null {
  if (!isJsonObject(raw)) return null;
  const problem = readText(raw['problem']);
  const rebootAnswer = readRebootAnswer(raw['rebootAnswer']);
  return {
    model: readText(raw['model']),
    headerChip: readText(raw['headerChip']),
    headerPins: readList(raw['headerPins'], readPin),
    takesSettings: raw['takesSettings'] === true,
    takesReboot: raw['takesReboot'] === true,
    hostBootId: readText(raw['hostBootId']),
    isI2cOn: raw['isI2cOn'] === true,
    oneWirePin: readPin(raw['oneWirePin']),
    isI2cSetByHand: raw['isI2cSetByHand'] === true,
    oneWirePinSetByHand: readPin(raw['oneWirePinSetByHand']),
    bootLevels: readList(raw['bootLevels'], readBootLevel),
    nextBootLevels: readList(raw['nextBootLevels'], readBootLevel),
    bootLevelPinsSetByHand: readList(raw['bootLevelPinsSetByHand'], readPin),
    isRebootNeeded: raw['isRebootNeeded'] === true,
    missingBuses: readList(raw['missingBuses'], readBus),
    isWriting: raw['isWriting'] === true,
    ...(problem ? { problem } : {}),
    probes: readList(raw['probes'], readProbe),
    ...(rebootAnswer ? { rebootAnswer } : {}),
  };
}

function readList<Entry>(
  value: unknown,
  readEntry: (entry: unknown) => Entry | null,
): Entry[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, LIST_LIMIT)
    .map(readEntry)
    .filter((entry): entry is Entry => entry !== null);
}

function readText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0
    ? value.slice(0, TEXT_LIMIT)
    : null;
}

function readPin(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

function readBootLevel(value: unknown): BootLevel | null {
  if (!isJsonObject(value)) return null;
  const pin = readPin(value['pin']);
  const level = value['level'];
  if (pin === null || (level !== 0 && level !== 1)) return null;
  return { pin, level };
}

function readBus(value: unknown): BoardBus | null {
  return BUSES.has(value) ? (value as BoardBus) : null;
}

function readProbe(value: unknown): FoundProbe | null {
  if (!isJsonObject(value)) return null;
  const rom = readText(value['rom']);
  if (rom === null) return null;
  const temperature = value['temperatureC'];
  return {
    rom,
    temperatureC:
      typeof temperature === 'number' && Number.isFinite(temperature)
        ? temperature
        : null,
  };
}

function readRebootAnswer(value: unknown): RebootAnswer | null {
  if (!isJsonObject(value)) return null;
  const id = readText(value['id']);
  if (id === null || typeof value['accepted'] !== 'boolean') return null;
  const reason = readText(value['reason']);
  return { id, accepted: value['accepted'], ...(reason ? { reason } : {}) };
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
