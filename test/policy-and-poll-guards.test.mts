import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { validatePollExpiry } from '@/modules/polls/validate';
import { requireModerationRole, requireRole } from '@/modules/policy/repository';
import { createMockSession, restoreStubs, stubAuth } from '@/test/api/helpers';

describe('modules/polls/validatePollExpiry', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-06-15T12:00:00Z').getTime());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('accepts empty values', () => {
    expect(validatePollExpiry(undefined)).toBeNull();
    expect(validatePollExpiry(null)).toBeNull();
    expect(validatePollExpiry('')).toBeNull();
  });

  it('accepts future expiries as Date or string', () => {
    expect(validatePollExpiry(new Date('2026-06-16T12:00:00Z'))).toBeNull();
    expect(validatePollExpiry('2026-06-16T12:00:00Z')).toBeNull();
  });

  it('rejects past, present, and invalid expiries', () => {
    const msg = 'Poll expiry must be in the future';
    expect(validatePollExpiry(new Date('2026-06-14T12:00:00Z'))).toBe(msg);
    expect(validatePollExpiry(new Date('2026-06-15T12:00:00Z'))).toBe(msg);
    expect(validatePollExpiry('not-a-date')).toBe(msg);
  });
});

describe('modules/policy/repository role gates (global auth mock)', () => {
  let stubs: Mock[] = [];

  afterEach(() => {
    restoreStubs(...stubs);
    stubs = [];
  });

  it('requireRole passes when the session role is allowed and forwards checkBanStatus', async () => {
    stubs = stubAuth(createMockSession({ role: 'MODERATOR' }));
    const session = await requireRole(['MODERATOR', 'ADMIN']);
    expect(session.user.role).toBe('MODERATOR');
    const session2 = await requireRole(['MODERATOR'], false);
    expect(session2.user.role).toBe('MODERATOR');
  });

  it('requireRole forbids a disallowed role with a 403 AppError', async () => {
    stubs = stubAuth(createMockSession({ role: 'USER' }));
    await expect(requireRole(['ADMIN'])).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
  });

  it('requireModerationRole passes moderators and admins, forbids plain users', async () => {
    stubs = stubAuth(createMockSession({ role: 'MODERATOR' }));
    await expect(requireModerationRole()).resolves.toMatchObject({ user: { role: 'MODERATOR' } });

    stubs = stubAuth(createMockSession({ role: 'ADMIN' }));
    await expect(requireModerationRole(false)).resolves.toMatchObject({ user: { role: 'ADMIN' } });

    stubs = stubAuth(createMockSession({ role: 'USER' }));
    await expect(requireModerationRole()).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
  });
});
