import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { purgeExpiredData } from '@/lib/services/data-retention';
import { SEARCH_CACHE_OWNER_EMAIL } from '@/modules/ai-search/types';

type Args = Record<string, unknown>;

const MODELS = ['session', 'verification', 'aiSearchResult', 'aiSearchSession', 'threadInvitation', 'notification'] as const;
type Model = (typeof MODELS)[number];

interface FakeState {
  batches: Map<Model, string[][]>;
  deleteErrors: Map<Model, unknown>;
  findManyCalls: Record<Model, Args[]>;
  deleteCalls: Record<Model, string[][]>;
}

let state: FakeState;
let restores: Array<() => void>;

function freshState(): FakeState {
  const findManyCalls = {} as Record<Model, Args[]>;
  const deleteCalls = {} as Record<Model, string[][]>;
  for (const m of MODELS) {
    findManyCalls[m] = [];
    deleteCalls[m] = [];
  }
  return { batches: new Map(), deleteErrors: new Map(), findManyCalls, deleteCalls };
}

function installFakes(): void {
  const overrides: Record<string, (...args: never[]) => unknown> = {};
  for (const model of MODELS) {
    overrides[`${model}.findMany`] = async (args: Args) => {
      state.findManyCalls[model].push(args);
      const queue = state.batches.get(model) ?? [];
      const batch = queue.shift() ?? [];
      return batch.map((id) => ({ id }));
    };
    const plural = model === 'threadInvitation' ? 'threadInvitation' : model;
    overrides[`${plural}.deleteMany`] = async (args: Args) => {
      const ids = ((args.where as Args).id as Args).in as string[];
      state.deleteCalls[model].push([...ids]);
      const err = state.deleteErrors.get(model);
      if (err) throw err;
      return { count: ids.length };
    };
  }
  restores.push(installFakePrisma(overrides));
}

const DAY = 24 * 60 * 60 * 1000;

describe('lib/services/data-retention purgeExpiredData', () => {
  beforeEach(() => {
    state = freshState();
    restores = [];
    installFakes();
  });

  afterEach(() => {
    while (restores.length) restores.pop()!();
  });

  it('returns all zeros and never deletes when nothing is expired', async () => {
    await expect(purgeExpiredData(new Date())).resolves.toEqual({
      sessions: 0,
      verifications: 0,
      aiSearchResults: 0,
      aiSearchSessions: 0,
      invitations: 0,
      readNotifications: 0,
    });
    for (const m of MODELS) expect(state.deleteCalls[m]).toHaveLength(0);
  });

  it('drains batches until an empty page and sums deleted counts', async () => {
    state.batches.set('session', [['s1', 's2'], ['s3']]);
    const result = await purgeExpiredData(new Date());
    expect(result.sessions).toBe(3);
    expect(state.deleteCalls.session).toEqual([['s1', 's2'], ['s3']]);
    // Two non-empty pages + the terminating empty page.
    expect(state.findManyCalls.session).toHaveLength(3);
  });

  it('stops draining a model whose delete fails, but keeps purging the rest', async () => {
    state.batches.set('verification', [['v1'], ['v2']]);
    state.deleteErrors.set('verification', new Error('delete boom'));
    state.batches.set('notification', [['n1']]);
    const result = await purgeExpiredData(new Date());
    expect(result.verifications).toBe(0);
    expect(state.deleteCalls.verification).toHaveLength(1);
    expect(result.readNotifications).toBe(1);
  });

  it('uses the documented cutoffs per model', async () => {
    const now = new Date('2026-06-15T12:00:00Z');
    await purgeExpiredData(now);

    const sessionWhere = state.findManyCalls.session[0]!.where as Args;
    expect(sessionWhere.expiresAt).toEqual({ lt: now });

    const resultWhere = state.findManyCalls.aiSearchResult[0]!.where as Args;
    expect(resultWhere.expiresAt).toEqual({ lt: now });
    expect(resultWhere.session).toEqual({ user: { email: SEARCH_CACHE_OWNER_EMAIL } });

    const aiSessionWhere = state.findManyCalls.aiSearchSession[0]!.where as Args;
    expect((aiSessionWhere.deletedAt as Args).lt).toEqual(new Date(now.getTime() - 30 * DAY));

    const invitationWhere = state.findManyCalls.threadInvitation[0]!.where as Args;
    expect((invitationWhere.expiresAt as Args).lt).toEqual(new Date(now.getTime() - 30 * DAY));

    const notificationWhere = state.findManyCalls.notification[0]!.where as Args;
    expect(notificationWhere.isRead).toBe(true);
    expect((notificationWhere.createdAt as Args).lt).toEqual(new Date(now.getTime() - 90 * DAY));

    for (const m of MODELS) {
      expect(state.findManyCalls[m][0]!.select).toEqual({ id: true });
      expect(state.findManyCalls[m][0]!.take).toBe(1000);
    }
  });
});
