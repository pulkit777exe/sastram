import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/infrastructure/prisma';
import { installFakePrisma } from './support/fake-prisma';
import { rematerializeClaimSetDomain, voteClaimDomain } from '@/modules/threads/claim-set-service';

function withTx(tx: any, restore: () => void) {
  const client = prisma as any;
  const orig = client.$transaction;
  client.$transaction = async (cb: any) => cb(tx);
  return () => {
    client.$transaction = orig;
    restore();
  };
}

const noopRestore = () => {};

describe('voteClaimDomain (extracted vote transaction)', () => {
  it('creates a new vote and recomputes counts/status', async () => {
    let created: any = null;
    let updated: any = null;
    const tx = {
      $queryRaw: async () => [],
      claimVote: {
        findUnique: async () => null,
        create: async (args: any) => { created = args; return {}; },
        update: async () => ({}),
      },
      claim: {
        findFirst: async () => ({ confirmCount: 1, disputeCount: 0, message: { deletedAt: null } }),
        update: async (args: any) => {
          updated = args;
          return { id: 'c1', messageId: 'm1', position: 0, text: 'Claim', status: args.data.status, sourceLabel: null, sourceUrl: null, excerpt: null, confidence: null, confirmCount: args.data.confirmCount, disputeCount: args.data.disputeCount };
        },
      },
    };
    const restore = withTx(tx, noopRestore);
    try {
      const saved = await voteClaimDomain({ claimId: 'c1', userId: 'u1', type: 'CONFIRM' });
      expect(created.data).to.deep.equal({ claimId: 'c1', userId: 'u1', type: 'CONFIRM' });
      expect(updated.data).to.deep.equal({ confirmCount: 2, disputeCount: 0, status: 'CONFIRMED' });
      expect(saved.confirmCount).to.equal(2);
    } finally { restore(); }
  });

  it('switches an opposite vote with net count adjustment', async () => {
    let updated: any = null;
    const tx = {
      $queryRaw: async () => [],
      claimVote: {
        findUnique: async () => ({ type: 'DISPUTE' }),
        create: async () => ({}),
        update: async () => ({}),
      },
      claim: {
        findFirst: async () => ({ confirmCount: 1, disputeCount: 1, message: { deletedAt: null } }),
        update: async (args: any) => { updated = args; return { id: 'c1', ...args.data }; },
      },
    };
    const restore = withTx(tx, noopRestore);
    try {
      await voteClaimDomain({ claimId: 'c1', userId: 'u1', type: 'CONFIRM' });
      expect(updated.data).to.deep.equal({ confirmCount: 2, disputeCount: 0, status: 'CONFIRMED' });
    } finally { restore(); }
  });

  it('preserves the deleted-message guard inside the transaction', async () => {
    let wrote = false;
    const tx = {
      $queryRaw: async () => [],
      claimVote: {
        findUnique: async () => null,
        create: async () => { wrote = true; return {}; },
        update: async () => { wrote = true; return {}; },
      },
      claim: {
        findFirst: async () => ({ confirmCount: 0, disputeCount: 0, message: { deletedAt: new Date() } }),
        update: async () => { wrote = true; return {}; },
      },
    };
    const restore = withTx(tx, noopRestore);
    try {
      let err: any = null;
      try { await voteClaimDomain({ claimId: 'c1', userId: 'u1', type: 'CONFIRM' }); } catch (e) { err = e; }
      expect(err?.code).to.equal('NOT_FOUND');
      expect(wrote).to.equal(false);
    } finally { restore(); }
  });

  it('preserves the ACTIVE recheck (missing current claim -> NOT_FOUND)', async () => {
    const tx = {
      $queryRaw: async () => [],
      claimVote: { findUnique: async () => null, create: async () => ({}), update: async () => ({}) },
      claim: { findFirst: async () => null, update: async () => ({}) },
    };
    const restore = withTx(tx, noopRestore);
    try {
      let err: any = null;
      try { await voteClaimDomain({ claimId: 'c1', userId: 'u1', type: 'DISPUTE' }); } catch (e) { err = e; }
      expect(err?.code).to.equal('NOT_FOUND');
    } finally { restore(); }
  });
});

