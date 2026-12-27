import { IsString, Matches } from 'class-validator';
import type { UpgradeRequest } from '@tempestas/domain';
import { RELEASE_VERSION_PATTERN } from '@tempestas/system-upgrade';

export class UpgradeHubDto implements Pick<UpgradeRequest, 'release'> {
  @IsString()
  @Matches(RELEASE_VERSION_PATTERN, {
    message: 'release must be a release version, such as 0.6.0',
  })
  release!: string;
}
