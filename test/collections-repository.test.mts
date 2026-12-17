import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/infrastructure/prisma';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { metadataHash } from '@/modules/collections/metadata-hash';
import {
  MAX_COLLECTION_METADATA_BYTES,
  addManyToCollection,
  addToCollection,
  createCollection,
  deleteCollection,
  findSavedCollectionIds,
  getCollection,
  getUserCollections,
  getUserCollectionsLight,
  removeFromCollection,
} from '@/modules/collections/repository';

type Args = Record<string, unknown>;

interface FakeState {
  collectionCreateError: unknown;
  collectionCreateResult: unknown;
  collectionFindManyResult: unknown;
  collectionFindFirstResult: unknown;
  collectionDeleteError: unknown;
  collectionDeleteResult: unknown;
  itemFindFirstResult: unknown;
  itemCreateError: unknown;
  itemCreateResult: unknown;
  itemFindManyRefRows: unknown[];
  itemFindManyMetaRows: unknown[];
  itemFindManyError: unknown;
  itemCreateManyCount: number | null;
  itemCreateManyError: unknown;
  itemDeleteError: unknown;
  itemDeleteResult: unknown;
  userRow: unknown;
  calls: {
    collectionCreate: Args[];
    collectionFindMany: Args[];
    collectionFindFirst: Args[];
    collectionDelete: Args[];
    itemFindFirst: Args[];
    itemCreate: Args[];
    itemFindMany: Args[];
    itemCreateMany: Args[];
    itemDelete: Args[];
    userFindUnique: Args[];
    transactions: number;
  };
}

function freshState(): FakeState {
  return {
    collectionCreateError: null,
    collectionCreateResult: { id: 'c1', userId: 'u1', title: 'Saved' },
    collectionFindManyResult: [{ id: 'c1' }],
    collectionFindFirstResult: { id: 'c1', items: [] },
    collectionDeleteError: null,
    collectionDeleteResult: { id: 'c1' },
    itemFindFirstResult: null,
    itemCreateError: null,
    itemCreateResult: { id: 'i1' },
    itemFindManyRefRows: [],
    itemFindManyMetaRows: [],
    itemFindManyError: null,
    itemCreateManyCount: null,
    itemCreateManyError: null,
    itemDeleteError: null,
    itemDeleteResult: { id: 'i1' },
    userRow: { email: 'user@example.com' },
    calls: {
      collectionCreate: [],
      collectionFindMany: [],
      collectionFindFirst: [],
      collectionDelete: [],
      itemFindFirst: [],
      itemCreate: [],
      itemFindMany: [],
      itemCreateMany: [],
      itemDelete: [],
      userFindUnique: [],
      transactions: 0,
    },
  };
}

let state: FakeState;
let restores: Array<() => void>;
const prismaError = (code: string) => Object.assign(new Error(`prisma ${code}`), { code });

function installFakes(): void {
  restores.push(
    installFakePrisma({
      'collection.create': async (args: Args) => {
        state.calls.collectionCreate.push(args);
        if (state.collectionCreateError) throw state.collectionCreateError;
        return state.collectionCreateResult;
      },
      'collection.findMany': async (args: Args) => {
        state.calls.collectionFindMany.push(args);
        return state.collectionFindManyResult;
      },
      'collection.findFirst': async (args: Args) => {
        state.calls.collectionFindFirst.push(args);
        return state.collectionFindFirstResult;
      },
      'collection.delete': async (args: Args) => {
        state.calls.collectionDelete.push(args);
        if (state.collectionDeleteError) throw state.collectionDeleteError;
        return state.collectionDeleteResult;
      },
      'collectionItem.findFirst': async (args: Args) => {
        state.calls.itemFindFirst.push(args);
        return state.itemFindFirstResult;
      },
      'collectionItem.create': async (args: Args) => {
        state.calls.itemCreate.push(args);
        if (state.itemCreateError) throw state.itemCreateError;
        return state.itemCreateResult;
      },
      'collectionItem.findMany': async (args: Args) => {
        state.calls.itemFindMany.push(args);
        if (state.itemFindManyError) throw state.itemFindManyError;
        const where = args.where as Args;
        return 'OR' in where ? state.itemFindManyRefRows : state.itemFindManyMetaRows;
      },
      'collectionItem.createMany': async (args: Args) => {
        state.calls.itemCreateMany.push(args);
        if (state.itemCreateManyError) throw state.itemCreateManyError;
        const data = args.data as unknown[];
        return { count: state.itemCreateManyCount ?? data.length };
      },
      'collectionItem.delete': async (args: Args) => {
        state.calls.itemDelete.push(args);
        if (state.itemDeleteError) throw state.itemDeleteError;
        return state.itemDeleteResult;
      },
      'user.findUnique': async (args: Args) => {
        state.calls.userFindUnique.push(args);
        return state.userRow;
      },
    })
  );

  const origTransaction = prisma.$transaction;
  (prisma as unknown as Record<string, unknown>).$transaction = async (arg: unknown) => {
    state.calls.transactions += 1;
    if (Array.isArray(arg)) return Promise.all(arg);
    throw new Error('unexpected non-array $transaction in collections test');
  };
  restores.push(() => {
    prisma.$transaction = origTransaction;
  });
}

