import { describe, it, afterEach, expect } from 'vitest';
import { sendEmail } from '@/lib/services/email';
import { resetEnqueueJobStub, stubEnqueueJob } from '@/test/support/mock-queue-state';

type EnqueueJobFn = (jobType: string, payload: unknown) => Promise<{ status: string; ok: boolean }>;

describe('sendEmail queue failures', () => {
  afterEach(() => {
    resetEnqueueJobStub();
  });

  function loadEmail(enqueueJob: EnqueueJobFn) {
    stubEnqueueJob(enqueueJob as never);
    return { sendEmail };
  }

  it('throws when the email job was not queued or executed', async () => {
    const { sendEmail } = loadEmail(async () => ({ status: 'dropped', ok: false }));

    let thrown: unknown;
    try {
      await sendEmail({ to: 'user@example.com', subject: 'Your code', text: '123456', type: 'otp-sign-in' });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).to.be.instanceOf(Error);
    expect((thrown as Error).message).to.contain('Failed to enqueue otp-sign-in email');
  });

  it('returns a receipt when the job was published or ran inline', async () => {
    const { sendEmail } = loadEmail(async () => ({ status: 'published', ok: true }));

    const result = await sendEmail({ to: 'user@example.com', subject: 'Welcome', text: 'Hello' });

    expect(result.id).to.match(/^email-/);
  });
});
