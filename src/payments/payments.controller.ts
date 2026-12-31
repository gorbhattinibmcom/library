import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { badRequest } from '../common/errors/app.exception';
import { WebhookEventDto } from './dto/payments.dto';
import { PaymentsService } from './payments.service';
import { WebhookSignatureGuard } from './webhook-signature.guard';

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

@ApiTags('payments')
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @ApiBearerAuth()
  @ApiHeader({ name: 'Idempotency-Key', description: '8-128 chars [A-Za-z0-9_-]' })
  @Post('orders/:id/pay')
  @ApiOperation({ summary: 'Start a (mock) payment for a pending order; idempotent per key' })
  async pay(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) orderId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!key || !KEY_PATTERN.test(key)) {
      throw badRequest(
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header of 8-128 characters (letters, digits, - or _)',
      );
    }
    const { payment, replayed } = await this.payments.pay(user.id, orderId, key);
    if (replayed) {
      res.status(200).setHeader('Idempotent-Replayed', 'true');
    }
    return payment;
  }

  @Public()
  @UseGuards(WebhookSignatureGuard)
  @HttpCode(200)
  @Post('payments/webhook')
  @ApiHeader({ name: 'X-Webhook-Signature', description: 'sha256=<hex HMAC of the raw body>' })
  @ApiOperation({ summary: 'Provider callback; signed with HMAC-SHA256' })
  webhook(@Body() event: WebhookEventDto) {
    return this.payments.handleWebhook(event);
  }
}
