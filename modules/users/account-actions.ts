'use server';

import { z } from 'zod';
import { headers } from 'next/headers';
import { auth } from '@/lib/services/auth';
import { prisma } from '@/lib/infrastructure/prisma';
import { getSession, requireSessionOrThrow } from '@/modules/auth';
import { createServerAction } from '@/lib/utils/server-action';
import { logger } from '@/lib/infrastructure/logger';
import { actionSuccess, actionFailure } from '@/lib/utils/server-action';
import { getUpstashRedis, withRedisTimeout } from '@/lib/infrastructure/redis-upstash';


const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8, 'Password must be at least 8 characters'),
});

export const changePasswordAction = createServerAction(
  { schema: changePasswordSchema, actionName: 'changePasswordAction' },
  async ({ currentPassword, newPassword }) => {
    // Throws AUTH_REQUIRED/FORBIDDEN (envelope via createServerAction);
    // banned/suspended users must not rotate credentials.
    await requireSessionOrThrow();
    try {
      await auth.api.changePassword({
        // A password change must invalidate stolen/shared sessions; otherwise
        // the old session keeps full account access after the credential rotates.
        body: { currentPassword, newPassword, revokeOtherSessions: true },
        headers: await headers(),
      });
      return actionSuccess({ ok: true });
    } catch (error) {
      logger.error('[changePasswordAction]', error);
      const message = error instanceof Error ? error.message : 'Failed to change password';
      return actionFailure('INTERNAL_ERROR', message);
    }
  }
);

const changeEmailSchema = z.object({
  newEmail: z.string().email('Enter a valid email address'),
});

export const changeEmailAction = createServerAction(
  { schema: changeEmailSchema, actionName: 'changeEmailAction' },
  async ({ newEmail }) => {
    await requireSessionOrThrow();
    try {
      await auth.api.changeEmail({
        body: {
          newEmail,
          callbackURL: `${process.env.NEXT_PUBLIC_APP_URL ?? ''}/dashboard/settings?tab=account`,
        },
        headers: await headers(),
      });
      return actionSuccess({ ok: true });
    } catch (error) {
      logger.error('[changeEmailAction]', error);
      const message = error instanceof Error ? error.message : 'Failed to change email';
      return actionFailure('INTERNAL_ERROR', message);
    }
  }
);

