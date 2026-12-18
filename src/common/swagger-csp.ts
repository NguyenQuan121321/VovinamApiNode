/**
 * Strict default Content-Security-Policy directives for API routes (omits `'unsafe-inline'`,
 * overriding Helmet v8's default `style-src 'self' https: 'unsafe-inline'`).
 */
export function apiCsp() {
  return {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'"],
    objectSrc: ["'none'"],
    frameAncestors: ["'none'"],
  };
}

/**
 * Scoped Content-Security-Policy directives for Swagger UI (`/docs`, `/docs-json`)
 * when `SWAGGER_ENABLED=true`. Kept in a zero-dependency module so unit tests do
 * not need to load `AppModule`.
 */
export function swaggerCsp() {
  return {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
    imgSrc: ["'self'", 'data:', 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
    fontSrc: ["'self'", 'data:', 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
    workerSrc: ["'self'", 'blob:'],
  };
}
