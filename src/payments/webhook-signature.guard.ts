import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { unauthorized } from '../common/errors/app.exception';
import { EnvVars } from '../config/env.validation';
import { verifySignature } from './webhook-signature';

@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  constructor(private readonly config: ConfigService<EnvVars, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const ok = verifySignature(
      req.rawBody,
      req.headers['x-webhook-signature'],
      this.config.get('PAYMENT_WEBHOOK_SECRET', { infer: true }),
    );
    if (!ok) throw unauthorized('Invalid webhook signature');
    return true;
  }
}
