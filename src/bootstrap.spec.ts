import { swaggerCsp } from './bootstrap';

describe('bootstrap security defaults', () => {
  it('scopes relaxed Swagger CSP directives separately from API default Helmet policy', () => {
    const directives = swaggerCsp();
    expect(directives.defaultSrc).toEqual(["'self'"]);
    expect(directives.scriptSrc).toContain("'unsafe-inline'");
    expect(directives.workerSrc).toEqual(["'self'", 'blob:']);
  });
});