export const listSessionsAction = createServerAction(
  { schema: z.object({}), actionName: 'listSessionsAction' },
  async () => {
    const current = await getSession();
    if (!current) return actionFailure('AUTH_REQUIRED', 'Not authenticated');
    try {
      const currentToken = await getCurrentSessionToken();
      const sessions = await prisma.session.findMany({
        where: { userId: current.user.id, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      });
      return actionSuccess({
        sessions: sessions.map((s) => ({
          id: s.id,
          tokenPreview: s.token.slice(-4),
          ipAddress: s.ipAddress,
          userAgent: s.userAgent,
          createdAt: s.createdAt,
          expiresAt: s.expiresAt,
          isCurrent: s.token === currentToken,
        })),
      });
    } catch (error) {
      logger.error('[listSessionsAction]', error);
      return actionFailure('INTERNAL_ERROR', 'Failed to load sessions');
    }
  }
);

const revokeSessionSchema = z.object({
  sessionId: z.string().cuid(),
});

/**
 * Best-effort secondary-storage cleanup after the DB row is gone. With
 * secondary storage enabled BA checks the `ba:<token>` cache first, so a
 * DB-only delete leaves a stolen session authenticating until TTL.
 * BA also keeps `ba:active-sessions-<userId>` ([{token, expiresAt}]);
 * filter the revoked token out, mirroring BA's own `deleteSession`.
 * Never throws: the DB delete already succeeded.
 */
async function deleteCachedSession(userId: string, token: string): Promise<void> {
  try {
    const redis = getUpstashRedis();
    if (!redis) return;
    await withRedisTimeout(redis.del(`ba:${token}`), 4000);
    try {
      const listKey = `ba:active-sessions-${userId}`;
      const raw: unknown = await withRedisTimeout(redis.get(listKey), 4000);
      // Upstash auto-deserializes JSON, so the list may already be parsed.
      const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      const filtered = parsed
        .filter(
          (s): s is { token: string; expiresAt: number } =>
            typeof s === 'object' &&
            s !== null &&
            typeof (s as { token?: unknown }).token === 'string' &&
            (s as { token: string }).token !== token &&
            typeof (s as { expiresAt?: unknown }).expiresAt === 'number' &&
            (s as { expiresAt: number }).expiresAt > now
        )
        .sort((a, b) => a.expiresAt - b.expiresAt);
      const furthest = filtered[filtered.length - 1]?.expiresAt;
      if (filtered.length > 0 && furthest) {
        const ttl = Math.max(1, Math.ceil((furthest - now) / 1000));
        await withRedisTimeout(redis.set(listKey, JSON.stringify(filtered), { ex: ttl }), 4000);
      } else {
        await withRedisTimeout(redis.del(listKey), 4000);
      }
    } catch (listError) {
      logger.warn('[revokeSessionAction] failed to update active-sessions cache', listError);
    }
  } catch (error) {
    logger.warn('[revokeSessionAction] failed to delete cached session', error);
  }
}

export const revokeSessionAction = createServerAction(
  { schema: revokeSessionSchema, actionName: 'revokeSessionAction' },
  async ({ sessionId }) => {
    const session = await requireSessionOrThrow();
    try {
      const target = await prisma.session.findUnique({
        where: { id: sessionId },
        select: { userId: true, token: true },
      });
      if (!target || target.userId !== session.user.id) {
        return actionFailure('NOT_FOUND', 'Session not found');
      }
      await prisma.session.delete({ where: { id: sessionId } });
      await deleteCachedSession(target.userId, target.token);
      return actionSuccess({ ok: true });
    } catch (error) {
      logger.error('[revokeSessionAction]', error);
      return actionFailure('INTERNAL_ERROR', 'Failed to revoke session');
    }
  }
);

async function getCurrentSessionToken(): Promise<string | null> {
  const h = await headers();
  const cookie = h.get('cookie');
  if (!cookie) return null;
  // Secure deployments prefix the cookie with __Secure-.
  const match = cookie.match(/(?:__Secure-)?better-auth\.session_token=([^;]+)/);
  const token = match?.[1];
  return token ? decodeURIComponent(token) : null;
}

function decodeIdTokenDisplayName(idToken: string | null, providerId: string): string | null {
  if (!idToken) return null;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString('utf-8'));
    if (providerId === 'github') return payload.login ?? payload.email ?? payload.name ?? null;
    return payload.email ?? payload.name ?? null;
  } catch {
    return null;
  }
}

export const getLinkedAccountsAction = createServerAction(
  { schema: z.object({}), actionName: 'getLinkedAccountsAction' },
  async () => {
    const session = await getSession();
    if (!session) return { ...actionFailure('AUTH_REQUIRED', 'Not authenticated'), data: [] };
    const accounts = await prisma.account.findMany({
      where: { userId: session.user.id },
      select: { providerId: true, createdAt: true, idToken: true },
    });
    return actionSuccess(accounts.map((a) => ({
      provider: a.providerId,
      linkedAt: a.createdAt,
      displayName: decodeIdTokenDisplayName(a.idToken, a.providerId),
    })));
  }
);

const unlinkAccountSchema = z.object({
  provider: z.string().min(1),
});

export const unlinkAccountAction = createServerAction(
  { schema: unlinkAccountSchema, actionName: 'unlinkAccountAction' },
  async ({ provider }) => {
    const session = await requireSessionOrThrow();
    try {
      const accounts = await prisma.account.findMany({
        where: { userId: session.user.id },
        select: { providerId: true, accountId: true },
      });
      if (accounts.length <= 1) {
        return actionFailure('FORBIDDEN', 'You must keep at least one sign-in method.');
      }
      const target = accounts.find((a) => a.providerId === provider);
      if (!target) {
        return actionFailure('NOT_FOUND', 'Account not found');
      }
      await (auth.api.unlinkAccount as unknown as (args: unknown) => Promise<void>)({ body: { providerId: provider }, headers: await headers() });
      return actionSuccess({ ok: true });
    } catch (error) {
      logger.error('[unlinkAccountAction]', error);
      const msg = error instanceof Error ? error.message : '';
      if (msg.includes('SESSION_NOT_FRESH') || msg.includes('Unauthorized')) {
        return actionFailure('AUTH_REQUIRED', 'Session expired. Please sign in again and try unlinking.');
      }
      return actionFailure('INTERNAL_ERROR', msg || 'Failed to unlink account');
    }
  }
);
