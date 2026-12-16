import { describe, it, afterEach, expect, vi, type Mock } from 'vitest';
import type { NextRequest } from 'next/server';
import { mockRequest } from '../helpers';

interface AttachmentRow {
  id: string;
  url: string;
  messageId: string;
}

// Hoisted delegator slots: vi.mock factories read these on every call, so
// loadRoute() can swap per-test fakes without reloading the route module.
const blobMocks = vi.hoisted(() => ({
  findMany: null as Mock | null,
  deleteMany: null as Mock | null,
  del: null as Mock | null,
}));

vi.mock('@/lib/infrastructure/prisma', () => ({
  prisma: {
    attachment: {
      findMany: (...args: unknown[]) => blobMocks.findMany!(...args),
      deleteMany: (...args: unknown[]) => blobMocks.deleteMany!(...args),
    },
  },
}));

vi.mock('@vercel/blob', () => ({
  del: (...args: unknown[]) => blobMocks.del!(...args),
}));

vi.mock('@/lib/middleware/cron-auth', () => ({
  verifyCronAuth: () => null,
}));

vi.mock('@/lib/infrastructure/logger', () => ({
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
}));

import { GET } from '@/app/api/cron/cleanup-blobs/route';

function loadRoute(options: {
  attachments?: AttachmentRow[];
  findMany?: Mock;
  del: Mock;
}): { GET: (req: NextRequest) => Promise<Response>; findMany: Mock; deleteMany: Mock } {
  const attachments = options.attachments ?? [];
  const findMany = options.findMany ?? vi.fn().mockResolvedValue(attachments);
  const deleteMany = vi.fn().mockResolvedValue({ count: attachments.length });

  blobMocks.findMany = findMany;
  blobMocks.deleteMany = deleteMany;
  blobMocks.del = options.del;
  return { GET, findMany, deleteMany };
}

describe('GET /api/cron/cleanup-blobs', () => {
  afterEach(() => {
    blobMocks.findMany = null;
    blobMocks.deleteMany = null;
    blobMocks.del = null;
  });

  it('deletes only the rows whose blob removal succeeded', async () => {
    const rows: AttachmentRow[] = [
      { id: 'att-fail', url: 'https://blob.example/fail.png', messageId: 'msg-1' },
      { id: 'att-ok', url: 'https://blob.example/ok.png', messageId: 'msg-1' },
    ];
    const del = vi.fn().mockImplementation(async (url: string) => {
      if (url === rows[0]?.url) throw new Error('blob store unavailable');
      return undefined;
    });

    const { GET, findMany, deleteMany } = loadRoute({ attachments: rows, del });
    const res = await GET(mockRequest('/api/cron/cleanup-blobs'));
    const body = await res.json();

    expect(res.status).to.equal(500);
    expect(body.error?.code).to.equal('INTERNAL_ERROR');
    expect(deleteMany).toHaveBeenCalledOnce();
    expect(deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['att-ok'] } } });
    expect(findMany).toHaveBeenCalledOnce();
    expect(del).toHaveBeenCalledTimes(2);
  });

  it('keeps every record and returns non-200 when all blob removals fail', async () => {
    const rows: AttachmentRow[] = [{ id: 'att-1', url: 'https://blob.example/1.png', messageId: 'msg-1' }];
    const del = vi.fn().mockRejectedValue(new Error('blob store unavailable'));

    const { GET, deleteMany } = loadRoute({ attachments: rows, del });
    const res = await GET(mockRequest('/api/cron/cleanup-blobs'));
    const body = await res.json();

    expect(res.status).to.equal(500);
    expect(body.error?.code).to.equal('INTERNAL_ERROR');
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('removes records and returns 200 when every blob removal succeeds', async () => {
    const rows: AttachmentRow[] = [
      { id: 'att-1', url: 'https://blob.example/1.png', messageId: 'msg-1' },
      { id: 'att-2', url: 'https://blob.example/2.png', messageId: 'msg-1' },
    ];
    const del = vi.fn().mockResolvedValue(undefined);

    const { GET, deleteMany } = loadRoute({ attachments: rows, del });
    const res = await GET(mockRequest('/api/cron/cleanup-blobs'));
    const body = await res.json();

    expect(res.status).to.equal(200);
    expect(body.success).to.equal(true);
    expect(body.data).to.deep.equal({ deleted: 2, blobsRemoved: 2 });
    expect(deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['att-1', 'att-2'] } } });
  });

  it('returns non-200 when the attachment query itself fails', async () => {
    const del = vi.fn();
    const findMany = vi.fn().mockRejectedValue(new Error('db down'));

    const { GET } = loadRoute({ del, findMany });
    const res = await GET(mockRequest('/api/cron/cleanup-blobs'));
    const body = await res.json();

    expect(res.status).to.equal(500);
    expect(body.error?.code).to.equal('INTERNAL_ERROR');
    expect(del).not.toHaveBeenCalled();
  });
});
