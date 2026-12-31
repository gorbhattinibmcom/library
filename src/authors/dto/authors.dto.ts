import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateAuthorDto {
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  bio?: string;
}

export class UpdateAuthorDto extends PartialType(CreateAuthorDto) {}

export class ListAuthorsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Case-insensitive name contains' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}
