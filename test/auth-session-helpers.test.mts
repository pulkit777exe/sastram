import { describe, expect, it } from 'vitest';
import type { Role } from '@prisma/client';
import {
  assertAdmin,
  assertAdminOrThrow,
  assertCanModerate,
  assertCanModerateOrThrow,
  canModerateUser,
  isAdminUser,
  type SessionUser,
} from '@/modules/auth/session';

// NOTE: `getSession`/`requireSession`/`requireSessionOrThrow` in
// modules/auth/session.ts are replaced by the global mock in
// test/vitest.setup.ts, so the DB-backed session resolution paths cannot be
// exercised cleanly here. The pure role helpers below spread through from
// the real module (`...actual`) and are tested against it directly.

function userWithRole(role: Role): SessionUser {
  return {
    id: 'u1',
    email: 'u@example.com',
    name: 'U',
    image: null,
    role,
    status: 'ACTIVE',
    preferences: {},
  } as unknown as SessionUser;
}

describe('modules/auth/session role helpers (real implementations via global mock spread)', () => {
  it('isAdminUser is true only for ADMIN', () => {
    expect(isAdminUser(userWithRole('ADMIN'))).toBe(true);
    expect(isAdminUser(userWithRole('MODERATOR'))).toBe(false);
    expect(isAdminUser(userWithRole('USER'))).toBe(false);
    expect(isAdminUser(null)).toBe(false);
    expect(isAdminUser(undefined)).toBe(false);
  });

  it('canModerateUser is true for ADMIN and MODERATOR only', () => {
    expect(canModerateUser(userWithRole('ADMIN'))).toBe(true);
    expect(canModerateUser(userWithRole('MODERATOR'))).toBe(true);
    expect(canModerateUser(userWithRole('USER'))).toBe(false);
    expect(canModerateUser(null)).toBe(false);
    expect(canModerateUser(undefined)).toBe(false);
  });

  it('assertAdminOrThrow throws a 403 AppError for non-admins and passes admins', () => {
    expect(() => assertAdminOrThrow(userWithRole('ADMIN'))).not.toThrow();
    expect(() => assertAdminOrThrow(userWithRole('MODERATOR'))).toThrow(/admin access required/);
    expect(() => assertAdminOrThrow(userWithRole('USER'))).toThrow(/admin access required/);
    expect(() => assertAdminOrThrow(null)).toThrow(/admin access required/);
    try {
      assertAdminOrThrow(userWithRole('USER'));
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    }
  });

  it('assertCanModerateOrThrow throws a 403 AppError below moderator and passes moderators+', () => {
    expect(() => assertCanModerateOrThrow(userWithRole('MODERATOR'))).not.toThrow();
    expect(() => assertCanModerateOrThrow(userWithRole('ADMIN'))).not.toThrow();
    expect(() => assertCanModerateOrThrow(userWithRole('USER'))).toThrow(/moderator access required/);
    expect(() => assertCanModerateOrThrow(undefined)).toThrow(/moderator access required/);
    try {
      assertCanModerateOrThrow(userWithRole('USER'));
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    }
  });

  it('assertAdmin redirects non-admins to the dashboard and passes admins', () => {
    expect(() => assertAdmin(userWithRole('ADMIN'))).not.toThrow();
    expect(() => assertAdmin(userWithRole('USER'))).toThrow(/NEXT_REDIRECT/);
    expect(() => assertAdmin(null)).toThrow(/NEXT_REDIRECT/);
  });

  it('assertCanModerate redirects non-moderators and passes moderators+', () => {
    expect(() => assertCanModerate(userWithRole('MODERATOR'))).not.toThrow();
    expect(() => assertCanModerate(userWithRole('ADMIN'))).not.toThrow();
    expect(() => assertCanModerate(userWithRole('USER'))).toThrow(/NEXT_REDIRECT/);
    expect(() => assertCanModerate(undefined)).toThrow(/NEXT_REDIRECT/);
  });
});
