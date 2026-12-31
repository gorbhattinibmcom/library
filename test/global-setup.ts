import { execSync } from 'child_process';

/** Applies migrations to the test database before any integration spec runs. */
export default async function globalSetup() {
  if (!process.env.DATABASE_URL) {
    throw new Error(
      'DATABASE_URL must point at a disposable Postgres database for integration tests',
    );
  }
  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: process.env });
}
