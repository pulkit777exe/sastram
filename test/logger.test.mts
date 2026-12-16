import { describe, it, expect, vi } from 'vitest';
import { generateRequestId, logger, scrub, safeContext } from '../lib/infrastructure/logger';
import { runWithRequestContext } from '../lib/observability/request-context';

describe('Logger', () => {
  describe('generateRequestId', () => {
    it('should generate a string starting with req_', () => {
      const id = generateRequestId();
      expect(id).to.be.a('string');
      expect(id.startsWith('req_')).to.be.true;
    });

    it('should produce unique values across calls', () => {
      const ids = new Set(Array.from({ length: 100 }, () => generateRequestId()));
      expect(ids.size).to.equal(100);
    });

    it('should produce consistent length', () => {
      const ids = Array.from({ length: 10 }, () => generateRequestId());
      const firstId = ids[0];
      if (!firstId) throw new Error('expected generated ids');
      const length = firstId.length;
      ids.forEach((id) => expect(id.length).to.equal(length));
    });
  });

  describe('scrub — secret key redaction', () => {
    it('redacts object values whose keys match secret patterns', () => {
      const out = scrub({
        apiKey: 'sk_live_12345',
        password: 'hunter2',
        token: 'abc.def.ghi',
        user: 'bob',
      }) as Record<string, unknown>;
      expect(out.apiKey).to.equal('[REDACTED]');
      expect(out.password).to.equal('[REDACTED]');
      expect(out.token).to.equal('[REDACTED]');
      expect(out.user).to.equal('bob');
    });

    it('redacts nested secret keys', () => {
      const out = scrub({ auth: { secret: 'topsecret', ok: 1 } }) as Record<string, unknown>;
      expect((out.auth as Record<string, unknown>).secret).to.equal('[REDACTED]');
      expect((out.auth as Record<string, unknown>).ok).to.equal(1);
    });

    it('redacts case-insensitive secret keys', () => {
      const out = scrub({ API_KEY: 'x', Authorization: 'y' }) as Record<string, unknown>;
      expect(out.API_KEY).to.equal('[REDACTED]');
      expect(out.Authorization).to.equal('[REDACTED]');
    });

    it('scrubs metadata objects (no bypass)', () => {
      const meta = { nested: { token: 'leak' } };
      const out = scrub({ metadata: meta }) as Record<string, unknown>;
      expect((out.metadata as Record<string, Record<string, unknown>> | undefined)?.nested?.token).to.equal('[REDACTED]');
    });
  });

  describe('scrub — JWT / opaque string redaction', () => {
    it('redacts JWT-like strings', () => {
      const jwt = 'aaaaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbb.cccccccccccccccccccc';
      const out = scrub(jwt);
      expect(out).to.equal('[REDACTED]');
    });

    it('leaves ordinary strings intact', () => {
      expect(scrub('hello world')).to.equal('hello world');
    });
  });

  describe('scrub — Bearer token redaction', () => {
    it('redacts Bearer tokens inside free-form text', () => {
      const out = scrub('Authorization: Bearer abc123XYZ.tokenhere') as string;
      expect(out).to.equal('Authorization: Bearer [REDACTED]');
    });
  });

  describe('scrub — email masking', () => {
    it('masks the local part of an email', () => {
      expect(scrub('jane.doe@example.com')).to.equal('j*******@example.com');
    });

    it('masks emails embedded in log messages', () => {
      expect(scrub('Queued email job (welcome) for jane.doe@example.com')).to.equal(
        'Queued email job (welcome) for j*******@example.com'
      );
    });

    it('masks every email in a message', () => {
      expect(scrub('a@b.com invited c@d.com')).to.equal('a*@b.com invited c*@d.com');
    });

    it('does not alter non-email strings', () => {
      expect(scrub('no email here')).to.equal('no email here');
    });
  });

  describe('scrub — circular references', () => {
    it('replaces circular references with [Circular]', () => {
      const obj: Record<string, unknown> = {};
      obj.self = obj;
      const out = scrub(obj) as Record<string, unknown>;
      expect(out.self).to.equal('[Circular]');
    });
  });

  describe('scrub — arrays', () => {
    it('recurses into array elements', () => {
      const out = scrub([{ password: 'x' }, 'Bearer tok12345678']) as unknown[];
      expect((out[0] as Record<string, unknown>).password).to.equal('[REDACTED]');
      expect(out[1]).to.equal('Bearer [REDACTED]');
    });
  });

  describe('scrub — Error instances', () => {
    const makeError = () =>
      new Error('boom for jane.doe@example.com Bearer abcdefgh12345678');

    it('serializes a bare Error (name/message/stack), redacted', () => {
      const out = scrub(makeError()) as Record<string, unknown>;
      expect(out.name).to.equal('Error');
      expect(out.message).to.equal('boom for j*******@example.com Bearer [REDACTED]');
      expect(out.stack).to.be.a('string');
      expect(out.stack as string).to.contain('boom for j*******@example.com Bearer [REDACTED]');
      expect(out.stack as string).to.not.contain('jane.doe');
      expect(out.stack as string).to.not.contain('abcdefgh12345678');
    });

    it('redacts a JWT-like Error message', () => {
      const jwt = 'aaaaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbb.cccccccccccccccccccc';
      const out = scrub(new Error(jwt)) as Record<string, unknown>;
      expect(out.name).to.equal('Error');
      expect(out.message).to.equal('[REDACTED]');
    });

    it('serializes an Error nested in an object', () => {
      const out = scrub({ error: makeError(), ok: 1 }) as Record<string, unknown>;
      const nested = out.error as Record<string, unknown>;
      expect(nested.name).to.equal('Error');
      expect(nested.message).to.equal('boom for j*******@example.com Bearer [REDACTED]');
      expect(nested.stack as string).to.contain('Error: boom');
      expect(out.ok).to.equal(1);
    });

    it('serializes a bare Error arg via safeContext', () => {
      const out = safeContext([makeError()]) as Record<string, unknown>;
      expect(out.name).to.equal('Error');
      expect(out.message).to.equal('boom for j*******@example.com Bearer [REDACTED]');
      expect(out.stack as string).to.contain('boom');
    });

    it('serializes an Error in an array arg via safeContext', () => {
      const out = safeContext([[makeError()]]) as Record<string, unknown>;
      const item = out['0'] as Record<string, unknown>;
      expect(item.name).to.equal('Error');
      expect(item.message).to.equal('boom for j*******@example.com Bearer [REDACTED]');
      expect(item.stack as string).to.contain('boom');
      const arrOut = scrub([makeError()]) as Record<string, unknown>[];
      expect(arrOut[0]?.message).to.equal('boom for j*******@example.com Bearer [REDACTED]');
    });
  });

  describe('safeContext', () => {
    it('returns empty object when no args provided', () => {
      expect(safeContext([])).to.deep.equal({});
    });

    it('merges and scrubs object args', () => {
      const out = safeContext([{ email: 'a@b.com' }, { apiKey: 's' }]) as Record<string, unknown>;
      expect(out.apiKey).to.equal('[REDACTED]');
      expect(out.email).to.equal('a*@b.com');
    });
  });

  describe('logger output (pino JSON lines)', () => {
    function captureLogs(fn: () => void): { raw: string; parsed: Record<string, unknown> }[] {
      const chunks: string[] = [];
      const spy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(((chunk: unknown) => {
          chunks.push(String(chunk));
          return true;
        }) as typeof process.stdout.write);
      try {
        fn();
      } finally {
        spy.mockRestore();
      }
      return chunks
        .join('')
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((raw) => ({ raw, parsed: JSON.parse(raw) as Record<string, unknown> }));
    }

    it('emits one JSON line per call with level, ISO time and scrubbed msg/context', () => {
      const [line] = captureLogs(() => {
        logger.info('Queued for jane.doe@example.com', { userId: 'u1', apiKey: 'sk_live_12345' });
      });
      if (!line) throw new Error('expected captured log line');
      expect(line.parsed.level).to.equal(30);
      expect(line.parsed.msg).to.equal('Queued for j*******@example.com');
      expect(line.parsed.userId).to.equal('u1');
      expect(line.parsed.apiKey).to.equal('[REDACTED]');
      expect(line.parsed.time).to.be.a('string');
      expect(Number.isNaN(Date.parse(line.parsed.time as string))).to.be.false;
      expect(line.parsed.pid).to.equal(undefined);
      expect(line.parsed.hostname).to.equal(undefined);
      expect(line.raw).to.not.contain('jane.doe');
      expect(line.raw).to.not.contain('sk_live_12345');
    });

    it('serializes a bare Error under err, redacted', () => {
      const err = new Error('boom for jane.doe@example.com Bearer abcdefgh12345678');
      const [line] = captureLogs(() => logger.error('failed', err));
      if (!line) throw new Error('expected captured log line');
      expect(line.parsed.level).to.equal(50);
      expect(line.parsed.msg).to.equal('failed');
      const serialized = line.parsed.err as Record<string, unknown>;
      expect(serialized.name).to.equal('Error');
      expect(serialized.message).to.equal('boom for j*******@example.com Bearer [REDACTED]');
      expect(serialized.stack as string).to.contain('boom for j*******@example.com Bearer [REDACTED]');
      expect(line.raw).to.not.contain('jane.doe');
      expect(line.raw).to.not.contain('abcdefgh12345678');
    });

    it('injects the AsyncLocalStorage requestId via the mixin', () => {
      const [line] = captureLogs(() => {
        runWithRequestContext('req_test1234', () => logger.info('inside request'));
      });
      if (!line) throw new Error('expected captured log line');
      expect(line.parsed.requestId).to.equal('req_test1234');
    });

    it('does not crash on circular context and redacts secrets', () => {
      const circ: Record<string, unknown> = { ok: 1, token: 'should-not-appear' };
      circ.self = circ;
      const [line] = captureLogs(() => logger.info('ctx', circ));
      if (!line) throw new Error('expected captured log line');
      expect(line.parsed.ok).to.equal(1);
      expect(line.parsed.token).to.equal('[REDACTED]');
      expect(line.raw).to.contain('[Circular]');
      expect(line.raw).to.not.contain('should-not-appear');
    });
  });
});

