import { auth, isAuthApiError } from '@/lib/services/auth';
import { NextRequest, NextResponse } from 'next/server';
import {ok, fail, HTTP_STATUS} from '@/lib/utils/api-response';
import { handleError } from '@/lib/utils/errors';
import { rateLimit } from '@/lib/services/rate-limit';
import { logger } from '@/lib/infrastructure/logger';
import { getRequestIp } from '@/lib/utils/request-ip';
import { z } from 'zod';

const forgetPasswordOtpSchema = z.object({
  email: z.string().email('Invalid email address'),
});

export async function POST(request: NextRequest) {
  try {
    const ip = getRequestIp(request);
    const rateLimitResult = await rateLimit({ key: `otp-forget:${ip}`, type: 'auth' });
    if (!rateLimitResult.success) {
      return NextResponse.json(fail('RATE_LIMITED', 'Too many requests. Please try again later.'), { status: HTTP_STATUS.RATE_LIMITED });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(fail('VALIDATION_ERROR', 'Invalid JSON body'), { status: HTTP_STATUS.BAD_REQUEST });
    }
    // Per-email limit after parse (IP check above runs pre-parse): rotating
    // IPs must not be able to email-bomb one address. A missing/non-string
    // email skips this and schema validation below reports the error.
    const rawEmail = (body as { email?: unknown } | null)?.email;
    const normalizedEmail = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
    if (normalizedEmail.length > 0 && normalizedEmail.length <= 254) {
      const emailRateLimitResult = await rateLimit({ key: `otp-forget:email:${normalizedEmail}`, type: 'auth' });
      if (!emailRateLimitResult.success) {
        return NextResponse.json(fail('RATE_LIMITED', 'Too many requests. Please try again later.'), { status: HTTP_STATUS.RATE_LIMITED });
      }
    }

    const validation = forgetPasswordOtpSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(fail('VALIDATION_ERROR', 'Invalid email address'), { status: HTTP_STATUS.BAD_REQUEST });
    }

    // TODO(enumeration): Better Auth 1.7.x requestPasswordResetEmailOTP returns
    // success for unknown accounts (it drops the pending OTP and responds
    // { success: true }); keep conservative generic responses here and avoid any
    // change that could regress the reset flow or leak existence via timing/status
    // differences.
    const data = await auth.api.requestPasswordResetEmailOTP({
      body: validation.data,
      headers: request.headers,
    });
    return NextResponse.json(ok(data));
  } catch (error) {
    if (isAuthApiError(error) && error.statusCode < HTTP_STATUS.INTERNAL) {
      return NextResponse.json(fail('INTERNAL_ERROR', 'Failed to send reset code'), { status: HTTP_STATUS.BAD_REQUEST });
    }
    logger.error('[forget-password:email-otp] unexpected failure', error);
    const handled = handleError(error);
    return NextResponse.json(fail(handled.code ?? 'INTERNAL_ERROR', handled.message), { status: handled.statusCode });
  }
}
