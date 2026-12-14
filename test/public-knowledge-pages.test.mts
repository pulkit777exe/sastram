import { describe, it, afterEach } from 'mocha';
import { expect } from 'chai';
import { installFakePrisma } from '@/test/support/fake-prisma';

describe('public knowledge routes', () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('returns null for a non-public thread slug', async () => {
    let capturedWhere: unknown;
    restore = installFakePrisma({
      'thread.findFirst': async (args: { where: unknown }) => {
        capturedWhere = args.where;
        return null;
      },
    });
    const { getPublicThreadBySlug } = await import('@/lib/public-content/thread');
    const result = await getPublicThreadBySlug('private-thread');
    expect(result).to.equal(null);
    expect(capturedWhere).to.deep.include({ slug: 'private-thread', visibility: 'PUBLIC', deletedAt: null });
  });

  it('advertises a sitemap index containing all generated segment URLs', async () => {
    restore = installFakePrisma({
      'thread.count': async () => 1001,
      'knowledgePage.count': async () => 1,
    });
    const { default: robots } = await import('@/app/robots');
    const { GET } = await import('@/app/sitemap-index.xml/route');
    const result = await GET();
    expect(robots().sitemap).to.match(/\/sitemap-index\.xml$/);
    expect(result.headers.get('Content-Type')).to.include('application/xml');
    const xml = await result.text();
    for (const segment of ['static', 'threads-0', 'threads-1', 'knowledge-0']) {
      expect(xml).to.include(`/sitemap/${segment}.xml</loc>`);
    }
  });

  it('withholds a knowledge page whose stored synthesis is out of date', async () => {
    restore = installFakePrisma({
      'knowledgePage.findFirst': async () => ({
        synthesizedContent: 'An older approved summary',
        thread: { aiSummary: 'The currently approved summary' },
      }),
    });
    const { getPublicKnowledgeBySlug } = await import('@/lib/public-content/thread');
    expect(await getPublicKnowledgeBySlug('out-of-date-summary')).to.equal(null);
  });

  it('returns null for knowledge when thread is not an eligible public page', async () => {
    let capturedWhere: unknown;
    restore = installFakePrisma({
      'knowledgePage.findFirst': async (args: { where: unknown }) => {
        capturedWhere = args.where;
        return null;
      },
    });
    const { getPublicKnowledgeBySlug } = await import('@/lib/public-content/thread');
    const result = await getPublicKnowledgeBySlug('private-thread');
    expect(result).to.equal(null);
    expect(capturedWhere).to.deep.equal({
      status: 'ACTIVE',
      thread: {
        slug: 'private-thread',
        visibility: 'PUBLIC',
        deletedAt: null,
        isOutdated: false,
        verifiedAt: { not: null },
        resolutionScore: { gt: 85 },
        NOT: {
          messages: {
            some: {
              deletedAt: null,
              claims: { some: { status: { in: ['DISPUTED', 'CONTESTED'] }, OR: [{ claimSet: { status: 'ACTIVE' } }, { claimSetId: null }] } },
            },
          },
        },
      },
    });
  });

  it('marks low-quality unresolved or reported threads as noindex', async () => {
    const { shouldNoIndexThread } = await import('@/lib/public-content/thread');
    expect(
      shouldNoIndexThread(
        { verifiedAt: null, resolutionScore: 20, aiSummary: null, _count: { messages: 1 } },
        0
      )
    ).to.equal(true);
    expect(
      shouldNoIndexThread(
        { verifiedAt: null, resolutionScore: 90, aiSummary: 'summary', _count: { messages: 5 } },
        1
      )
    ).to.equal(true);
    expect(
      shouldNoIndexThread(
        { verifiedAt: new Date(), resolutionScore: 90, aiSummary: 'summary', _count: { messages: 5 } },
        0
      )
    ).to.equal(false);
  });

  it('counts distinct pending reporters and excludes null/system reporters', async () => {
    let capturedArgs: unknown;
    restore = installFakePrisma({
      'report.groupBy': async (args: unknown) => {
        capturedArgs = args;
        return [{ reporterId: 'user-1' }, { reporterId: 'user-2' }];
      },
    });
    const { getPendingDistinctReporterCount } = await import('@/lib/public-content/thread');
    const count = await getPendingDistinctReporterCount('thread-distinct-1');

    expect(count).to.equal(2);
    expect(capturedArgs).to.deep.equal({
      by: ['reporterId'],
      where: {
        status: 'PENDING',
        reporterId: { not: null },
        message: { threadId: 'thread-distinct-1' },
        reporter: { email: { notIn: ['system@sastram.com'] } },
      },
    });
  });

  it('does not escalate when the same reporter has multiple pending reports', async () => {
    restore = installFakePrisma({
      // groupBy by reporterId collapses same-reporter reports into one group.
      'report.groupBy': async () => [{ reporterId: 'user-1' }],
    });
    const { getPendingDistinctReporterCount, shouldSoftHidePublicThread } = await import(
      '@/lib/public-content/thread'
    );
    const count = await getPendingDistinctReporterCount('thread-same-reporter');

    expect(count).to.equal(1);
    expect(shouldSoftHidePublicThread(count)).to.equal(false);
  });

  it('escalates when two distinct reporters have pending reports', async () => {
    restore = installFakePrisma({
      'report.groupBy': async () => [{ reporterId: 'user-1' }, { reporterId: 'user-2' }],
    });
    const { getPendingDistinctReporterCount, shouldSoftHidePublicThread } = await import(
      '@/lib/public-content/thread'
    );
    const count = await getPendingDistinctReporterCount('thread-two-reporters');

    expect(count).to.equal(2);
    expect(shouldSoftHidePublicThread(count)).to.equal(true);
  });

  it('ignores resolved reports and excludes null reporters in batch counts', async () => {
    const { prisma } = await import('@/lib/infrastructure/prisma');
    const originalQueryRaw = (prisma as unknown as { $queryRaw: unknown }).$queryRaw;
    let capturedStrings: unknown;
    let capturedValues: unknown[] = [];
    (prisma as unknown as { $queryRaw: unknown }).$queryRaw = async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      capturedStrings = Array.from(strings);
      capturedValues = values;
      return [{ threadId: 'thread-batch-1', count: 2 }];
    };

    try {
      const { getPendingDistinctReporterCountsByThreadIds } = await import('@/lib/public-content/thread');
      const counts = await getPendingDistinctReporterCountsByThreadIds(['thread-batch-1', 'thread-batch-2']);

      expect(counts.get('thread-batch-1')).to.equal(2);
      expect(counts.get('thread-batch-2')).to.equal(undefined);
      const sql = (capturedStrings as string[]).join('?');
      expect(sql).to.include('COUNT(DISTINCT r."reporterId")');
      expect(sql).to.include("r.\"status\" = 'PENDING'");
      expect(sql).to.include('r."reporterId" IS NOT NULL');
      expect(capturedValues).to.have.length.greaterThan(0);
    } finally {
      (prisma as unknown as { $queryRaw: unknown }).$queryRaw = originalQueryRaw;
    }
  });
});
