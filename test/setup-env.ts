// Defaults for values a test run does not supply; real secrets are never committed.
const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef0123',
  JWT_REFRESH_SECRET: 'test-refresh-secret-0123456789abcdef012',
  PAYMENT_WEBHOOK_SECRET: 'test-webhook-secret-0123456789abcdef01',
  THROTTLE_LIMIT: '100000',
  AUTH_THROTTLE_LIMIT: '100000',
};
for (const [k, v] of Object.entries(defaults)) process.env[k] ??= v;
