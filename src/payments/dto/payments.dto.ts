import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

export const WEBHOOK_EVENT_TYPES = ['payment.succeeded', 'payment.failed'] as const;

export class WebhookEventDto {
  @ApiProperty({ description: 'Unique per provider event; replays are ignored' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  eventId: string;

  @ApiProperty({ enum: WEBHOOK_EVENT_TYPES })
  @IsIn(WEBHOOK_EVENT_TYPES)
  type: (typeof WEBHOOK_EVENT_TYPES)[number];

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  providerRef: string;
}
