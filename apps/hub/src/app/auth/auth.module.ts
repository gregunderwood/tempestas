import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PeopleModule } from '../people/people.module';
import { AuthController } from './auth.controller';
import {
  RefreshTokenEntity,
  SessionEntity,
  SignInAttemptEntity,
} from './models';
import { OwnerGuard } from './owner.guard';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { SignedInGuard } from './signed-in.guard';
import { SignInAttemptsService } from './sign-in-attempts.service';
import { SignInService } from './sign-in.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      SignInAttemptEntity,
      SessionEntity,
      RefreshTokenEntity,
    ]),
    forwardRef(() => PeopleModule),
  ],
  controllers: [AuthController, SessionsController],
  providers: [
    SignInAttemptsService,
    SessionsService,
    SignInService,
    SignedInGuard,
    OwnerGuard,
  ],
  exports: [SessionsService, SignedInGuard, OwnerGuard],
})
export class AuthModule {}
