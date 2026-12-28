import { plainToInstance, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsString,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

export class EnvVars {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: string = 'development';

  @Type(() => Number)
  @IsInt()
  PORT: number = 3000;

  @IsString()
  LOG_LEVEL: string = 'info';

  @IsString()
  DATABASE_URL: string;

  @IsString()
  @MinLength(32)
  JWT_ACCESS_SECRET: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  JWT_ACCESS_TTL_SECONDS: number = 900;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  REFRESH_TOKEN_TTL_DAYS: number = 7;

  @IsString()
  CORS_ORIGINS: string = '';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  THROTTLE_LIMIT: number = 120;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  THROTTLE_AUTH_LIMIT: number = 10;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  TRUST_PROXY: number = 0;

  @IsString()
  @MinLength(3)
  STORE_CURRENCY: string = 'USD';

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  TAX_RATE: number = 0.08;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  SHIPPING_FLAT_CENTS: number = 599;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  FREE_SHIPPING_THRESHOLD_CENTS: number = 5000;

  @IsString()
  @MinLength(16)
  PAYMENT_WEBHOOK_SECRET: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: number = 300;
}

export function validateEnv(raw: Record<string, unknown>): EnvVars {
  const config = plainToInstance(EnvVars, raw, { enableImplicitConversion: true });
  const errors = validateSync(config, { skipMissingProperties: false });
  if (errors.length > 0) {
    const messages = errors.map(
      (e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`,
    );
    throw new Error(`Invalid environment configuration:\n${messages.join('\n')}`);
  }
  return config;
}
