import { IsBoolean, IsOptional, IsString, Matches } from 'class-validator';
import type { UpgradeRequest } from '@tempestas/domain';
import { RELEASE_VERSION_PATTERN } from '@tempestas/system-upgrade';

export class UpgradeRequestDto implements UpgradeRequest {
  @IsString()
  @Matches(RELEASE_VERSION_PATTERN, {
    message: 'release must be a release version, such as 0.5.0 or 0.5.0-rc.1',
  })
  release!: string;

  @IsOptional()
  @IsBoolean()
  shouldUpgradeUnitFirst?: boolean;
}
