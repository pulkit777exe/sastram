import { prisma } from '@/lib/infrastructure/prisma';
import { randomUUID } from 'crypto';
import { hashPassword } from 'better-auth/crypto';

const TEST_EMAIL = process.env.E2E_TEST_EMAIL || 'test@sastram.dev';
const TEST_PASSWORD = process.env.E2E_TEST_PASSWORD || 'TestPassword123!';
const TEST_NAME = process.env.E2E_TEST_NAME || 'E2E Test User';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

async function main() {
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
  const session = await prisma.session.upsert({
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

  console.log('SEEDED USER:', user.id, TEST_EMAIL);
  console.log('SEEDED SESSION_TOKEN:', session.token);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
