import { Global, Module, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Clock } from '../common/clock';
import { resolveControllerRole } from '../common/controller-role';
import { EnvironmentSetting } from '../common/environment-setting';
import {
  DEFAULT_FAKE_NODES,
  DEFAULT_STARTING_CLIMATE,
  DEFAULT_TICK_MS,
  FakeHardwareService,
} from './fake-hardware.service';
import { HardwareService } from './hardware.service';
import { MqttHardwareService } from './mqtt-hardware.service';

const DEFAULT_HARDWARE_DRIVER = 'fake';

type DriverFactory = (
  config: ConfigService,
  clock: Clock,
  environment: EnvironmentSetting,
) => HardwareService;

// Neither driver starts here: both wait for onApplicationBootstrap, after the registry subscribes.
const DRIVER_FACTORIES = new Map<string, DriverFactory>([
  [
    'fake',
    (config, clock) =>
      new FakeHardwareService(
        DEFAULT_FAKE_NODES,
        DEFAULT_TICK_MS,
        DEFAULT_STARTING_CLIMATE,
        clock,
        resolveControllerRole(config.get<string>('CONTROLLER_ROLE'), false),
      ),
  ],
  [
    'mqtt',
    (config, clock, environment) =>
      new MqttHardwareService(config, clock, environment),
  ],
]);

const hardwareProvider: Provider = {
  provide: HardwareService,
  inject: [ConfigService, Clock, EnvironmentSetting],
  useFactory: (
    config: ConfigService,
    clock: Clock,
    environment: EnvironmentSetting,
  ) => {
    const driver = config.get<string>(
      'HARDWARE_DRIVER',
      DEFAULT_HARDWARE_DRIVER,
    );
    const createDriver = DRIVER_FACTORIES.get(driver);
    if (!createDriver) {
      // Never fall back to a simulator on a controller that switches a burner.
      throw new Error(
        `HARDWARE_DRIVER="${driver}" is not a driver; use "fake" or "mqtt".`,
      );
    }
    return createDriver(config, clock, environment);
  },
};

@Global()
@Module({
  providers: [hardwareProvider],
  exports: [HardwareService],
})
export class HardwareModule {}
