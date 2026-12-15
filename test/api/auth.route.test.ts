import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from 'vitest';
import { resetEnvCache } from '@/lib/config/env';

describe('Auth Service', function () {
  describe('Configuration', function () {
    it('should export auth object', async function () {
      const { auth } = await import('@/lib/services/auth');
      expect(auth).to.exist;
    });

    it('should have emailAndPassword configured', async function () {
      const { auth } = await import('@/lib/services/auth');
      expect(auth.options.emailAndPassword).to.exist;
      expect(auth.options.emailAndPassword.enabled).to.equal(true);
    });

    it('should have baseURL configured', async function () {
      const { auth } = await import('@/lib/services/auth');
      expect(auth.options.baseURL).to.be.a('string');
      expect(auth.options.baseURL).to.have.length.greaterThan(0);
    });

    it('should have secret configured', async function () {
      const { auth } = await import('@/lib/services/auth');
      expect(auth.options.secret).to.be.a('string');
      expect(auth.options.secret).to.have.length.greaterThanOrEqual(32);
    });
  });

  describe('Social Providers', function () {
    it('should configure social providers when env vars are set', async function () {
      const { auth } = await import('@/lib/services/auth');
      expect(auth.options.socialProviders).to.be.an('object');
    });

    it('should have google provider configured from env', async function () {
      const { auth } = await import('@/lib/services/auth');
      if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
        expect(auth.options.socialProviders).to.have.property('google');
        expect(auth.options.socialProviders.google).to.have.property('clientId');
        expect(auth.options.socialProviders.google).to.have.property('clientSecret');
      }
    });

    it('should have github provider configured from env', async function () {
      const { auth } = await import('@/lib/services/auth');
      if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) {
        expect(auth.options.socialProviders).to.have.property('github');
        expect(auth.options.socialProviders.github).to.have.property('clientId');
        expect(auth.options.socialProviders.github).to.have.property('clientSecret');
      }
    });

    it('should validate google provider requires both id and secret', async () => {
      const originalId = process.env.GOOGLE_CLIENT_ID;
      const originalSecret = process.env.GOOGLE_CLIENT_SECRET;

      process.env.GOOGLE_CLIENT_ID = 'test-only-id';
      delete process.env.GOOGLE_CLIENT_SECRET;
      // Reset the validated-env caches and the module registry so the
      // re-imported auth module below validates fresh values.
      resetEnvCache();
      vi.resetModules();

      try {
        await expect(import('@/lib/services/auth')).rejects.toThrow(
          /GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured together/
        );
      } finally {
        if (originalId !== undefined) {
          process.env.GOOGLE_CLIENT_ID = originalId;
        } else {
          delete process.env.GOOGLE_CLIENT_ID;
        }
        if (originalSecret !== undefined) {
          process.env.GOOGLE_CLIENT_SECRET = originalSecret;
        } else {
          delete process.env.GOOGLE_CLIENT_SECRET;
        }
        resetEnvCache();
        vi.resetModules();
      }
    });

    it('should validate github provider requires both id and secret', async () => {
      const originalId = process.env.GITHUB_CLIENT_ID;
      const originalSecret = process.env.GITHUB_CLIENT_SECRET;

      process.env.GITHUB_CLIENT_ID = 'test-only-id';
      delete process.env.GITHUB_CLIENT_SECRET;
      // Reset the validated-env caches and the module registry so the
      // re-imported auth module below validates fresh values.
      resetEnvCache();
      vi.resetModules();

      try {
        await expect(import('@/lib/services/auth')).rejects.toThrow(
          /GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must be configured together/
        );
      } finally {
        if (originalId !== undefined) {
          process.env.GITHUB_CLIENT_ID = originalId;
        } else {
          delete process.env.GITHUB_CLIENT_ID;
        }
        if (originalSecret !== undefined) {
          process.env.GITHUB_CLIENT_SECRET = originalSecret;
        } else {
          delete process.env.GITHUB_CLIENT_SECRET;
        }
        resetEnvCache();
        vi.resetModules();
      }
    });
  });

  describe('OTP Logging Behavior', { timeout: 10000 }, function () {
    let infoStub: Mock;
    let debugStub: Mock;


    beforeEach(async function () {
      // Import logger dynamically: earlier describes call vi.resetModules(),
      // so a statically-bound logger could be a stale instance and the
      // re-imported auth module's plugin would log through a fresh one.
      const { logger } = await import('@/lib/infrastructure/logger');
      infoStub = vi.spyOn(logger, 'info');
      debugStub = vi.spyOn(logger, 'debug');
    });

    afterEach(function () {
      infoStub.mockRestore();
      debugStub.mockRestore();
    });

    it('should log masked OTP in development mode (never raw)', async function () {
      const originalEnv = process.env.NODE_ENV;

      (process.env as unknown as Record<string, string | undefined>).NODE_ENV = 'development';

      try {
        const { auth } = await import('@/lib/services/auth');
        const otpPlugin = auth.options.plugins?.find(
          (p: Record<string, unknown>) => p.id === 'email-otp'
        );

        if (otpPlugin && typeof otpPlugin === 'object' && 'options' in otpPlugin) {
          const opts = otpPlugin.options as Record<string, unknown>;
          if (typeof opts.sendVerificationOTP === 'function') {
            await (opts.sendVerificationOTP as (args: unknown) => Promise<void>)({
              email: 'test@example.com',
              otp: '123456',
              type: 'sign-in',
            });

            expect(infoStub.mock.calls.some((call) => /123456/.test(String(call[0])))).to.equal(false);
            expect(debugStub.mock.calls.some((call) => /\*\*\*56/.test(String(call[0])))).to.equal(true);
          }
        }
      } finally {
        // Assigning undefined would store the string "undefined" — delete instead.
        if (originalEnv === undefined) {
          delete (process.env as unknown as Record<string, string | undefined>).NODE_ENV;
        } else {
          (process.env as unknown as Record<string, string | undefined>).NODE_ENV = originalEnv;
        }
      }
    });

    it('should not log OTP in production mode', async function () {
      const mutableEnv = process.env as Record<string, string | undefined>;
      const originalEnv = mutableEnv.NODE_ENV;
      const originalQstashDev = mutableEnv.QSTASH_DEV;

      mutableEnv.NODE_ENV = 'production';
      // The real production validator rejects QSTASH_DEV; keep the simulated
      // production environment internally consistent.
      mutableEnv.QSTASH_DEV = 'false';

      try {
        const { auth } = await import('@/lib/services/auth');
        const otpPlugin = auth.options.plugins?.find(
          (p: Record<string, unknown>) => p.id === 'email-otp'
        );

        if (otpPlugin && typeof otpPlugin === 'object' && 'options' in otpPlugin) {
          const opts = otpPlugin.options as Record<string, unknown>;
          if (typeof opts.sendVerificationOTP === 'function') {
            try {
              await (opts.sendVerificationOTP as (args: unknown) => Promise<void>)({
                email: 'test@example.com',
                otp: '654321',
                type: 'sign-in',
              });
            } catch {
              // This test asserts logging only. In the simulated production
              // environment the QStash publish can fail (loopback destination),
              // and production correctly rethrows instead of reporting success.
            }

            expect(infoStub.mock.calls.some((call) => /654321/.test(String(call[0])))).to.equal(false);
            expect(debugStub.mock.calls.some((call) => /654321/.test(String(call[0])))).to.equal(false);
          }
        }
      } finally {
        // Assigning undefined would store the string "undefined" — delete instead.
        if (originalEnv === undefined) {
          delete mutableEnv.NODE_ENV;
        } else {
          mutableEnv.NODE_ENV = originalEnv;
        }
        if (originalQstashDev === undefined) {
          delete mutableEnv.QSTASH_DEV;
        } else {
          mutableEnv.QSTASH_DEV = originalQstashDev;
        }
      }
    });
  });
});

describe('Auth Route', function () {
  it('should export GET handler', async function () {
    const route = await import('@/app/api/auth/[...all]/route');
    expect(route.GET).to.be.a('function');
  });

  it('should export POST handler', async function () {
    const route = await import('@/app/api/auth/[...all]/route');
    expect(route.POST).to.be.a('function');
  });
});
