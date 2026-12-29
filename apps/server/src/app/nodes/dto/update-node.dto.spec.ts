import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { DeviceRole } from '@tempestas/domain';
import { UpdateNodeDto } from './update-node.dto';

const ACKNOWLEDGEMENT = {
  zoneId: '7f3c2a10-5b6d-4e8f-9a1b-2c3d4e5f6a7b',
  roles: [DeviceRole.Heater],
};

function isAcceptedAcknowledgement(acknowledgement: unknown): boolean {
  const request = plainToInstance(UpdateNodeDto, {
    acknowledgedRolesLeftWithNoSensor: acknowledgement,
  });
  return validateSync(request).length === 0;
}

describe('UpdateNodeDto', () => {
  it('takes an acknowledgement of the roles left with no sensor', () => {
    expect(isAcceptedAcknowledgement(ACKNOWLEDGEMENT)).toBe(true);
  });

  it('refuses an acknowledgement sent as a list', () => {
    expect(isAcceptedAcknowledgement([ACKNOWLEDGEMENT])).toBe(false);
  });
});
