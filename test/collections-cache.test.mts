import { describe, it, afterEach, expect, vi } from 'vitest';
import {
  getCollectionsCache,
  setCollectionsCache,
  invalidateCollectionsCache,
} from '@/components/collections/collections-cache';

describe('collections-cache tab-level TTL', () => {
  afterEach(() => {
    invalidateCollectionsCache();
    vi.useRealTimers();
  });

  it('returns null when nothing was cached', () => {
    expect(getCollectionsCache()).to.be.null;
  });

  it('returns cached collections within the TTL', () => {
    const data = [{ id: 'c1', title: 'Research' }];
    setCollectionsCache(data);
    expect(getCollectionsCache()).to.deep.equal(data);
  });

  it('returns null after the 30s TTL expires', () => {
    vi.useFakeTimers({ now: Date.now() });
    setCollectionsCache([{ id: 'c1', title: 'Research' }]);
    vi.advanceTimersByTime(31_000);
    expect(getCollectionsCache()).to.be.null;
  });

  it('returns null after invalidateCollectionsCache even within the TTL', () => {
    setCollectionsCache([{ id: 'c1', title: 'Research' }]);
    invalidateCollectionsCache();
    expect(getCollectionsCache()).to.be.null;
  });

  it('latest set wins', () => {
    setCollectionsCache([{ id: 'c1', title: 'Old' }]);
    const next = [{ id: 'c2', title: 'New' }];
    setCollectionsCache(next);
    expect(getCollectionsCache()).to.deep.equal(next);
  });
});
