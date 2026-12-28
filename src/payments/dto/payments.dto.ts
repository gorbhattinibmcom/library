import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { MOCK_PAYMENT_METHODS } from '../core/mock-payment.provider';

export class PayOrderDto {
  @ApiPropertyOptional({
    enum: MOCK_PAYMENT_METHODS,
    default: 'mock_async',
    description:
      'mock_async: confirmed later via webhook; mock_success: succeeds immediately; mock_decline: fails',
  })
  @IsOptional()
  @IsIn(MOCK_PAYMENT_METHODS)
  paymentMethod: string = 'mock_async';
}

export class WebhookDataDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  providerRef: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  failureReason?: string;
}

export class WebhookEventDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  id?: string;

  @ApiProperty({ enum: ['payment.succeeded', 'payment.failed'] })
  @IsIn(['payment.succeeded', 'payment.failed'])
  type: 'payment.succeeded' | 'payment.failed';

  @ApiProperty({ type: WebhookDataDto })
  @ValidateNested()
  @Type(() => WebhookDataDto)
  data: WebhookDataDto;
}
