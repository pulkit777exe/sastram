import { prisma } from '@/lib/infrastructure/prisma';
import { randomUUID } from 'crypto';
import { hashPassword } from 'better-auth/crypto';

const TEST_EMAIL = process.env.E2E_TEST_EMAIL || 'test@sastram.dev';
const TEST_PASSWORD = process.env.E2E_TEST_PASSWORD || 'TestPassword123!';
const TEST_NAME = process.env.E2E_TEST_NAME || 'E2E Test User';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

// This seed creates a live session token, so it must never run against a
// non-local or non-test database. Fail closed before any Prisma call and
// never log the raw DATABASE_URL (it may contain credentials).
function assertLocalTestDatabase(): void {
  const fail = (reason: string): never => {
    console.error(`[seed-test-user] Refusing to seed: ${reason}`);
    process.exit(1);
  };
  if (process.env.NODE_ENV === 'production') {
    fail('NODE_ENV=production is not allowed for this seed script.');
  }
  const raw = process.env.DATABASE_URL;
  if (!raw) fail('DATABASE_URL is not set.');
  let url: URL | null = null;
  try {
    url = new URL(raw as string);
  } catch {
    fail('DATABASE_URL is not a valid URL.');
  }
  const hostname = url?.hostname ?? '';
  const dbName = (url?.pathname ?? '').replace(/^\//, '').replace(/\/+$/, '');
  if (hostname !== 'localhost' && hostname !== '127.0.0.1') {
    fail(`DATABASE_URL hostname must be localhost or 127.0.0.1 (got '${hostname || 'empty'}').`);
  }
  if (!dbName.endsWith('_test')) {
    fail(`DATABASE_URL database name must end with '_test' (got '${dbName || 'empty'}').`);
  }
}

async function main() {
  assertLocalTestDatabase();
  const hashed = await hashPassword(TEST_PASSWORD);

  const user = await prisma.user.upsert({
    where: { email: TEST_EMAIL },
    update: {
      emailVerified: true,
      status: 'ACTIVE',
      role: 'USER',
      name: TEST_NAME,
    },
    create: {
      email: TEST_EMAIL,
      name: TEST_NAME,
      emailVerified: true,
      status: 'ACTIVE',
      role: 'USER',
      welcomeEmailSent: true,
    },
  });

  await prisma.account.upsert({
    where: { accountId: user.id },
    update: { password: hashed },
    create: {
      accountId: user.id,
      providerId: 'credential',
      userId: user.id,
      password: hashed,
    },
  });

  const token = randomUUID() + randomUUID().replace(/-/g, '');
  await prisma.session.upsert({
    where: { token },
    update: { expiresAt: new Date(Date.now() + THIRTY_DAYS_MS) },
    create: {
      token,
      userId: user.id,
      expiresAt: new Date(Date.now() + THIRTY_DAYS_MS),
      ipAddress: '127.0.0.1',
      userAgent: 'playwright-seed',
    },
  });

  // Log the user id/email only — never the live session token.
  console.log('SEEDED USER:', user.id, TEST_EMAIL);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
