import { HttpException, HttpStatus } from '@nestjs/common';

/** Domain/application error that carries a stable machine-readable code. */
export class AppException extends HttpException {
  constructor(
    status: HttpStatus,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super({ code, message, details }, status);
  }
}

export const notFound = (what: string) =>
  new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `${what} not found`);

export const conflict = (code: string, message: string, details?: unknown) =>
  new AppException(HttpStatus.CONFLICT, code, message, details);

export const badRequest = (code: string, message: string, details?: unknown) =>
  new AppException(HttpStatus.BAD_REQUEST, code, message, details);

export const forbidden = (message = 'Forbidden') =>
  new AppException(HttpStatus.FORBIDDEN, 'FORBIDDEN', message);

export const unauthorized = (message = 'Unauthorized') =>
  new AppException(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', message);
