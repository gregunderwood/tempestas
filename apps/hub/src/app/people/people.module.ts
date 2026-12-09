import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { PersonEntity } from './models';
import { OwnerBootstrap } from './owner-bootstrap';
import { PeopleController } from './people.controller';
import { PeopleService } from './people.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([PersonEntity]),
    forwardRef(() => AuthModule),
  ],
  controllers: [PeopleController],
  providers: [PeopleService, OwnerBootstrap],
  exports: [PeopleService],
})
export class PeopleModule {}
