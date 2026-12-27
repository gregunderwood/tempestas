import { Module } from '@nestjs/common';
import { BrokerLoginRequestService } from './broker-login-request.service';
import { BrokerLoginSettings } from './broker-login-settings';

@Module({
  providers: [BrokerLoginSettings, BrokerLoginRequestService],
  exports: [BrokerLoginRequestService],
})
export class BrokerLoginsModule {}
