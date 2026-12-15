import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { NextRequest } from 'next/server';
import { AppError } from '@/lib/utils/errors';

// Hoisted delegator slots replacing the old require.cache stubbing of
// job-dedup / registry / logger (which cannot intercept Vitest's ESM graph).
const jobMocks = vi.hoisted(() => ({
  deduplicateJob: null as Mock | null,
  releaseJobDedup: null as Mock | null,
  completeJobDedup: null as Mock | null,
  handler: null as Mock | null,
}));

vi.mock('@/lib/services/job-dedup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/job-dedup')>();
  return {
    ...actual,
    deduplicateJob: (...args: unknown[]) => jobMocks.deduplicateJob!(...args),
    releaseJobDedup: (...args: unknown[]) => jobMocks.releaseJobDedup!(...args),
    completeJobDedup: (...args: unknown[]) => jobMocks.completeJobDedup!(...args),
  };
});

vi.mock('@/lib/queue/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/queue/registry')>();
  return {
    ...actual,
    jobHandlers: {
      'test-job': (...args: unknown[]) => jobMocks.handler!(...args),
    },
  };
});

vi.mock('@/lib/infrastructure/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/infrastructure/logger')>();
  return {
    ...actual,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
  };
});

import { POST } from '@/app/api/jobs/route';

function buildJobRequest(messageId: string): NextRequest {
  return new NextRequest(new URL('/api/jobs', 'http://localhost:3000'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'upstash-message-id': messageId,
    },
    body: JSON.stringify({ jobType: 'test-job', payload: {} }),
  });
}

describe('POST /api/jobs retry integrity', () => {
  let dedupStub: Mock;
  let releaseStub: Mock;
  let completeStub: Mock;
  let handlerStub: Mock;
  let savedSigningKey: string | undefined;
  let savedNextSigningKey: string | undefined;
  let savedNodeEnv: string | undefined;

  // Next's ProcessEnv types mark NODE_ENV read-only; this test mutates it on purpose.
  const mutableEnv = process.env as Record<string, string | undefined>;

  let savedQstashDev: string | undefined;

  beforeEach(() => {
    savedSigningKey = process.env.QSTASH_CURRENT_SIGNING_KEY;
    savedNextSigningKey = process.env.QSTASH_NEXT_SIGNING_KEY;
    savedNodeEnv = mutableEnv.NODE_ENV;
    savedQstashDev = process.env.QSTASH_DEV;
    // No signing key + explicit QSTASH_DEV → signature verification is skipped (fail-closed otherwise).
    delete process.env.QSTASH_CURRENT_SIGNING_KEY;
    delete process.env.QSTASH_NEXT_SIGNING_KEY;
    mutableEnv.NODE_ENV = 'test';
    process.env.QSTASH_DEV = 'true';

    dedupStub = vi.fn().mockResolvedValue(true);
    releaseStub = vi.fn().mockResolvedValue(true);
    completeStub = vi.fn().mockResolvedValue(true);
    handlerStub = vi.fn().mockResolvedValue({ ok: true });

    jobMocks.deduplicateJob = dedupStub;
    jobMocks.releaseJobDedup = releaseStub;
    jobMocks.completeJobDedup = completeStub;
    jobMocks.handler = handlerStub;
  });

  afterEach(() => {
    if (savedSigningKey === undefined) delete process.env.QSTASH_CURRENT_SIGNING_KEY;
    else process.env.QSTASH_CURRENT_SIGNING_KEY = savedSigningKey;
    if (savedNextSigningKey === undefined) delete process.env.QSTASH_NEXT_SIGNING_KEY;
    else process.env.QSTASH_NEXT_SIGNING_KEY = savedNextSigningKey;
    if (savedNodeEnv === undefined) delete mutableEnv.NODE_ENV;
    else mutableEnv.NODE_ENV = savedNodeEnv;
    if (savedQstashDev === undefined) delete process.env.QSTASH_DEV;
    else process.env.QSTASH_DEV = savedQstashDev;

    jobMocks.deduplicateJob = null;
    jobMocks.releaseJobDedup = null;
    jobMocks.completeJobDedup = null;
    jobMocks.handler = null;
  });

  it('releases the dedup claim on a retryable failure so the QStash retry re-executes', async () => {
    handlerStub.mockRejectedValue(new Error('transient provider failure'));

    const res = await POST(buildJobRequest('msg-retryable'));

    expect(res.status).to.equal(500);
    expect(releaseStub).toHaveBeenCalledOnce(); expect(releaseStub).toHaveBeenCalledWith('msg-retryable');
  });

  it('keeps the claim on AppError — terminal failures are not retried', async () => {
    handlerStub.mockRejectedValue(new AppError('bad payload', 'VALIDATION_ERROR', 400));

    const res = await POST(buildJobRequest('msg-terminal'));

    expect(res.status).to.equal(200);
    expect(releaseStub).not.toHaveBeenCalled();
    expect(completeStub).toHaveBeenCalledOnce(); expect(completeStub).toHaveBeenCalledWith('msg-terminal');
  });

  it('does not run the handler or release the claim on duplicate delivery', async () => {
    dedupStub.mockResolvedValue(false);

    const res = await POST(buildJobRequest('msg-duplicate'));
    const body = await res.json();

    expect(res.status).to.equal(200);
    expect(body).to.deep.equal({ ok: true, duplicate: true });
    expect(handlerStub).not.toHaveBeenCalled();
    expect(releaseStub).not.toHaveBeenCalled();
    expect(completeStub).not.toHaveBeenCalled();
  });

  it('marks a successful job completed for the full dedup window', async () => {
    const res = await POST(buildJobRequest('msg-success'));

    expect(res.status).to.equal(200);
    expect(completeStub).toHaveBeenCalledOnce(); expect(completeStub).toHaveBeenCalledWith('msg-success');
  });
});
