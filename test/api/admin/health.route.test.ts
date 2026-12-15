import { describe, it, afterEach, expect, type Mock } from 'vitest';
import { mockRequest, stubAuth, stubHeaders, restoreStubs } from '../helpers';
import { GET } from '@/app/api/admin/health/route';

describe('GET /api/admin/health', () => {
  let stubs: Mock[] = [];

  afterEach(() => {
    restoreStubs(...stubs);
    stubs = [];
  });

  it('returns 401 when not authenticated', async () => {
    stubs.push(stubHeaders());
    stubs.push(...stubAuth(null));

    const res = await GET(mockRequest('/api/admin/health'));
    const body = await res.json();

    expect(res.status).to.equal(401);
    expect(body.error?.code).to.equal('AUTH_REQUIRED');
  });

  it('returns 200 or 403 when authenticated as admin', async () => {
    stubs.push(stubHeaders());
    stubs.push(...stubAuth({ user: { role: 'ADMIN', status: 'ACTIVE' } }));

    const res = await GET(mockRequest('/api/admin/health'));

    expect(res.status).to.be.oneOf([200, 403]);
  });
});
