import { execSync } from 'child_process';
import './setup-env';

/** Applies migrations to the test database once before all suites. */
export default async function globalSetup() {
  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: process.env });
}
