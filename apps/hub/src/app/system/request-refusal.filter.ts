import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
} from '@nestjs/common';
import { RequestRefusal } from '@tempestas/machine-upgrade';
import type { ApiError } from '@tempestas/domain';
import type { Response } from 'express';

/** Answers a refused request with the refusal's own code, status and words. */
@Catch(RequestRefusal)
export class RequestRefusalFilter implements ExceptionFilter<RequestRefusal> {
  catch(refusal: RequestRefusal, host: ArgumentsHost): void {
    const answer: ApiError = { code: refusal.code, message: refusal.message };
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(refusal.httpStatus)
      .json(answer);
  }
}
