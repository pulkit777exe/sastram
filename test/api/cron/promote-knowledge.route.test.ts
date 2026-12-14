import { describe, it, afterEach, beforeEach } from 'mocha';
import { expect } from 'chai';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/cron/promote-knowledge/route';
import { resetEnvCache } from '@/lib/config/env';
import { installFakePrisma } from '@/test/support/fake-prisma';

const SECRET = 'test-secret-that-is-at-least-32-chars-long';
const ENDPOINT = 'http://localhost:3000/api/cron/promote-knowledge';

function request(token?: string) {
  return new NextRequest(ENDPOINT, { headers: token ? { authorization: `Bearer ${token}` } : {} });
}

describe('GET /api/cron/promote-knowledge', () => {
  let originalSecret: string | undefined;
  let restore: (() => void) | undefined;

  beforeEach(() => {
    originalSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = SECRET;
    resetEnvCache();
  });

  afterEach(() => {
    restore?.();
    restore = undefined;
    if (originalSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalSecret;
    resetEnvCache();
  });

  it('rejects missing and invalid tokens before starting database work', async () => {
    let calls = 0;
    restore = installFakePrisma({
      'knowledgePage.updateMany': async () => { calls++; return { count: 0 }; },
    });

    expect((await GET(request())).status).to.equal(401);
    expect((await GET(request('wrong-secret'))).status).to.equal(401);
    expect(calls).to.equal(0);
  });

  it('returns 500 when the database cannot enumerate candidates', async () => {
    restore = installFakePrisma({
      'knowledgePage.updateMany': async () => ({ count: 0 }),
      'knowledgePage.findMany': async () => [],
      'thread.findMany': async () => { throw new Error('database unavailable'); },
    });

    const response = await GET(request(SECRET));
    expect(response.status).to.equal(500);
    expect(await response.json()).to.include({ success: false });
  });

  it('returns successful demotion and promotion counts', async () => {
    restore = installFakePrisma({
      'knowledgePage.updateMany': async () => ({ count: 2 }),
      'knowledgePage.findMany': async () => [],
      'thread.findMany': async () => [{ id: 'thread-ready', aiSummary: 'A verified answer' }],
      'knowledgePage.findUnique': async () => null,
      'knowledgePage.upsert': async () => ({}),
    });

    const response = await GET(request(SECRET));
    const body = await response.json();
    expect(response.status).to.equal(200);
    expect(body.success).to.equal(true);
    expect(body.data).to.deep.equal({
      candidates: 1,
      created: 1,
      updated: 0,
      unchanged: 0,
      demoted: 2,
      skipped: 0,
      failed: 0,
    });
  });
});
