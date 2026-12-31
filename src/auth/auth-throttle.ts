import { Throttle } from '@nestjs/throttler';

/** Stricter rate limit for credential endpoints. Values resolve lazily from env. */
export const AuthThrottle = () =>
  Throttle({
    default: {
      limit: () => Number(process.env.AUTH_THROTTLE_LIMIT ?? 10),
      ttl: () => Number(process.env.THROTTLE_TTL_MS ?? 60000),
    },
  });
