import { ConfigService } from '@nestjs/config';
import { HubConfigError } from '../config/hub-config';
import { HubSystemSettings } from './hub-system-settings';

describe('HubSystemSettings', () => {
  it('upgrades through the machine’s own unit unless its host says otherwise', () => {
    expect(new HubSystemSettings(new ConfigService({})).upgrader).toBe(
      'tempestas-upgrade',
    );
    expect(
      new HubSystemSettings(new ConfigService({ HUB_UPGRADER: 'nuwa' }))
        .upgrader,
    ).toBe('nuwa');
  });

  it('refuses to start with an upgrader it does not know', () => {
    expect(
      () => new HubSystemSettings(new ConfigService({ HUB_UPGRADER: 'apt' })),
    ).toThrow(HubConfigError);
  });
});
