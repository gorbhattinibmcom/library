/** Runs in every test worker before the app is imported. */
const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  JWT_ACCESS_SECRET: 'integration-test-secret-integration-test-secret',
  PAYMENT_WEBHOOK_SECRET: 'integration-webhook-secret',
  THROTTLE_LIMIT: '100000',
  THROTTLE_AUTH_LIMIT: '100000',
  CORS_ORIGINS: 'http://localhost:3001',
  TAX_RATE: '0.10',
  SHIPPING_FLAT_CENTS: '500',
  FREE_SHIPPING_THRESHOLD_CENTS: '10000',
  STORE_CURRENCY: 'USD',
};
for (const [k, v] of Object.entries(defaults)) process.env[k] = process.env[k] ?? v;

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://bookstore:bookstore@localhost:5433/bookstore_test?schema=public';

// Integration tests TRUNCATE tables: never allow them to point at a non-test database.
if (!/test/i.test(new URL(process.env.DATABASE_URL).pathname)) {
  throw new Error(
    'Refusing to run integration tests: DATABASE_URL database name must contain "test"',
  );
}
