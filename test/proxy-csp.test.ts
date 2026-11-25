import { describe, it } from 'mocha';
import { expect } from 'chai';
import { buildCsp, getCspForPath } from '@/proxy';

describe('proxy CSP', () => {
  it('allows only the same-origin code-runner frame', () => {
    const csp = buildCsp('test-nonce');
    expect(csp).to.contain("frame-src 'self'");
  });

  it('disallows plugins via object-src none', () => {
    expect(buildCsp('test-nonce')).to.contain("object-src 'none'");
  });

  it('keeps clickjacking + MIME-sniffing guards', () => {
    const csp = buildCsp('test-nonce');
    expect(csp).to.contain("frame-ancestors 'none'");
    expect(csp).to.contain("base-uri 'self'");
    expect(csp).to.contain("form-action 'self'");
  });

  it('carries the request nonce in script-src', () => {
    expect(buildCsp('abc123')).to.contain("'nonce-abc123'");
  });

  it('allows Better Auth Infra identify/API hosts', () => {
    expect(buildCsp('abc123')).to.contain('https://*.better-auth.com');
  });

  it('returns sandbox CSP and always enforces it for code sandbox paths', () => {
    const sandbox = getCspForPath('/code-sandbox', 'abc123');
    expect(sandbox.isCodeSandbox).to.equal(true);
    expect(sandbox.headerName).to.equal('Content-Security-Policy');
    expect(sandbox.csp).to.contain("connect-src 'none'");
    expect(sandbox.csp).to.contain("script-src 'unsafe-inline' 'unsafe-eval'");

    const nested = getCspForPath('/code-sandbox/', 'abc123');
    expect(nested.isCodeSandbox).to.equal(true);
    expect(nested.headerName).to.equal('Content-Security-Policy');
  });

  it('includes nonce in app CSP returned for normal paths', () => {
    const app = getCspForPath('/dashboard', 'nonce123');
    expect(app.isCodeSandbox).to.equal(false);
    expect(app.csp).to.contain("'nonce-nonce123'");
    expect(['Content-Security-Policy', 'Content-Security-Policy-Report-Only']).to.include(app.headerName);
  });
});
