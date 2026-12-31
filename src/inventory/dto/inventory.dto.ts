import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';

const MAX_STOCK = 1_000_000;

/** Send exactly one of `set` (absolute level) or `delta` (relative change). */
export class AdjustStockDto {
  @ApiPropertyOptional({ minimum: 0, maximum: MAX_STOCK })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_STOCK)
  set?: number;

  @ApiPropertyOptional({ minimum: -MAX_STOCK, maximum: MAX_STOCK })
  @IsOptional()
  @IsInt()
  @Min(-MAX_STOCK)
  @Max(MAX_STOCK)
  delta?: number;
}

export class ListInventoryQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Only books with stock at or below this level' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxStock?: number;
}
