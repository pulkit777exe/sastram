import { describe, it, afterEach, expect, vi, type Mock } from 'vitest';
import { aiService } from '@/lib/ai';
import { resetEnvCache } from '@/lib/config/env';
import { moderateImageUpload } from '@/lib/services/image-moderation';

// Hoisted delegator slots for the function imports of image-moderation.
// (aiService.moderateImageContent is assigned directly on the singleton in
// load(), matching the message-moderation-gate pattern.)
const imageModMocks = vi.hoisted(() => ({
  del: null as Mock | null,
  consumeQuota: null as Mock | null,
  consumeSpendCap: null as Mock | null,
}));

vi.mock('@vercel/blob', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vercel/blob')>();
  return {
    ...actual,
    del: (...args: unknown[]) => imageModMocks.del!(...args),
  };
});

vi.mock('@/lib/services/daily-quota', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/daily-quota')>();
  return {
    ...actual,
    consumeQuota: (...args: unknown[]) => imageModMocks.consumeQuota!(...args),
  };
});

vi.mock('@/lib/services/ai-spend-cap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/ai-spend-cap')>();
  return {
    ...actual,
    consumeSpendCap: (...args: unknown[]) => imageModMocks.consumeSpendCap!(...args),
  };
});

describe('image moderation', () => {
  const originalModerate = aiService.moderateImageContent;
  const originalEnabled = process.env.CONTENT_MODERATION_ENABLED;

  function load(options: {
    del: Mock;
    consumeQuota: Mock;
    consumeSpendCap: Mock;
    moderateImageContent: Mock;
    moderationEnabled?: boolean;
  }) {
    imageModMocks.del = options.del;
    imageModMocks.consumeQuota = options.consumeQuota;
    imageModMocks.consumeSpendCap = options.consumeSpendCap;
    (aiService as unknown as { moderateImageContent: Mock }).moderateImageContent =
      options.moderateImageContent;
    process.env.CONTENT_MODERATION_ENABLED = (options.moderationEnabled ?? true) ? 'true' : 'false';
    resetEnvCache();
    return { moderateImageUpload };
  }

  afterEach(() => {
    (aiService as unknown as { moderateImageContent: typeof originalModerate }).moderateImageContent =
      originalModerate;
    if (originalEnabled === undefined) delete process.env.CONTENT_MODERATION_ENABLED;
    else process.env.CONTENT_MODERATION_ENABLED = originalEnabled;
    resetEnvCache();
    imageModMocks.del = null;
    imageModMocks.consumeQuota = null;
    imageModMocks.consumeSpendCap = null;
    vi.restoreAllMocks();
  });

  it('fails closed and deletes the blob when classification is UNKNOWN', async () => {
    const del = vi.fn().mockResolvedValue(undefined);
    const consumeQuota = vi.fn().mockResolvedValue({ allowed: true, remaining: 19 });
    const consumeSpendCap = vi.fn().mockResolvedValue({ allowed: true, remaining: 1 });
    const moderateImageContent = vi.fn().mockResolvedValue({
      classification: 'UNKNOWN',
      confidence: 0,
      reason: 'provider uncertainty',
    });

    const { moderateImageUpload } = load({
      del,
      consumeQuota,
      consumeSpendCap,
      moderateImageContent,
    });

    const url = 'https://blob.example/unverified.png';
    const result = await moderateImageUpload(url, 'IMAGE', 'user-1');

    expect(result.allowed).to.equal(false);
    expect(result.reason).to.contain('Image rejected');
    expect(del).toHaveBeenCalledOnce();
    expect(del).toHaveBeenCalledWith(url);
    expect(consumeQuota).toHaveBeenCalledOnce();
    expect(consumeQuota).toHaveBeenCalledWith('image', { userId: 'user-1' });
  });

  it('does not call the provider or consume quota when moderation is disabled', async () => {
    const del = vi.fn().mockResolvedValue(undefined);
    const consumeQuota = vi.fn();
    const consumeSpendCap = vi.fn();
    const moderateImageContent = vi.fn();

    const { moderateImageUpload } = load({
      del,
      consumeQuota,
      consumeSpendCap,
      moderateImageContent,
      moderationEnabled: false,
    });

    const result = await moderateImageUpload('https://blob.example/safe.png', 'IMAGE', 'user-1');

    expect(result).to.deep.equal({ allowed: true });
    expect(consumeQuota).not.toHaveBeenCalled();
    expect(moderateImageContent).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });
});
