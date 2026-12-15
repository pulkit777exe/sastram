import { describe, it, afterEach, expect } from 'vitest';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { searchMessages } from '@/modules/search/repository';

function fakeMessage(id: string, content: string) {
  return {
    id,
    content,
    createdAt: new Date(),
    likeCount: 0,
    sender: { id: 'user-1', name: 'Sender', image: null },
    thread: { id: 'thread-1', name: 'Thread', slug: 'thread' },
  };
}

describe('searchMessages candidate window and honest totals', () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('uses the same where for COUNT as for the candidate fetch and reports totals beyond the window', async () => {
    let capturedWhere: Record<string, unknown> | undefined;
    let capturedCountWhere: Record<string, unknown> | undefined;
    let capturedTake: number | undefined;

    restore = installFakePrisma({
      'message.findMany': async (args: { where: Record<string, unknown>; take?: number }) => {
        capturedWhere = args.where;
        capturedTake = args.take;
        // Simulate a truncated window: only 3 of the matching messages fetched.
        return [
          fakeMessage('m-1', 'bridge note one'),
          fakeMessage('m-2', 'bridge note two'),
          fakeMessage('m-3', 'bridge note three'),
        ];
      },
      'message.count': async (args: { where: Record<string, unknown> }) => {
        capturedCountWhere = args.where;
        return 12345;
      },
    });

    const result = await searchMessages('bridge', 'thread-1', 20, 0);

    expect(capturedTake).to.equal(5000);
    expect(result.messages).to.have.lengthOf(3);
    expect(result.total).to.equal(12345);
    expect(result.hasMore).to.equal(true);
    // COUNT must carry the identical predicate (prefilter + thread scope +
    // visibility), so the total counts exactly the scored universe.
    expect(capturedCountWhere).to.deep.equal(capturedWhere);
    expect(capturedCountWhere).to.have.property('threadId', 'thread-1');
  });

  it('paginates honestly at the page boundary when the window covers all matches', async () => {
    restore = installFakePrisma({
      'message.findMany': async () =>
        Array.from({ length: 25 }, (_, i) => fakeMessage(`mp-${i}`, `bridgepage note ${i}`)),
      'message.count': async () => 25,
    });

    const firstPage = await searchMessages('bridgepage', undefined, 20, 0);
    expect(firstPage.messages).to.have.lengthOf(20);
    expect(firstPage.total).to.equal(25);
    expect(firstPage.hasMore).to.equal(true);

    const lastPage = await searchMessages('bridgepage', undefined, 20, 20);
    expect(lastPage.messages).to.have.lengthOf(5);
    expect(lastPage.total).to.equal(25);
    expect(lastPage.hasMore).to.equal(false);
  });

  it('expands the candidate window with offset, capped at 20000', async () => {
    const takes: Array<number | undefined> = [];

    restore = installFakePrisma({
      'message.findMany': async (args: { take?: number }) => {
        takes.push(args.take);
        return [];
      },
      'message.count': async () => 0,
    });

    await searchMessages('bridgewindow', undefined, 20, 15000);
    await searchMessages('bridgewindow', undefined, 20, 999999);

    expect(takes).to.deep.equal([15021, 20000]);
  });

  it('falls back to the window-scored total when the COUNT query fails', async () => {
    restore = installFakePrisma({
      'message.findMany': async () => [
        fakeMessage('mf-1', 'bridgefall note one'),
        fakeMessage('mf-2', 'bridgefall note two'),
      ],
      'message.count': async () => {
        throw new Error('count unavailable');
      },
    });

    const result = await searchMessages('bridgefall', undefined, 20, 0);

    expect(result.messages).to.have.lengthOf(2);
    expect(result.total).to.equal(2);
    expect(result.hasMore).to.equal(false);
  });
});
