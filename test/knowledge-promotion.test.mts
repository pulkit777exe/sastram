import { describe, it, afterEach } from 'mocha';
import { expect } from 'chai';
import { installFakePrisma } from '@/test/support/fake-prisma';
import {
  KNOWLEDGE_PROMOTION_THRESHOLD,
  promoteThreadsToKnowledgePages,
} from '@/lib/services/knowledge-promotion';

describe('knowledge promotion', () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('distinguishes a database failure from an empty successful run', async () => {
    restore = installFakePrisma({
      'knowledgePage.updateMany': async () => ({ count: 0 }),
      'knowledgePage.findMany': async () => [],
      'thread.findMany': async () => { throw new Error('database unavailable'); },
    });

    const result = await promoteThreadsToKnowledgePages();
    expect(result).to.include({ candidates: 0, failed: 1, skipped: 0 });
  });

  it('promotes only public, live, verified, current threads with a real aiSummary', async () => {
    let candidateWhere: unknown;
    const upserts: unknown[] = [];

    restore = installFakePrisma({
      'knowledgePage.updateMany': async () => ({ count: 0 }),
      'knowledgePage.findMany': async () => [],
      'thread.findMany': async (args: { where: unknown }) => {
        candidateWhere = args.where;
        return [
          { id: 'thread-no-summary', aiSummary: '   ' },
          { id: 'thread-ready', aiSummary: 'A real synthesized answer.' },
        ];
      },
      'knowledgePage.findUnique': async () => null,
      'knowledgePage.upsert': async (args: unknown) => {
        upserts.push(args);
        return { id: 'page-ready' };
      },
    });

    const result = await promoteThreadsToKnowledgePages();

    expect(candidateWhere).to.deep.equal({
      visibility: 'PUBLIC',
      isOutdated: false,
      deletedAt: null,
      verifiedAt: { not: null },
      resolutionScore: { gt: KNOWLEDGE_PROMOTION_THRESHOLD },
      NOT: {
        messages: {
          some: {
            deletedAt: null,
            claims: { some: { status: { in: ['DISPUTED', 'CONTESTED'] }, OR: [{ claimSet: { status: 'ACTIVE' } }, { claimSetId: null }] } },
          },
        },
      },
    });
    expect(upserts).to.have.lengthOf(1);
    expect(upserts[0]).to.deep.equal({
      where: { threadId: 'thread-ready' },
      create: {
        threadId: 'thread-ready',
        synthesizedContent: 'A real synthesized answer.',
        version: 1,
        status: 'ACTIVE',
        demotedAt: null,
        demotedReason: null,
      },
      update: {
        synthesizedContent: 'A real synthesized answer.',
        status: 'ACTIVE',
        demotedAt: null,
        demotedReason: null,
        version: { increment: 1 },
      },
    });
    expect(result.created).to.equal(1);
    expect(result.skipped).to.equal(1);
  });

  it('never falls back to the thread name when aiSummary is missing', async () => {
    let upserted = false;

    restore = installFakePrisma({
      'knowledgePage.updateMany': async () => ({ count: 0 }),
      'knowledgePage.findMany': async () => [],
      'thread.findMany': async () => [{ id: 'thread-no-summary', aiSummary: null }],
      'knowledgePage.findUnique': async () => null,
      'knowledgePage.upsert': async () => {
        upserted = true;
        return { id: 'page' };
      },
    });

    const result = await promoteThreadsToKnowledgePages();

    expect(upserted).to.equal(false);
    expect(result.skipped).to.equal(1);
    expect(result.created).to.equal(0);
  });

  it('leaves an unchanged page alone and does not bump its version', async () => {
    let upserted = false;

    restore = installFakePrisma({
      'knowledgePage.updateMany': async () => ({ count: 0 }),
      'knowledgePage.findMany': async () => [],
      'thread.findMany': async () => [{ id: 'thread-ready', aiSummary: 'Same answer.' }],
      'knowledgePage.findUnique': async () => ({
        id: 'page-ready',
        synthesizedContent: 'Same answer.',
        version: 4,
        status: 'ACTIVE',
      }),
      'knowledgePage.upsert': async () => {
        upserted = true;
        return { id: 'page-ready' };
      },
    });

    const result = await promoteThreadsToKnowledgePages();

    expect(upserted).to.equal(false);
    expect(result.unchanged).to.equal(1);
    expect(result.updated).to.equal(0);
  });

  it('bumps the version when the synthesized content changes', async () => {
    const upserts: unknown[] = [];

    restore = installFakePrisma({
      'knowledgePage.updateMany': async () => ({ count: 0 }),
      'knowledgePage.findMany': async () => [],
      'thread.findMany': async () => [{ id: 'thread-ready', aiSummary: 'New answer.' }],
      'knowledgePage.findUnique': async () => ({
        id: 'page-ready',
        synthesizedContent: 'Old answer.',
        version: 4,
        status: 'ACTIVE',
      }),
      'knowledgePage.upsert': async (args: unknown) => {
        upserts.push(args);
        return { id: 'page-ready' };
      },
    });

    const result = await promoteThreadsToKnowledgePages();

    expect(result.updated).to.equal(1);
    expect(upserts[0]).to.deep.equal({
      where: { threadId: 'thread-ready' },
      create: {
        threadId: 'thread-ready',
        synthesizedContent: 'New answer.',
        version: 1,
        status: 'ACTIVE',
        demotedAt: null,
        demotedReason: null,
      },
      update: {
        synthesizedContent: 'New answer.',
        status: 'ACTIVE',
        demotedAt: null,
        demotedReason: null,
        version: { increment: 1 },
      },
    });
  });

  it('soft-demotes pages whose thread is private, deleted, outdated, or below threshold', async () => {
    let demoteArgs: unknown;

    restore = installFakePrisma({
      'knowledgePage.updateMany': async (args: unknown) => {
        demoteArgs = args;
        return { count: 3 };
      },
      'knowledgePage.findMany': async () => [],
      'thread.findMany': async () => [],
    });

    const result = await promoteThreadsToKnowledgePages();

    expect(result.demoted).to.equal(3);
    const args = demoteArgs as { where: unknown; data: Record<string, unknown> };
    expect(args.where).to.deep.equal({
      status: 'ACTIVE',
      thread: {
        OR: [
          { deletedAt: { not: null } },
          { visibility: { not: 'PUBLIC' } },
          { isOutdated: true },
          { verifiedAt: null },
          { resolutionScore: null },
          { resolutionScore: { lte: KNOWLEDGE_PROMOTION_THRESHOLD } },
          {
            messages: {
              some: {
                deletedAt: null,
                claims: { some: { status: { in: ['DISPUTED', 'CONTESTED'] }, OR: [{ claimSet: { status: 'ACTIVE' } }, { claimSetId: null }] } },
              },
            },
          },
        ],
      },
    });
    expect(args.data.status).to.equal('DEMOTED');
    expect(args.data.demotedReason).to.be.a('string');
    expect(args.data.demotedAt).to.be.instanceOf(Date);
  });

  it('soft-demotes active pages whose thread aiSummary is missing or blank after trimming', async () => {
    const updateManyCalls: Array<{ where: unknown; data: Record<string, unknown> }> = [];
    let activePagesWhere: unknown;

    restore = installFakePrisma({
      'knowledgePage.updateMany': async (args: { where: unknown; data: Record<string, unknown> }) => {
        updateManyCalls.push(args);
        if (updateManyCalls.length === 1) return { count: 0 };
        const ids = ((args.where as { id?: { in?: string[] } }).id?.in ?? []);
        return { count: ids.length };
      },
      'knowledgePage.findMany': async (args: { where: unknown }) => {
        activePagesWhere = args.where;
        return [
          { id: 'missing-summary', thread: { aiSummary: null } },
          { id: 'empty-summary', thread: { aiSummary: '' } },
          { id: 'space-summary', thread: { aiSummary: '   ' } },
          { id: 'trimmed-blank-summary', thread: { aiSummary: ' \n\t ' } },
          { id: 'real-summary', thread: { aiSummary: ' Real answer ' } },
        ];
      },
      'thread.findMany': async () => [],
    });

    const result = await promoteThreadsToKnowledgePages();

    expect(activePagesWhere).to.deep.equal({ status: 'ACTIVE' });
    expect(updateManyCalls).to.have.lengthOf(2);
    expect(updateManyCalls[1]!.where).to.deep.equal({
      id: { in: ['missing-summary', 'empty-summary', 'space-summary', 'trimmed-blank-summary'] },
      status: 'ACTIVE',
    });
    expect(updateManyCalls[1]!.data.status).to.equal('DEMOTED');
    expect(updateManyCalls[1]!.data.demotedReason).to.be.a('string');
    expect(updateManyCalls[1]!.data.demotedAt).to.be.instanceOf(Date);
    expect(result.demoted).to.equal(4);
  });

  it('reactivates an identical DEMOTED page without bumping version', async () => {
    const upserts: unknown[] = [];

    restore = installFakePrisma({
      'knowledgePage.updateMany': async () => ({ count: 0 }),
      'knowledgePage.findMany': async () => [],
      'thread.findMany': async () => [{ id: 'thread-ready', aiSummary: 'Same answer.' }],
      'knowledgePage.findUnique': async () => ({
        id: 'page-ready',
        synthesizedContent: 'Same answer.',
        version: 4,
        status: 'DEMOTED',
      }),
      'knowledgePage.upsert': async (args: unknown) => {
        upserts.push(args);
        return { id: 'page-ready' };
      },
    });

    const result = await promoteThreadsToKnowledgePages();

    expect(result.updated).to.equal(1);
    expect(result.unchanged).to.equal(0);
    expect(upserts[0]).to.deep.equal({
      where: { threadId: 'thread-ready' },
      create: {
        threadId: 'thread-ready',
        synthesizedContent: 'Same answer.',
        version: 1,
        status: 'ACTIVE',
        demotedAt: null,
        demotedReason: null,
      },
      update: {
        synthesizedContent: 'Same answer.',
        status: 'ACTIVE',
        demotedAt: null,
        demotedReason: null,
      },
    });
  });
});
