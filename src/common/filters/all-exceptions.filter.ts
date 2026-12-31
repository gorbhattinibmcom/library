import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { AppException } from '../errors/app.exception';

const STATUS_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'RATE_LIMITED',
};

interface ErrorBody {
  status: number;
  code: string;
  message: string;
  details: unknown;
}

/** Maps every thrown error to { error: { code, message, details } }. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const body = this.toBody(exception);
    if (body.status >= 500) this.logger.error(exception);
    res.status(body.status).json({
      error: { code: body.code, message: body.message, details: body.details },
    });
  }

  private toBody(exception: unknown): ErrorBody {
    if (exception instanceof AppException) {
      return {
        status: exception.getStatus(),
        code: exception.code,
        message: exception.message,
        details: exception.details,
      };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse() as any;
      // class-validator errors arrive as a 400 with a message array
      if (status === 400 && Array.isArray(response?.message)) {
        return {
          status,
          code: 'VALIDATION_FAILED',
          message: 'Request validation failed',
          details: response.message,
        };
      }
      return {
        status,
        code: STATUS_CODES[status] ?? 'ERROR',
        message: typeof response === 'string' ? response : (response?.message ?? exception.message),
        details: null,
      };
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        return {
          status: 409,
          code: 'CONFLICT',
          message: 'Resource already exists',
          details: { fields: (exception.meta as any)?.target ?? null },
        };
      }
      if (exception.code === 'P2025') {
        return { status: 404, code: 'NOT_FOUND', message: 'Resource not found', details: null };
      }
    }
    return {
      status: 500,
      code: 'INTERNAL',
      message: 'Internal server error',
      details: null,
    };
  }
}
