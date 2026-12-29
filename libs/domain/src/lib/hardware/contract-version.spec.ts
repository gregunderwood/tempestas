import type { NodeCapabilities } from '../nodes/node.model';
import {
  DEAD_MAN_CONTRACT,
  MQTT_CONTRACT_MINOR,
  isOnContract,
} from './mqtt-contract';

function capabilitiesOnMinor(contractMinor?: number): NodeCapabilities {
  return { contractVersion: 1, contractMinor, sensors: [], hasRtc: true };
}

describe('isOnContract', () => {
  it.each([undefined, 5, 6])(
    'is false on minor %s, which predates the dead-man',
    (minor) => {
      expect(isOnContract(capabilitiesOnMinor(minor), DEAD_MAN_CONTRACT)).toBe(
        false,
      );
    },
  );

  it.each([DEAD_MAN_CONTRACT.minor, MQTT_CONTRACT_MINOR + 1])(
    'is true on minor %s',
    (minor) => {
      expect(isOnContract(capabilitiesOnMinor(minor), DEAD_MAN_CONTRACT)).toBe(
        true,
      );
    },
  );
});
