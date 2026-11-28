import { Pipe, type PipeTransform } from '@angular/core';

// Capitals on the energised state so it never relies on colour alone.
export const ENERGISED_RELAY_WORD = 'ON';
export const IDLE_RELAY_WORD = 'off';

export function describeRelayState(isOn: boolean): string {
  return isOn ? ENERGISED_RELAY_WORD : IDLE_RELAY_WORD;
}

@Pipe({ name: 'relayState' })
export class RelayStatePipe implements PipeTransform {
  transform(isOn: boolean): string {
    return describeRelayState(isOn);
  }
}
