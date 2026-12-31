import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class CheckoutDto {
  @ApiProperty({ description: "One of the caller's saved addresses" })
  @IsUUID()
  addressId: string;
}
