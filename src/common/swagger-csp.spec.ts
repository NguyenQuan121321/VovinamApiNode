import { swaggerCsp } from './swagger-csp';

describe('swaggerCsp', () => {
  it('scopes relaxed Swagger CSP directives separately from API default Helmet policy', () => {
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
});
