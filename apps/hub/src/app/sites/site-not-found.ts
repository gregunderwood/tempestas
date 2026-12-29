import { NotFoundException } from '@nestjs/common';
import { ApiErrorCode } from '@tempestas/domain';

export function siteNotFound(slug: string): NotFoundException {
  return new NotFoundException({
    code: ApiErrorCode.NotFound,
    message: `No site is called ${slug}`,
  });
}
