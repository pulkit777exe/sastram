import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { stubAuth } from '@/test/api/helpers';
import { installFakePrisma } from '@/test/support/fake-prisma';

const nextHeaders = require('next/headers');
const loadGetMyReports = () => require('@/modules/reports/actions').getMyReports;

describe('Reports action: getMyReports', () => {
  let sessionStubs: sinon.SinonStub[];
  let headersStub: sinon.SinonStub;
  let restorePrisma: () => void;
  let capturedArgs: any;

  beforeEach(() => {
    sessionStubs = stubAuth();
    headersStub = sinon.stub(nextHeaders, 'headers').resolves(new Headers());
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
    sessionStubs.forEach((s) => s.restore());
    headersStub.restore();
    restorePrisma();
    delete require.cache[require.resolve('@/modules/reports/actions')];
  });

  it('returns reporter-safe summaries with pagination and redaction', async () => {
    const result = await loadGetMyReports()({ limit: 10, offset: 5 });
    expect(result.error).to.equal(null);
    expect(capturedArgs.where).to.deep.equal({ reporterId: 'test-user-id' });
    expect(capturedArgs.take).to.equal(10);
    expect(capturedArgs.skip).to.equal(5);
    expect(capturedArgs.select.resolution).to.equal(undefined);
    expect(capturedArgs.select.resolvedBy).to.equal(undefined);

    const item = result.data[0];
    expect(item).to.include({ id: 'r1', category: 'SPAM', status: 'PENDING' });
    expect(item.target.thread.slug).to.equal('thread-slug');
    expect(item.target.message.excerpt.length).to.equal(160);
    expect(item.target.message.deletedAt).to.be.instanceOf(Date);
    expect(item).to.not.have.property('resolution');
    expect(item).to.not.have.property('reporter');
  });
});
