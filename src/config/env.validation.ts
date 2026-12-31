import { plainToInstance } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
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

  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  @IsIn(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  LOG_LEVEL: string = 'info';

  @IsString()
  @IsNotEmpty()
  DATABASE_URL: string;

  @IsString()
  @MinLength(32)
  JWT_ACCESS_SECRET: string;

  @IsString()
  @MinLength(32)
  JWT_REFRESH_SECRET: string;

  @IsInt()
  @Min(60)
  JWT_ACCESS_TTL_SECONDS: number = 900;

  @IsInt()
  @Min(1)
  JWT_REFRESH_TTL_DAYS: number = 7;

  @IsString()
  CORS_ORIGINS: string = '';

  @IsInt()
  @Min(1)
  THROTTLE_TTL_MS: number = 60000;

  @IsInt()
  @Min(1)
  THROTTLE_LIMIT: number = 100;

  @IsInt()
  @Min(1)
  AUTH_THROTTLE_LIMIT: number = 10;

  /** Reverse proxies in front of the API; 0 = none. Needed for per-client rate limits behind a proxy. */
  @IsInt()
  @Min(0)
  @Max(10)
  TRUST_PROXY_HOPS: number = 0;

  @IsNumber()
  @Min(0)
  @Max(1)
  TAX_RATE: number = 0.08;

  @IsInt()
  @Min(0)
  SHIPPING_FLAT_CENTS: number = 599;

  @IsInt()
  @Min(0)
  FREE_SHIPPING_OVER_CENTS: number = 5000;

  @IsString()
  @MinLength(32)
  PAYMENT_WEBHOOK_SECRET: string;
}

/** Validates process.env at boot; the app refuses to start on invalid config. */
export function validateEnv(config: Record<string, unknown>): EnvVars {
  const instance = plainToInstance(EnvVars, config, { enableImplicitConversion: true });
  const errors = validateSync(instance, { skipMissingProperties: false });
  if (errors.length > 0) {
    const messages = errors.map(
      (e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`,
    );
    throw new Error(`Invalid environment configuration -> ${messages.join('; ')}`);
  }
  return instance;
}
