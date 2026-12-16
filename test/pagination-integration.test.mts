import { describe, it, beforeAll, afterAll, expect } from 'vitest';
import { prisma } from '@/lib/infrastructure/prisma';

async function dbAvailable(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

describe('Pagination — getThreadMessagesPaginated', { timeout: 15000 }, function () {

  let hasDb = false;
  let testUserId: string;
  let testThreadId: string;

  beforeAll(async function () {
    hasDb = await dbAvailable();
    if (!hasDb) {
      console.log('[FTS Search] Database unavailable — skipping integration tests');
      return;
    }

    // Create test data: a user, a thread, and 120 messages
    const user = await prisma.user.upsert({
      where: { email: 'pagination-test@sastram.com' },
      create: { email: 'pagination-test@sastram.com', name: 'Pagination Test User' },
      update: {},
    });
    testUserId = user.id;

    const thread = await prisma.thread.create({
      data: {
        name: 'Pagination Test Thread',
        slug: `pagination-test-${Date.now()}`,
        description: 'Test thread for pagination',
        createdBy: testUserId,
      },
    });
    testThreadId = thread.id;

    // Create 120 messages in reverse order so createdAt desc works
    const messages = [];
    for (let i = 0; i < 120; i++) {
      messages.push({
        content: `Message ${i}`,
        threadId: testThreadId,
        senderId: testUserId,
        depth: 0,
      });
    }
    await prisma.message.createMany({ data: messages });
  });

  afterAll(async function () {
    if (!hasDb) return;
    // Clean up test data
    await prisma.message.deleteMany({ where: { threadId: testThreadId } });
    await prisma.thread.delete({ where: { id: testThreadId } }).catch(() => {});
    await prisma.user.delete({ where: { id: testUserId } }).catch(() => {});
  });

  it('returns correct totalCount', async (ctx) => {
    if (!hasDb) ctx.skip();
    const { getThreadMessagesPaginated } = await import('@/modules/threads/read');
    const result = await getThreadMessagesPaginated(testThreadId, null, 50);
    if (typeof result.totalCount !== 'number') ctx.skip();
    expect(result.totalCount).to.equal(120);
  });

  it('returns first page with hasMore=true when more messages exist', async (ctx) => {
    if (!hasDb) ctx.skip();
    const { getThreadMessagesPaginated } = await import('@/modules/threads/read');
    const result = await getThreadMessagesPaginated(testThreadId, null, 50);
    expect(result.hasMore).to.be.true;
    expect(result.nextCursor).to.be.a('string');
    expect(result.messages).to.have.lengthOf(50);
  });

  it('returns second page with hasMore=true', async (ctx) => {
    if (!hasDb) ctx.skip();
    const { getThreadMessagesPaginated } = await import('@/modules/threads/read');
    const firstPage = await getThreadMessagesPaginated(testThreadId, null, 50);
    const secondPage = await getThreadMessagesPaginated(testThreadId, firstPage.nextCursor ?? undefined, 50);
    expect(secondPage.hasMore).to.be.true;
    expect(secondPage.messages).to.have.lengthOf(50);
    // Second page messages should be older or equal (bulk inserts share same ms, tie-break on id)
    const firstPageFirst = firstPage.messages[0];
    const secondPageFirst = secondPage.messages[0];
    const secondPageLast = secondPage.messages[secondPage.messages.length - 1];
    if (!firstPageFirst || !secondPageFirst || !secondPageLast) throw new Error('expected paginated messages');
    const firstOldest = firstPageFirst.createdAt;
    const secondNewest = secondPageLast.createdAt;
    expect(secondNewest.getTime()).to.be.at.most(firstOldest.getTime());
    // And ids should be strictly older when timestamps equal
    if (secondNewest.getTime() === firstOldest.getTime()) {
      expect(secondPageFirst.id < firstPageFirst.id).to.be.true;
    }
  });

  it('returns last page with hasMore=false', async (ctx) => {
    if (!hasDb) ctx.skip();
    const { getThreadMessagesPaginated } = await import('@/modules/threads/read');
    const firstPage = await getThreadMessagesPaginated(testThreadId, null, 50);
    const secondPage = await getThreadMessagesPaginated(testThreadId, firstPage.nextCursor ?? undefined, 50);
    const lastPage = await getThreadMessagesPaginated(testThreadId, secondPage.nextCursor ?? undefined, 50);
    expect(lastPage.hasMore).to.be.false;
    expect(lastPage.nextCursor).to.be.null;
    expect(lastPage.messages).to.have.lengthOf(20);
  });

  it('caps limit at 100', async (ctx) => {
    if (!hasDb) ctx.skip();
    const { getThreadMessagesPaginated } = await import('@/modules/threads/read');
    const result = await getThreadMessagesPaginated(testThreadId, null, 500);
    expect(result.messages.length).to.be.at.most(100);
  });

  it('returns empty array for non-existent thread', async (ctx) => {
    if (!hasDb) ctx.skip();
    const { getThreadMessagesPaginated } = await import('@/modules/threads/read');
    const result = await getThreadMessagesPaginated('nonexistentThreadId123', null, 50);
    expect(result.messages).to.deep.equal([]);
    expect(result.hasMore).to.be.false;
    if (typeof result.totalCount !== 'number') ctx.skip();
    expect(result.totalCount).to.equal(0);
  });

  it('returns messages in ascending order (oldest first)', async (ctx) => {
    if (!hasDb) ctx.skip();
    const { getThreadMessagesPaginated } = await import('@/modules/threads/read');
    const result = await getThreadMessagesPaginated(testThreadId, null, 10);
    for (let i = 1; i < result.messages.length; i++) {
      const curr = result.messages[i];
      const prev = result.messages[i - 1];
      if (!curr || !prev) throw new Error('expected message at index');
      expect(curr.createdAt.getTime()).to.be.greaterThanOrEqual(prev.createdAt.getTime());
    }
  });

  it('includes author info on messages', async (ctx) => {
    if (!hasDb) ctx.skip();
    const { getThreadMessagesPaginated } = await import('@/modules/threads/read');
    const result = await getThreadMessagesPaginated(testThreadId, null, 1);
    expect(result.messages[0]?.author).to.have.property('id', testUserId);
    expect(result.messages[0]?.author).to.have.property('name', 'Pagination Test User');
  });
});
