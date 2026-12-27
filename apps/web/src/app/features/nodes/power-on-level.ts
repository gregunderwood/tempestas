import type { GpioLevel } from '@tempestas/domain';

const FIRST_PULLED_DOWN_PIN = 9;

/** The Pi header pulls BCM 2–8 up and BCM 9–27 down at power-on, on every chip the agent runs on. */
export function findPowerOnLevel(pin: number): GpioLevel {
  return pin >= FIRST_PULLED_DOWN_PIN ? 0 : 1;
}
