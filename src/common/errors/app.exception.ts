import { HttpException } from '@nestjs/common';

/** Domain error carrying a stable machine-readable code for the error envelope. */
export class AppException extends HttpException {
  constructor(
    status: number,
    public readonly code: string,
    message: string,
    public readonly details: unknown = null,
  ) {
    super({ code, message, details }, status);
  }
}

export const notFound = (what: string) => new AppException(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code: string, message: string, details?: unknown) =>
  new AppException(409, code, message, details);
export const badRequest = (code: string, message: string, details?: unknown) =>
  new AppException(400, code, message, details);
export const forbidden = (message = 'Forbidden') => new AppException(403, 'FORBIDDEN', message);
export const unauthorized = (message = 'Unauthorized') =>
  new AppException(401, 'UNAUTHORIZED', message);
