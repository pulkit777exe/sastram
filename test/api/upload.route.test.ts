import { describe, it, beforeEach, afterEach, expect, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from './helpers';
import { POST } from '@/app/api/upload/route';


describe('POST /api/upload', () => {
  let stubs: Mock[] = [];

  beforeEach(() => {
    stubs.push(stubHeaders());
    stubs.push(...stubAuth());
  });

  afterEach(() => {
    restoreStubs(...stubs);
    stubs = [];
  });

  it('returns 401 when unauthenticated', async () => {
    restoreStubs(...stubs);
    stubs = [];
    stubs.push(stubHeaders());
    stubs.push(...stubAuth(null));

    const res = await POST(mockRequest('/api/upload', { method: 'POST' }));
    const body = await res.json();

    expect(res.status).to.equal(401);
    expect(body.error?.code).to.equal('AUTH_REQUIRED');
  });
});