describe('modules/collections/repository', () => {
  beforeEach(() => {
    state = freshState();
    restores = [];
    installFakes();
  });

  afterEach(() => {
    while (restores.length) restores.pop()!();
  });

  describe('createCollection', () => {
    it('creates with userId + title', async () => {
      await expect(createCollection('u1', 'Saved')).resolves.toEqual(state.collectionCreateResult);
      expect(state.calls.collectionCreate).toEqual([{ data: { userId: 'u1', title: 'Saved' } }]);
    });

    it('maps P2003 (missing user) to a 404 AppError', async () => {
      state.collectionCreateError = prismaError('P2003');
      await expect(createCollection('ghost', 'Saved')).rejects.toMatchObject({
        code: 'NOT_FOUND',
        statusCode: 404,
      });
    });

    it('rethrows other errors unchanged', async () => {
      const err = new Error('db down');
      state.collectionCreateError = err;
      await expect(createCollection('u1', 'Saved')).rejects.toBe(err);
    });
  });

  describe('list queries', () => {
    it('getUserCollections orders by updatedAt desc with item counts', async () => {
      await getUserCollections('u1');
      expect(state.calls.collectionFindMany[0]).toEqual({
        where: { userId: 'u1' },
        include: { _count: { select: { items: true } } },
        orderBy: { updatedAt: 'desc' },
      });
    });

    it('getUserCollectionsLight selects only id/title/updatedAt', async () => {
      await getUserCollectionsLight('u1');
      expect(state.calls.collectionFindMany[0]).toEqual({
        where: { userId: 'u1' },
        select: { id: true, title: true, updatedAt: true },
        orderBy: { updatedAt: 'desc' },
      });
    });
  });

  describe('getCollection', () => {
    it('applies an empty visibility filter for moderator viewers and paginates items', async () => {
      await getCollection('c1', 'mod1', { take: 5, skip: 10, viewerRole: 'ADMIN' });
      const args = state.calls.collectionFindFirst[0]!;
      expect(args.where).toEqual({ id: 'c1', userId: 'mod1' });
      const items = (args.include as Args).items as Args;
      expect(items.take).toBe(5);
      expect(items.skip).toBe(10);
      const andClause = (items.where as { AND: Args[] }).AND;
      const threadOr = (andClause[0]!.OR as Args[])[1]!.thread as Args;
      expect((threadOr.is as Args).deletedAt).toBeNull();
      expect(state.calls.userFindUnique).toHaveLength(0);
    });

    it('omits take/skip when not requested and embeds the user visibility filter otherwise', async () => {
      await getCollection('c1', 'u1');
      const args = state.calls.collectionFindFirst[0]!;
      const items = (args.include as Args).items as Args;
      expect(items).not.toHaveProperty('take');
      expect(items).not.toHaveProperty('skip');
      // Default role path resolved the viewer email through the user store.
      expect(state.calls.userFindUnique).toHaveLength(1);
      const andClause = (items.where as { AND: Args[] }).AND;
      const threadIs = ((andClause[0]!.OR as Args[])[1]!.thread as Args).is as Args;
      expect(threadIs.OR).toBeDefined();
    });

    it('returns null when the collection is not found for the user', async () => {
      state.collectionFindFirstResult = null;
      await expect(getCollection('nope', 'u1', { viewerRole: 'MODERATOR' })).resolves.toBeNull();
    });
  });

  describe('addToCollection', () => {
    it('rejects an empty payload', async () => {
      await expect(addToCollection('c1')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });
      expect(state.calls.itemCreate).toHaveLength(0);
    });

    it('rejects circular (unserializable) metadata', async () => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      await expect(addToCollection('c1', undefined, undefined, undefined, circular)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
      });
    });

    it('rejects metadata exceeding the byte cap', async () => {
      const big = 'x'.repeat(MAX_COLLECTION_METADATA_BYTES + 1);
      await expect(addToCollection('c1', undefined, undefined, undefined, big)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
      });
    });

    it('rejects metadata with an unknown strict type', async () => {
      await expect(
        addToCollection('c1', undefined, undefined, undefined, { type: 'bogus' })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });
      expect(state.calls.itemCreate).toHaveLength(0);
    });

    it('conflicts (409) when identical metadata-only payload already exists', async () => {
      state.itemFindFirstResult = { id: 'existing' };
      const metadata = { type: 'summary', content: 'hi' };
      await expect(addToCollection('c1', undefined, undefined, undefined, metadata)).rejects.toMatchObject({
        code: 'CONFLICT',
        statusCode: 409,
      });
      expect(state.calls.itemCreate).toHaveLength(0);
    });

    it('creates a ref item with null ids/hash when no metadata is given', async () => {
      await expect(addToCollection('c1', 't1')).resolves.toEqual(state.itemCreateResult);
      expect(state.calls.itemCreate[0]).toEqual({
        data: {
          collectionId: 'c1',
          threadId: 't1',
          sessionId: null,
          messageId: null,
          metadata: undefined,
          metadataHash: null,
        },
      });
    });

    it('creates a metadata-only item carrying the dual-written hash', async () => {
      const metadata = { type: 'graph', nodes: [] };
      await addToCollection('c1', undefined, undefined, undefined, metadata);
      const data = (state.calls.itemCreate[0]!.data as Args);
      expect(data.metadataHash).toBe(metadataHash(metadata));
      expect(data.metadata).toEqual(metadata);
    });

    it('maps P2002/P2003/P2025 and rethrows anything else', async () => {
      state.itemCreateError = prismaError('P2002');
      await expect(addToCollection('c1', 't1')).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
      state.itemCreateError = prismaError('P2003');
      await expect(addToCollection('c1', 't1')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
      state.itemCreateError = prismaError('P2025');
      await expect(addToCollection('c1', 't1')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
      const err = new Error('other');
      state.itemCreateError = err;
      await expect(addToCollection('c1', 't1')).rejects.toBe(err);
    });
  });

  describe('addManyToCollection', () => {
    it('no-ops on an empty batch', async () => {
      await expect(addManyToCollection('c1', [])).resolves.toEqual({ saved: 0, skipped: [], failed: [] });
      expect(state.calls.transactions).toBe(0);
    });

    it('rejects the whole batch on invalid strict metadata before any query', async () => {
      await expect(
        addManyToCollection('c1', [{ threadId: 't1' }, { metadata: { type: 'nope' } }])
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });
      expect(state.calls.itemFindMany).toHaveLength(0);
    });

    it('skips refs already saved and in-batch duplicates, inserting the rest in one transaction', async () => {
      state.itemFindManyRefRows = [{ threadId: 'taken', sessionId: null, messageId: null }];
      const result = await addManyToCollection('c1', [
        { threadId: 'taken' },
        { threadId: 'fresh' },
        { threadId: 'fresh' },
        { sessionId: 's1' },
      ]);
      expect(result.saved).toBe(2);
      expect(result.skipped).toEqual([{ threadId: 'taken' }, { threadId: 'fresh' }]);
      expect(result.failed).toEqual([]);
      expect(state.calls.transactions).toBe(1);
      const createMany = state.calls.itemCreateMany[0]!;
      expect(createMany.skipDuplicates).toBe(true);
      expect(createMany.data).toEqual([
        { collectionId: 'c1', threadId: 'fresh', sessionId: null, messageId: null, metadata: Prisma.DbNull, metadataHash: null },
        { collectionId: 'c1', threadId: null, sessionId: 's1', messageId: null, metadata: Prisma.DbNull, metadataHash: null },
      ]);
    });

    it('skips metadata-only duplicates by hash and by legacy Json-equals fallback', async () => {
      const hashed = { type: 'summary', content: 'hashed' };
      const legacy = { type: 'canvas', leftName: 'A', rightName: 'B' };
      state.itemFindManyMetaRows = [
        { metadataHash: metadataHash(hashed), metadata: hashed },
        { metadataHash: null, metadata: legacy },
      ];
      // Same payload with different key order must still hit the legacy fallback.
      const legacyReordered = { rightName: 'B', leftName: 'A', type: 'canvas' };
      const result = await addManyToCollection('c1', [
        { metadata: hashed },
        { metadata: legacyReordered },
        { metadata: { type: 'summary', content: 'brand new' } },
      ]);
      expect(result.saved).toBe(1);
      expect(result.skipped).toHaveLength(2);
      const data = (state.calls.itemCreateMany[0]!.data as Args[])[0]!;
      expect(data.metadataHash).toBe(metadataHash({ type: 'summary', content: 'brand new' }));
    });

    it('passes ref+metadata duplicates to createMany skipDuplicates (the DB unique absorbs them)', async () => {
      // The in-memory dedupe only applies the hash check to metadata-only
      // payloads; ref+metadata rows rely on the (collectionId, metadataHash)
      // unique + skipDuplicates, so both rows reach createMany and the
      // database-reported count (1) is what surfaces as `saved`.
      const metadata = { type: 'summary', content: 'same' };
      state.itemCreateManyCount = 1;
      const result = await addManyToCollection('c1', [
        { threadId: 't1', metadata },
        { threadId: 't2', metadata },
      ]);
      expect(result.saved).toBe(1);
      expect(result.skipped).toEqual([]);
      const data = state.calls.itemCreateMany[0]!.data as Args[];
      expect(data).toHaveLength(2);
      expect(data[0]!.metadataHash).toBe(metadataHash(metadata));
    });

    it('skips everything (no transaction) when all payloads are duplicates', async () => {
      state.itemFindManyRefRows = [{ threadId: null, sessionId: null, messageId: 'm1' }];
      const result = await addManyToCollection('c1', [{ messageId: 'm1' }]);
      expect(result).toEqual({ saved: 0, skipped: [{ messageId: 'm1' }], failed: [] });
      expect(state.calls.transactions).toBe(0);
      expect(state.calls.itemCreateMany).toHaveLength(0);
    });

    it('propagates a createMany failure (all-or-nothing contract)', async () => {
      const err = prismaError('P2003');
      state.itemCreateManyError = err;
      await expect(addManyToCollection('c1', [{ threadId: 't1' }])).rejects.toBe(err);
    });
  });

  describe('removeFromCollection', () => {
    it('deletes by id + collectionId', async () => {
      await expect(removeFromCollection({ id: 'i1', collectionId: 'c1' })).resolves.toEqual(state.itemDeleteResult);
      expect(state.calls.itemDelete).toEqual([{ where: { id: 'i1', collectionId: 'c1' } }]);
    });

    it('maps P2025/P2003 to 404 and rethrows others', async () => {
      state.itemDeleteError = prismaError('P2025');
      await expect(removeFromCollection({ id: 'i1', collectionId: 'c1' })).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
      state.itemDeleteError = prismaError('P2003');
      await expect(removeFromCollection({ id: 'i1', collectionId: 'c1' })).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
      const err = new Error('other');
      state.itemDeleteError = err;
      await expect(removeFromCollection({ id: 'i1', collectionId: 'c1' })).rejects.toBe(err);
    });
  });

  describe('findSavedCollectionIds', () => {
    it('returns [] for an empty payload without querying', async () => {
      await expect(findSavedCollectionIds({}, 'u1')).resolves.toEqual([]);
      expect(state.calls.itemFindMany).toHaveLength(0);
    });

    it('dedupes collection ids for a thread ref', async () => {
      state.itemFindManyRefRows = [
        { collectionId: 'c1' },
        { collectionId: 'c1' },
        { collectionId: 'c2' },
      ];
      await expect(findSavedCollectionIds({ threadId: 't1' }, 'u1')).resolves.toEqual(['c1', 'c2']);
      const where = state.calls.itemFindMany[0]!.where as Args;
      expect(where.collection).toEqual({ userId: 'u1' });
      expect(where.OR).toEqual([{ threadId: 't1' }]);
    });

    it('builds hash-first + Json-equals clauses for metadata payloads', async () => {
      state.itemFindManyRefRows = [{ collectionId: 'c9' }];
      const metadata = { type: 'summary', content: 'hi' };
      await findSavedCollectionIds({ metadata }, 'u1');
      const where = state.calls.itemFindMany[0]!.where as Args;
      expect(where.OR).toEqual([
        { metadataHash: metadataHash(metadata) },
        { metadata: { equals: metadata } },
      ]);
    });

    it('returns [] when the OR clause comes out empty (no query)', async () => {
      await expect(findSavedCollectionIds({ threadId: undefined }, 'u1')).resolves.toEqual([]);
      expect(state.calls.itemFindMany).toHaveLength(0);
    });
  });

  describe('deleteCollection', () => {
    it('404s when the collection is not owned by the user', async () => {
      state.collectionFindFirstResult = null;
      await expect(deleteCollection('c1', 'u2')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
      expect(state.calls.collectionDelete).toHaveLength(0);
    });

    it('deletes an owned collection', async () => {
      await expect(deleteCollection('c1', 'u1')).resolves.toEqual(state.collectionDeleteResult);
      expect(state.calls.collectionFindFirst[0]).toEqual({ where: { id: 'c1', userId: 'u1' }, select: { id: true } });
      expect(state.calls.collectionDelete).toEqual([{ where: { id: 'c1' } }]);
    });

    it('maps a raced P2025 delete to 404 and rethrows others', async () => {
      state.collectionDeleteError = prismaError('P2025');
      await expect(deleteCollection('c1', 'u1')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
      const err = new Error('other');
      state.collectionDeleteError = err;
      await expect(deleteCollection('c1', 'u1')).rejects.toBe(err);
    });
  });
});
