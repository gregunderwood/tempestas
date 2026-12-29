import { STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';
import { ApiErrorCode, type ApiError } from '@tempestas/domain';
import type { Request, Response } from 'express';

export const HTTP_FORBIDDEN = 403;
export const HTTP_NOT_FOUND = 404;
export const HTTP_BAD_GATEWAY = 502;
export const HTTP_SERVICE_UNAVAILABLE = 503;
const HTML_MEDIA_TYPE = 'text/html';
const NAVIGATE_MODE = 'navigate';

export const VIEWER_READ_ONLY: ApiError = {
  code: ApiErrorCode.ViewerReadOnly,
  message:
    'Through the hub a site can only be looked at; nothing there can be changed',
};

export const SITE_ACCESS_DENIED: ApiError = {
  code: ApiErrorCode.SiteAccessDenied,
  message: 'Open this site again from the hub',
};

export const UNKNOWN_SITE: ApiError = {
  code: ApiErrorCode.NotFound,
  message: 'No site is served at this address',
};

export const SITE_UNREACHABLE: ApiError = {
  code: ApiErrorCode.SiteUnreachable,
  message: "The hub could not reach this site's controller just now",
};

export const SITE_NOT_SERVED: ApiError = {
  code: ApiErrorCode.SiteUnreachable,
  message: 'The hub could not serve this site just now',
};

export function answerWithError(
  response: Response,
  status: number,
  error: ApiError,
): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.status(status).json(error);
}

/** A person opening a page gets a page back; the dashboard's own requests get the error. */
export function isPageNavigation(request: Request): boolean {
  return (
    request.get('sec-fetch-mode') === NAVIGATE_MODE ||
    (request.method === 'GET' &&
      (request.get('accept') ?? '').includes(HTML_MEDIA_TYPE))
  );
}

/** For a WebSocket upgrade, which has no Express response to answer with. */
export function closeWithStatus(socket: Duplex, status: number): void {
  if (socket.writable) {
    socket.write(
      `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  }
  socket.destroy();
}
