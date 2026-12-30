import { HttpException } from '@nestjs/common';
import type { ApiError, ApiErrorCode } from '@tempestas/domain';

/** Null when the error carries no code of ours, such as a plain Error. */
export function readErrorCode(error: unknown): ApiErrorCode | null {
  return readApiError(error).code ?? null;
}

export function readErrorDetail(error: unknown, key: string): string | null {
  const detail = readApiError(error).details?.[key];
  return typeof detail === 'string' ? detail : null;
}

function readApiError(error: unknown): Partial<ApiError> {
  const body = error instanceof HttpException ? error.getResponse() : null;
  return typeof body === 'object' && body !== null ? body : {};
}
