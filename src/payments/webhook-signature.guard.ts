import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { unauthorized } from '../common/errors/app.exception';
import { verifySignature } from './webhook-signature';

/** Runs before body validation so unsigned payloads are rejected without being parsed further. */
@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const ok =
      Buffer.isBuffer(req.rawBody) &&
      verifySignature(
        req.headers['x-signature'],
        req.rawBody,
        this.config.getOrThrow<string>('PAYMENT_WEBHOOK_SECRET'),
        this.config.get<number>('PAYMENT_WEBHOOK_TOLERANCE_SECONDS', 300),
      );
    if (!ok) throw unauthorized('Invalid webhook signature');
    return true;
  }
}
