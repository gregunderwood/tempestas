import { ApiErrorCode } from '@tempestas/domain';

export const HTTP_CONFLICT = 409;
export const HTTP_SERVICE_UNAVAILABLE = 503;

/** Why a request was not left, with the HTTP status an app answers it with. */
export class RequestRefusal extends Error {
  constructor(
    readonly code: ApiErrorCode,
    readonly httpStatus: number,
    message: string,
  ) {
    super(message);
  }
}

export function refuseUpgradeAsUnavailable(message: string): RequestRefusal {
  return new RequestRefusal(
    ApiErrorCode.UpgradeUnavailable,
    HTTP_SERVICE_UNAVAILABLE,
    message,
  );
}
