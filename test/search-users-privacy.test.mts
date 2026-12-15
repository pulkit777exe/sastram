import { describe, it, afterEach, expect } from 'vitest';
import { installFakePrisma } from '@/test/support/fake-prisma';
import { searchUsers } from '@/modules/search/repository';

type UserWhere = {
  AND?: unknown[];
  OR?: unknown[];
  profilePrivacy?: string;
};

describe('searchUsers privacy boundary', () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('limits the candidate query to self, public, and followed followers-only users', async () => {
    let capturedWhere: UserWhere | undefined;
    let capturedCountWhere: UserWhere | undefined;

    restore = installFakePrisma({
      'user.findMany': async (args: { where: UserWhere }) => {
        capturedWhere = args.where;
        return [];
      },
      'user.count': async (args: { where: UserWhere }) => {
        capturedCountWhere = args.where;
        return 0;
      },
    });

    await searchUsers('alice', 20, 0, 'viewer-1');

    expect(capturedWhere?.AND).to.deep.include({
      OR: [
        { id: 'viewer-1' },
        { profilePrivacy: 'PUBLIC' },
        {
          profilePrivacy: 'FOLLOWERS_ONLY',
          following: { some: { followerId: 'viewer-1' } },
        },
      ],
    });
    // The honest-total COUNT must carry the identical privacy predicate.
    expect(capturedCountWhere).to.deep.equal(capturedWhere);
  });

  it('searches only public profiles when no viewer is known', async () => {
    let capturedWhere: UserWhere | undefined;

    restore = installFakePrisma({
      'user.findMany': async (args: { where: UserWhere }) => {
        capturedWhere = args.where;
        return [];
      },
      'user.count': async () => 0,
    });

    await searchUsers('alice');

    expect(capturedWhere?.AND).to.deep.include({ profilePrivacy: 'PUBLIC' });
  });

  it('fetches up to the candidate cap so totals/pagination see beyond the page window', async () => {
    let capturedTake: number | undefined;

    restore = installFakePrisma({
      'user.findMany': async (args: { take?: number }) => {
        capturedTake = args.take;
        return Array.from({ length: 25 }, (_, i) => ({
          id: `alice-${i}`,
          name: `Alice ${i}`,
          image: null,
          bio: `bio ${i}`,
          followerCount: 25 - i,
          followingCount: 0,
        }));
      },
      'user.count': async () => 25,
    });

    const firstPage = await searchUsers('alice', 20, 0, 'viewer-1');
    expect(capturedTake).to.equal(5000);
    expect(firstPage.total).to.equal(25);
    expect(firstPage.hasMore).to.equal(true);

    const lastPage = await searchUsers('alice', 20, 20, 'viewer-1');
    expect(lastPage.users).to.have.lengthOf(5);
    expect(lastPage.total).to.equal(25);
    expect(lastPage.hasMore).to.equal(false);
  });

  it('keeps the viewer’s own profile in scope and strips other users’ bios', async () => {
    restore = installFakePrisma({
      'user.count': async () => 2,
      'user.findMany': async () => [
        {
          id: 'viewer-1',
          name: 'Alice Viewer',
          image: null,
          bio: 'My private bio',
          followerCount: 2,
          followingCount: 1,
        },
        {
          id: 'other-1',
          name: 'Alice Other',
          image: null,
          bio: 'Someone else’s bio',
          followerCount: 1,
          followingCount: 1,
        },
      ],
    });

    const result = await searchUsers('alice', 20, 0, 'viewer-1');

    expect(result.users).to.have.lengthOf(2);
    expect(result.users[0]).to.have.property('bio', 'My private bio');
    expect(result.users[1]).to.not.have.property('bio');
  });

  it('reports the COUNT total beyond the candidate window, not the window-scored length', async () => {
    let capturedTake: number | undefined;
    let capturedCountWhere: UserWhere | undefined;

    restore = installFakePrisma({
      'user.findMany': async (args: { take?: number }) => {
        capturedTake = args.take;
        // Simulate a truncated window: only 2 of the matching users fetched.
        return [
          { id: 'aliceh-1', name: 'Aliceh One', image: null, bio: 'b1', followerCount: 10, followingCount: 0 },
          { id: 'aliceh-2', name: 'Aliceh Two', image: null, bio: 'b2', followerCount: 9, followingCount: 0 },
        ];
      },
      'user.count': async (args: { where: UserWhere }) => {
        capturedCountWhere = args.where;
        return 777;
      },
    });

    const result = await searchUsers('aliceh', 20, 0, 'viewer-1');

    expect(capturedTake).to.equal(5000);
    expect(result.users).to.have.lengthOf(2);
    expect(result.total).to.equal(777);
    expect(result.hasMore).to.equal(true);
    // COUNT predicate includes the privacy boundary, so private profiles are
    // excluded from the total exactly as from candidates.
    expect(capturedCountWhere?.AND).to.deep.include({
      OR: [
        { id: 'viewer-1' },
        { profilePrivacy: 'PUBLIC' },
        {
          profilePrivacy: 'FOLLOWERS_ONLY',
          following: { some: { followerId: 'viewer-1' } },
        },
      ],
    });
  });

  it('expands the candidate window with offset, capped at 20000', async () => {
    const takes: Array<number | undefined> = [];

    restore = installFakePrisma({
      'user.findMany': async (args: { take?: number }) => {
        takes.push(args.take);
        return [];
      },
      'user.count': async () => 0,
    });

    await searchUsers('alicew', 20, 15000, 'viewer-1');
    await searchUsers('alicew', 20, 50000, 'viewer-1');

    expect(takes).to.deep.equal([15021, 20000]);
  });

  it('falls back to the window-scored total when the COUNT query fails', async () => {
    restore = installFakePrisma({
      'user.findMany': async () => [
        { id: 'alicef-1', name: 'Alicef One', image: null, bio: 'b1', followerCount: 3, followingCount: 0 },
        { id: 'alicef-2', name: 'Alicef Two', image: null, bio: 'b2', followerCount: 2, followingCount: 0 },
      ],
      'user.count': async () => {
        throw new Error('count unavailable');
      },
    });

    const result = await searchUsers('alicef', 20, 0, 'viewer-1');

    expect(result.users).to.have.lengthOf(2);
    expect(result.total).to.equal(2);
    expect(result.hasMore).to.equal(false);
  });
});
