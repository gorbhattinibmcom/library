import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { PayOrderDto, WebhookEventDto } from './dto/payments.dto';
import { PaymentsService } from './payments.service';
import { WebhookSignatureGuard } from './webhook-signature.guard';

@ApiTags('payments')
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @ApiBearerAuth()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @HttpCode(200)
  @Post('orders/:id/pay')
  pay(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: PayOrderDto,
  ) {
    return this.payments.pay(user.id, id, idempotencyKey, dto);
  }

  @Public()
  @ApiHeader({ name: 'X-Signature', required: true, description: 't=<unix>,v1=<hmac-sha256 hex>' })
  @UseGuards(WebhookSignatureGuard)
  @HttpCode(200)
  @Post('payments/webhook')
  webhook(@Body() event: WebhookEventDto) {
    return this.payments.handleWebhook(event);
  }
}
