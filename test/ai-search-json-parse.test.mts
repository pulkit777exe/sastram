import { describe, it, expect } from 'vitest';
import {
  parseAiSearchCitations,
  parseAiSearchSources,
  parseAiSearchFollowUps,
  parseAiSearchEvidence,
  parseAiSearchConflictData,
} from '@/modules/ai-search/schemas';

const validSource = {
  id: 's1',
  title: 'Src',
  url: 'https://example.com',
  domain: 'example.com',
  snippet: 'snip',
  text: 'text',
  tier: 2,
  confidence: 80,
  isOutdated: false,
  provider: 'exa',
  contentFetched: true,
};

describe('ai-search Json read-back parse helpers', () => {
  it('returns [] for null/undefined/non-array input and never throws', () => {
    for (const value of [null, undefined, 'nope', 42, {}, { length: 1 }]) {
      expect(parseAiSearchCitations(value)).to.deep.equal([]);
      expect(parseAiSearchSources(value)).to.deep.equal([]);
      expect(parseAiSearchFollowUps(value)).to.deep.equal([]);
      expect(parseAiSearchEvidence(value)).to.deep.equal([]);
    }
    expect(parseAiSearchConflictData(null)).to.equal(null);
    expect(parseAiSearchConflictData(undefined)).to.equal(null);
    expect(parseAiSearchConflictData('nope')).to.equal(null);
    expect(parseAiSearchConflictData([])).to.equal(null);
  });

  it('drops invalid citation items, keeps valid ones', () => {
    expect(
      parseAiSearchCitations([
        { marker: 1, sourceId: 's1' },
        { marker: '2', sourceId: 's2' },
        { sourceId: 's3' },
        null,
        'junk',
        { marker: 4, sourceId: 's4' },
      ])
    ).to.deep.equal([
      { marker: 1, sourceId: 's1' },
      { marker: 4, sourceId: 's4' },
    ]);
  });

  it('drops invalid source items (bad tier / missing fields), keeps valid ones', () => {
    expect(
      parseAiSearchSources([
        validSource,
        { ...validSource, id: 'bad-tier', tier: 9 },
        { id: 'incomplete' },
        null,
        { ...validSource, id: 's2', publishedDate: null, sourceLabel: null },
      ])
    ).to.deep.equal([
      { ...validSource },
      { ...validSource, id: 's2', publishedDate: undefined, sourceLabel: undefined },
    ]);
  });

  it('keeps only string follow-ups', () => {
    expect(parseAiSearchFollowUps(['ok?', 42, null, {}, 'next?'])).to.deep.equal(['ok?', 'next?']);
  });

  it('drops invalid evidence items; null excerpt/confidence normalize to undefined', () => {
    expect(
      parseAiSearchEvidence([
        { id: 'e1', sourceId: 's1', claim: 'Claim', excerpt: null, confidence: null },
        { id: 'e2', sourceId: 's1' },
        { id: 'e3', sourceId: 's1', claim: 'Other', excerpt: 'Ex', confidence: 90 },
        7,
      ])
    ).to.deep.equal([
      { id: 'e1', sourceId: 's1', claim: 'Claim', excerpt: undefined, confidence: undefined },
      { id: 'e3', sourceId: 's1', claim: 'Other', excerpt: 'Ex', confidence: 90 },
    ]);
  });

  it('parses valid conflict data and rejects partial shapes', () => {
    const conflict = { detected: true, description: 'd', sideA: 'a', sideB: 'b' };
    expect(parseAiSearchConflictData(conflict)).to.deep.equal(conflict);
    expect(parseAiSearchConflictData({ detected: true, description: 'd' })).to.equal(null);
    expect(parseAiSearchConflictData({ ...conflict, detected: 'yes' })).to.equal(null);
  });
});
