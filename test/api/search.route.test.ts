import { describe, it, beforeEach, afterEach, expect, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from './helpers';
import { GET } from '@/app/api/search/route';


describe('GET /api/search', () => {
  let stubs: Mock[] = [];

  beforeEach(() => {
    stubs.push(stubHeaders());
    stubs.push(...stubAuth());
  });

  afterEach(() => {
    restoreStubs(...stubs);
    stubs = [];
  });

  it('allows unauthenticated public search', async () => {
    restoreStubs(...stubs);
    stubs = [];
    stubs.push(stubHeaders());
    stubs.push(...stubAuth(null));

    const res = await GET(mockRequest('/api/search?q=test'));
    expect(res.status).to.equal(200);
  });

  it('returns 400 when q param is missing', async () => {
    const res = await GET(mockRequest('/api/search'));
    const body = await res.json();

    expect(res.status).to.equal(400);
    expect(body.error?.code).to.equal('VALIDATION_ERROR');
  });

  it('returns 400 when q param is empty', async () => {
    const res = await GET(mockRequest('/api/search?q='));
    const body = await res.json();

    expect(res.status).to.equal(400);
    expect(body.error?.code).to.equal('VALIDATION_ERROR');
  });

  it('returns 400 when q exceeds 200 characters', async () => {
    const res = await GET(mockRequest('/api/search?q=' + 'a'.repeat(201)));
    const body = await res.json();

    expect(res.status).to.equal(400);
    expect(body.error?.code).to.equal('VALIDATION_ERROR');
  });

  it('returns 400 when type is invalid', async () => {
    const res = await GET(mockRequest('/api/search?q=test&type=invalid'));
    const body = await res.json();

    expect(res.status).to.equal(400);
    expect(body.error?.code).to.equal('VALIDATION_ERROR');
  });
});
