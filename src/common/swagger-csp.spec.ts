import helmet from 'helmet';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { apiCsp, swaggerCsp } from './swagger-csp';

function renderCspHeader(directives: Record<string, string[]>): string {
  const headers: Record<string, string> = {};
  const middleware = helmet({ contentSecurityPolicy: { directives } });
  const req = {} as IncomingMessage;
  const res = {
    setHeader(name: string, value: string | number | readonly string[]) {
      headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
      return this;
    },
    removeHeader() {
      return this;
    },
  } as unknown as ServerResponse;
  middleware(req, res, () => undefined);
  return headers['content-security-policy'] ?? '';
}

describe('swaggerCsp & apiCsp', () => {
  it('scopes relaxed Swagger CSP directives separately from strict API default Helmet policy', () => {
    const directives = swaggerCsp();
    expect(directives.defaultSrc).toEqual(["'self'"]);
    expect(directives.scriptSrc).toContain("'unsafe-inline'");
    expect(directives.styleSrc).toContain("'unsafe-inline'");
    expect(directives.imgSrc).toEqual([
      "'self'",
      'data:',
      'https://cdn.jsdelivr.net',
      'https://unpkg.com',
    ]);
    expect(directives.fontSrc).toEqual([
      "'self'",
      'data:',
      'https://cdn.jsdelivr.net',
      'https://unpkg.com',
    ]);
    expect(directives.workerSrc).toEqual(["'self'", 'blob:']);
  });

  it('produces strict API CSP without unsafe-inline while keeping Swagger UI functional', () => {
    const apiHeader = renderCspHeader(apiCsp());
    expect(apiHeader).toContain("script-src 'self'");
    expect(apiHeader).toContain("style-src 'self'");
    expect(apiHeader).toContain("frame-ancestors 'none'");
    expect(apiHeader).not.toContain("'unsafe-inline'");

    const docsHeader = renderCspHeader(swaggerCsp());
    expect(docsHeader).toContain("script-src 'self' 'unsafe-inline'");
    expect(docsHeader).toContain("style-src 'self' 'unsafe-inline'");
  });
});
