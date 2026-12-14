import { auth, isAuthApiError } from '@/lib/services/auth';
import { NextRequest, NextResponse } from 'next/server';
import {ok, fail, HTTP_STATUS} from '@/lib/utils/api-response';
import { handleError } from '@/lib/utils/errors';
import { logger } from '@/lib/infrastructure/logger';
import { rateLimit } from '@/lib/services/rate-limit';
import { getRequestIp } from '@/lib/utils/request-ip';
import { z } from 'zod';

const resetOtpSchema = z.object({
  email: z.string().email('Invalid email address'),
  otp: z.string().min(1, 'OTP is required'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

export async function POST(request: NextRequest) {
  try {
    const ip = getRequestIp(request);
    const rateLimitResult = await rateLimit({ key: `otp-reset:${ip}`, type: 'auth' });
    if (!rateLimitResult.success) {
      return NextResponse.json(fail('RATE_LIMITED', 'Too many attempts. Please try again later.'), { status: HTTP_STATUS.RATE_LIMITED });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(fail('VALIDATION_ERROR', 'Invalid JSON body'), { status: HTTP_STATUS.BAD_REQUEST });
    }
    // Per-email limit after parse (IP check above runs pre-parse), so OTP
    // guessing cannot rotate IPs against one address. A missing/non-string
    // email skips this and schema validation below reports the error.
    const rawEmail = (body as { email?: unknown } | null)?.email;
    const normalizedEmail = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
    if (normalizedEmail.length > 0 && normalizedEmail.length <= 254) {
      const emailRateLimitResult = await rateLimit({ key: `otp-reset:email:${normalizedEmail}`, type: 'auth' });
      if (!emailRateLimitResult.success) {
        return NextResponse.json(fail('RATE_LIMITED', 'Too many attempts. Please try again later.'), { status: HTTP_STATUS.RATE_LIMITED });
      }
    }

    const validation = resetOtpSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(fail('VALIDATION_ERROR', 'Email, OTP, and password are required'), { status: HTTP_STATUS.BAD_REQUEST });
    }

    const result = (await auth.api.resetPasswordEmailOTP({
      body: validation.data,
      headers: request.headers,
      returnHeaders: true,
    })) as { headers?: Headers; response: unknown };

    const next = NextResponse.json(ok(result.response));
    if (result.headers) {
      const setCookie = typeof result.headers.getSetCookie === 'function'
        ? result.headers.getSetCookie()
        : result.headers.get('set-cookie')
          ? [result.headers.get('set-cookie') as string]
          : [];
      for (const cookie of setCookie) next.headers.append('set-cookie', cookie);
    }
    return next;
  } catch (error) {
    if (isAuthApiError(error) && error.statusCode < HTTP_STATUS.INTERNAL) {
      return NextResponse.json(fail('VALIDATION_ERROR', 'Password reset failed'), { status: HTTP_STATUS.BAD_REQUEST });
    }
    logger.error('[reset-otp] unexpected failure', error);
    const handled = handleError(error);
    return NextResponse.json(fail(handled.code ?? 'INTERNAL_ERROR', handled.message), { status: handled.statusCode });
  }
}
