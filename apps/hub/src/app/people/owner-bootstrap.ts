import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import { PeopleService } from './people.service';

@Injectable()
export class OwnerBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly people: PeopleService,
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
  ) {}

  onApplicationBootstrap(): Promise<void> {
    return this.people.ensureOwner(this.config.ownerEmail);
  }
}
