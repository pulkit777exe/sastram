import { prisma } from '@/lib/infrastructure/prisma';

// Fixture for test/e2e/smoke.spec.ts ("the known seeded public thread").
// Idempotent: safe to re-run. The smoke specs reference this slug directly,
// so it must exist with at least one visible message.
const TEST_EMAIL = process.env.E2E_TEST_EMAIL || 'test@sastram.dev';
const FIXTURE_SLUG = 'new-thread-9849b823-5fe6-4f1a-88e0-78178fd06a1d';

// E2E fixture seed: fail closed before any Prisma call unless DATABASE_URL
// points at a local *_test database. Never log the raw URL (may hold creds).
function assertLocalTestDatabase(): void {
  const fail = (reason: string): never => {
    console.error(`[seed-e2e-thread] Refusing to seed: ${reason}`);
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
  const user = await prisma.user.findUnique({ where: { email: TEST_EMAIL }, select: { id: true } });
  if (!user) {
    console.warn('[seed-e2e-thread] test user missing — run seed-test-user.ts first');
    return;
  }

  const thread = await prisma.thread.upsert({
    where: { slug: FIXTURE_SLUG },
    update: { deletedAt: null, visibility: 'PUBLIC', name: 'new thread' },
    create: {
      name: 'new thread',
      slug: FIXTURE_SLUG,
      description: 'E2E fixture thread for smoke tests',
      visibility: 'PUBLIC',
      createdBy: user.id,
      messageCount: 1,
    },
  });

  // Exactly one seed message — delete strays so counts stay deterministic.
  await prisma.message.deleteMany({ where: { threadId: thread.id } });
  await prisma.message.create({
    data: {
      content: 'Seed message for smoke tests',
      threadId: thread.id,
      senderId: user.id,
    },
  });
  await prisma.thread.update({ where: { id: thread.id }, data: { messageCount: 1 } });

  // Probe tag for the tag-manager flow in thread-edit.spec.ts.
  // Fixed valid cuid id so the attach action passes Zod validation.
  const probeTag = await prisma.threadTag.upsert({
    where: { slug: 'e2eprobe' },
    update: {},
    create: {
      id: 'ce2eprobe0000000000000001',
      name: 'e2eprobe',
      slug: 'e2eprobe',
      color: '#3736fc',
    },
  });
  // Attach to fixture thread so it appears in popular-tag suggestions (getPopularTags filters to tags on visible threads).
  await prisma.threadTagRelation.upsert({
    where: { threadId_tagId: { threadId: thread.id, tagId: probeTag.id } },
    update: {},
    create: { threadId: thread.id, tagId: probeTag.id },
  });

  console.log(`SEEDED THREAD: ${thread.id} ${FIXTURE_SLUG}`);
}

main()
  .catch((e) => {
    console.error('[seed-e2e-thread] failed', e);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