describe('rematerializeClaimSetDomain (extracted rematerialize)', () => {
  const evidence = [{ id: 'e1', sourceId: 's1', claim: 'A claim', excerpt: 'excerpt', confidence: 80 }];
  const sources = [{
    id: 's1', title: 'Example', url: 'https://example.com/a', domain: 'example.com',
    snippet: 'snip', text: 'body', tier: 2, confidence: 80, isOutdated: false,
    provider: 'exa', sourceLabel: 'Web', contentFetched: true,
  }];

  it('supersedes ACTIVE set, creates v+1, clears verifiedAt, records activity', async () => {
    const calls: any = {};
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => ({ id: 't1', slug: 'thread-slug', visibility: 'PUBLIC', verificationSessionId: 'sess1', messages: [{ id: 'm1' }] }),
      'aiSearchSession.findFirst': async () => ({ results: [{ id: 'r2', publicSourceOnly: true, evidence, sources }] }),
      'userActivity.create': async (args: any) => { calls.activity = args; return {}; },
    });
    const tx = {
      claimSet: {
        findFirst: async () => ({ id: 'cs1', version: 1, sourceResultId: 'r1' }),
        update: async (args: any) => { calls.superseded = args; return {}; },
        create: async (args: any) => { calls.createdSet = args; return { id: 'cs2', version: args.data.version }; },
      },
      claim: { createMany: async (args: any) => { calls.claims = args; return { count: args.data.length }; } },
      thread: { update: async (args: any) => { calls.threadUpdate = args; return {}; } },
    };
    const restore = withTx(tx, restorePrisma);
    try {
      const res = await rematerializeClaimSetDomain({ threadId: 't1', userId: 'u1' });
      expect(res).to.deep.equal({ claimSetId: 'cs2', version: 2, slug: 'thread-slug' });
      expect(calls.superseded.where).to.deep.equal({ id: 'cs1' });
      expect(calls.superseded.data.status).to.equal('SUPERSEDED');
      expect(calls.createdSet.data.version).to.equal(2);
      expect(calls.createdSet.data.status).to.equal('ACTIVE');
      expect(calls.createdSet.data.supersedesClaimSetId).to.equal('cs1');
      expect(calls.createdSet.data.sourceResultId).to.equal('r2');
      expect(calls.claims.data).to.have.length(1);
      expect(calls.claims.data[0]).to.include({ claimSetId: 'cs2', messageId: 'm1', text: 'A claim', confirmCount: 0, disputeCount: 0 });
      expect(calls.threadUpdate.data).to.deep.equal({ verifiedAt: null, verifiedBy: null });
      expect(calls.activity.data.type).to.equal('CLAIM_SET_REMATERIALIZED');
      expect(calls.activity.data.metadata).to.deep.equal({ claimSetVersion: 2, sourceResultId: 'r2' });
    } finally { restore(); }
  });

  it('conflicts when ACTIVE set already uses the latest result', async () => {
    const restorePrisma = installFakePrisma({
      'thread.findUnique': async () => ({ id: 't1', slug: 'thread-slug', visibility: 'PUBLIC', verificationSessionId: 'sess1', messages: [{ id: 'm1' }] }),
      'aiSearchSession.findFirst': async () => ({ results: [{ id: 'r2', publicSourceOnly: true, evidence, sources }] }),
    });
    let created = false;
    const tx = {
      claimSet: {
        findFirst: async () => ({ id: 'cs1', version: 1, sourceResultId: 'r2' }),
        update: async () => ({}),
        create: async () => { created = true; return { id: 'cs2', version: 2 }; },
      },
      claim: { createMany: async () => ({ count: 0 }) },
      thread: { update: async () => ({}) },
    };
    const restore = withTx(tx, restorePrisma);
    try {
      let err: any = null;
      try { await rematerializeClaimSetDomain({ threadId: 't1', userId: 'u1' }); } catch (e) { err = e; }
      expect(err?.code).to.equal('CONFLICT');
      expect(created).to.equal(false);
    } finally { restore(); }
  });
});
