import { randomUUID } from 'node:crypto';
import {
  HIGHEST_HEADER_PIN,
  LOWEST_HEADER_PIN,
  NO_BOARD_SETTINGS,
  isSameBoardSettings,
  type BoardReport,
  type BoardSettings,
  type BootLevel,
  type FoundProbe,
} from '@tempestas/domain';
import type { NodeConfigOrder } from './hardware.service';

const HEADER_PINS = Array.from(
  { length: HIGHEST_HEADER_PIN - LOWEST_HEADER_PIN + 1 },
  (_, index) => LOWEST_HEADER_PIN + index,
);

/** As in a pumphouse: a buried pipe, a tank and the air. */
export const FAKE_PROBES: readonly FoundProbe[] = [
  { rom: '28-0316a279d1ff', temperatureC: 4.31 },
  { rom: '28-0316a279e0a4', temperatureC: 11.62 },
  { rom: '28-0516a3b2c7ff', temperatureC: 19.06 },
];

interface BootSettings {
  buses: BoardSettings;
  levels: BootLevel[];
}

/** A simulated Pi's boot file and boots: what is written comes into force only at the next one. */
export class FakeBoard {
  private hostBootId = randomUUID();
  private written: BootSettings = { buses: NO_BOARD_SETTINGS, levels: [] };
  private running: BootSettings = this.written;
  private lastOrderId: string | null = null;

  write(order: NodeConfigOrder): void {
    if (!order.boardSettings) return;
    this.written = {
      buses: order.boardSettings,
      levels: order.lines.map((line) => ({
        pin: line.pin,
        level: line.failsafe,
      })),
    };
  }

  acceptReboot(orderId: string): void {
    this.lastOrderId = orderId;
  }

  startUp(): void {
    this.hostBootId = randomUUID();
    this.running = this.written;
  }

  describe(): BoardReport {
    return {
      model: 'Raspberry Pi 4 Model B Rev 1.5',
      headerChip: 'pinctrl-bcm2711',
      headerPins: HEADER_PINS,
      takesSettings: true,
      takesReboot: true,
      hostBootId: this.hostBootId,
      // Its simulated SCD4x was wired up before the web app could turn a bus on.
      isI2cOn: true,
      isI2cSetByHand: true,
      oneWirePin: this.running.buses.oneWirePin,
      oneWirePinSetByHand: null,
      bootLevels: this.running.levels,
      nextBootLevels: this.written.levels,
      bootLevelPinsSetByHand: [],
      isRebootNeeded: !this.isRunningWhatIsWritten(),
      missingBuses: [],
      isWriting: false,
      probes: this.findProbes(),
      ...(this.lastOrderId
        ? { rebootAnswer: { id: this.lastOrderId, accepted: true } }
        : {}),
    };
  }

  findProbes(): FoundProbe[] {
    return this.running.buses.oneWirePin === null ? [] : [...FAKE_PROBES];
  }

  private isRunningWhatIsWritten(): boolean {
    return (
      isSameBoardSettings(this.written.buses, this.running.buses) &&
      describeLevels(this.written.levels) ===
        describeLevels(this.running.levels)
    );
  }
}

function describeLevels(levels: readonly BootLevel[]): string {
  return [...levels]
    .sort((first, second) => first.pin - second.pin)
    .map(({ pin, level }) => `${pin}=${level}`)
    .join(',');
}
