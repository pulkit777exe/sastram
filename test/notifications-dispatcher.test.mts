import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { NotificationType, Role } from '@prisma/client';
import { prisma } from '@/lib/infrastructure/prisma';
import { logger } from '@/lib/infrastructure/logger';
import { dispatch } from '@/modules/notifications/dispatcher';

describe('notifications/dispatcher: dispatch()', () => {
  let findManyStub: Mock;
  let createManyStub: Mock;
  let errorStub: Mock;
  let origCreateMany: typeof prisma.notification.createMany;
  let origFindMany: typeof prisma.user.findMany;

  beforeEach(() => {
    origCreateMany = prisma.notification.createMany;
    origFindMany = prisma.user.findMany;
    // Prisma 7 delegates are Proxies — sinon.stub doesn't reliably replace them, direct assignment does
    createManyStub = vi.fn().mockResolvedValue({ count: 0 }) as unknown as Mock;
    findManyStub = vi.fn().mockResolvedValue([]) as unknown as Mock;
    (prisma.notification as unknown as Record<string, unknown>).createMany = createManyStub as unknown as typeof prisma.notification.createMany;
    (prisma.user as unknown as Record<string, unknown>).findMany = findManyStub as unknown as typeof prisma.user.findMany;
    errorStub = vi.spyOn(logger, 'error');
  });

  afterEach(() => {
    (prisma.notification as unknown as Record<string, unknown>).createMany = origCreateMany as unknown as typeof prisma.notification.createMany;
    (prisma.user as unknown as Record<string, unknown>).findMany = origFindMany as unknown as typeof prisma.user.findMany;
    errorStub.mockRestore();
  });

  describe('recipients.userIds', () => {
    it('creates one row per userId with the given category and payload', async () => {
      await dispatch({
        recipients: { userIds: ['u1', 'u2'] },
        category: NotificationType.SYSTEM,
        title: 'Hello',
        message: 'World',
        data: { foo: 'bar' },
      });

      expect(createManyStub).toHaveBeenCalledOnce();
      const call = createManyStub.mock.calls[0]?.[0];
      if (!call) throw new Error('expected createMany call');
      expect(call.data).to.deep.equal([
        {
          userId: 'u1',
          type: NotificationType.SYSTEM,
          title: 'Hello',
          message: 'World',
          data: { foo: 'bar' },
        },
        {
          userId: 'u2',
          type: NotificationType.SYSTEM,
          title: 'Hello',
          message: 'World',
          data: { foo: 'bar' },
        },
      ]);
      expect(findManyStub).not.toHaveBeenCalled();
    });

    it('passes null data when none is supplied', async () => {
      await dispatch({
        recipients: { userIds: ['u1'] },
        category: NotificationType.INVITATION,
        title: 'Thread invitation',
      });

      const call = createManyStub.mock.calls[0]?.[0];
      if (!call) throw new Error('expected createMany call');
      expect(call.data[0]).to.include({
        userId: 'u1',
        type: NotificationType.INVITATION,
        title: 'Thread invitation',
        message: undefined,
        data: null,
      });
    });

    it('is a no-op when userIds is empty', async () => {
      await dispatch({
        recipients: { userIds: [] },
        category: NotificationType.SYSTEM,
        title: 'X',
      });
      expect(createManyStub).not.toHaveBeenCalled();
    });
  });

  describe('recipients.roles', () => {
    it('looks up active non-deleted users in the given roles and fans out', async () => {
      findManyStub.mockResolvedValue([{ id: 'mod-1' }, { id: 'admin-1' }]);

      await dispatch({
        recipients: { roles: [Role.MODERATOR, Role.ADMIN] },
        category: NotificationType.SYSTEM,
        title: 'Escalation',
        message: '3 reports pending > 24h',
        data: { reportIds: ['r1', 'r2'] },
      });

      expect(findManyStub).toHaveBeenCalledOnce();
      const findCall = findManyStub.mock.calls[0]?.[0];
      if (!findCall) throw new Error('expected findMany call');
      const whereArg = findCall.where;
      expect(whereArg.role.in).to.deep.equal([Role.MODERATOR, Role.ADMIN]);
      expect(whereArg.status).to.equal('ACTIVE');
      expect(whereArg.deletedAt).to.equal(null);

      expect(createManyStub).toHaveBeenCalledOnce();
      const rows = createManyStub.mock.calls[0]?.[0]?.data;
      if (!rows) throw new Error('expected createMany call');
      expect(rows).to.have.lengthOf(2);
      expect(rows[0]).to.include({ userId: 'mod-1', type: NotificationType.SYSTEM });
      expect(rows[1]).to.include({ userId: 'admin-1' });
    });

    it('is a no-op when no active users match the roles', async () => {
      findManyStub.mockResolvedValue([]);
      await dispatch({
        recipients: { roles: [Role.ADMIN] },
        category: NotificationType.SYSTEM,
        title: 'X',
      });
      expect(createManyStub).not.toHaveBeenCalled();
    });
  });

  describe('recipients.emails', () => {
    it('looks up users by email and fans out to matching ids', async () => {
      findManyStub.mockResolvedValue([{ id: 'u-lookup-1' }, { id: 'u-lookup-2' }]);

      await dispatch({
        recipients: { emails: ['a@example.com', 'b@example.com'] },
        category: NotificationType.SYSTEM,
        title: 'X',
      });

      expect(findManyStub).toHaveBeenCalledOnce();
      const findCall = findManyStub.mock.calls[0]?.[0];
      if (!findCall) throw new Error('expected findMany call');
      const whereArg = findCall.where;
      expect(whereArg.email.in).to.deep.equal(['a@example.com', 'b@example.com']);

      expect(createManyStub).toHaveBeenCalledOnce();
      const rows = createManyStub.mock.calls[0]?.[0]?.data;
      if (!rows) throw new Error('expected createMany call');
      expect(rows.map((r: { userId: string }) => r.userId)).to.deep.equal(['u-lookup-1', 'u-lookup-2']);
    });

    it('is a no-op when emails is empty', async () => {
      await dispatch({
        recipients: { emails: [] },
        category: NotificationType.SYSTEM,
        title: 'X',
      });
      expect(findManyStub).not.toHaveBeenCalled();
      expect(createManyStub).not.toHaveBeenCalled();
    });
  });

  describe('best-effort contract', () => {
    it('logs and swallows errors from createMany', async () => {
      createManyStub.mockRejectedValue(new Error('db down'));

      await dispatch({
        recipients: { userIds: ['u1'] },
        category: NotificationType.SYSTEM,
        title: 'X',
      });

      expect(errorStub).toHaveBeenCalledOnce();
      expect(errorStub.mock.calls[0]?.[0]).to.match(/notifications\.dispatcher/);
    });

    it('logs and swallows errors from the user lookup', async () => {
      findManyStub.mockRejectedValue(new Error('db down'));

      await dispatch({
        recipients: { roles: [Role.ADMIN] },
        category: NotificationType.SYSTEM,
        title: 'X',
      });

      expect(createManyStub).not.toHaveBeenCalled();
      expect(errorStub).toHaveBeenCalledOnce();
    });
  });
});
