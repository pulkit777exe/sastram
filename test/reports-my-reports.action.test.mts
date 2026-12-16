import { describe, it, beforeEach, afterEach, expect, type Mock } from 'vitest';
import { stubAuth, stubHeaders, restoreStubs } from '@/test/api/helpers';
import { installFakePrisma } from '@/test/support/fake-prisma';

import { getMyReports } from '@/modules/reports/actions';

describe('Reports action: getMyReports', () => {
  let sessionStubs: Mock[];
  let headersStub: Mock;
  let restorePrisma: () => void;
  let capturedArgs: any;

  beforeEach(() => {
    sessionStubs = stubAuth();
    headersStub = stubHeaders();
    capturedArgs = null;
    restorePrisma = installFakePrisma({
      'report.findMany': async (args: any) => {
        capturedArgs = args;
        return [
          {
            id: 'r1',
            category: 'SPAM',
            status: 'PENDING',
            details: 'my details',
            createdAt: new Date('2026-01-01T00:00:00Z'),
            updatedAt: new Date('2026-01-02T00:00:00Z'),
            message: {
              id: 'm1',
              content: 'x'.repeat(200),
              createdAt: new Date('2026-01-01T00:00:00Z'),
              deletedAt: new Date('2026-01-03T00:00:00Z'),
              thread: { id: 't1', name: 'Thread', slug: 'thread-slug' },
            },
          },
        ];
      },
    });
  });

  afterEach(() => {
    restoreStubs(...sessionStubs);
    headersStub.mockRestore();
    restorePrisma();
  });

  it('returns reporter-safe summaries with pagination and redaction', async () => {
    const result = await getMyReports({ limit: 10, offset: 5 });
    expect(result.error).to.equal(null);
    expect(capturedArgs.where).to.deep.equal({ reporterId: 'test-user-id' });
    expect(capturedArgs.take).to.equal(10);
    expect(capturedArgs.skip).to.equal(5);
    expect(capturedArgs.select.resolution).to.equal(undefined);
    expect(capturedArgs.select.resolvedBy).to.equal(undefined);

    const item = result.data?.[0];
    if (!item) throw new Error('expected report item');
    expect(item).to.include({ id: 'r1', category: 'SPAM', status: 'PENDING' });
    expect(item.target.thread.slug).to.equal('thread-slug');
    expect(item.target.message.excerpt.length).to.equal(160);
    expect(item.target.message.deletedAt).to.be.instanceOf(Date);
    expect(item).to.not.have.property('resolution');
    expect(item).to.not.have.property('reporter');
  });
});
