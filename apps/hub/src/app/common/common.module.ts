import { Global, Module } from '@nestjs/common';
import { AccessRevocations } from './access-revocations';
import { Clock, SystemClock } from './clock';

@Global()
@Module({
  providers: [{ provide: Clock, useClass: SystemClock }, AccessRevocations],
  exports: [Clock, AccessRevocations],
})
export class CommonModule {}
