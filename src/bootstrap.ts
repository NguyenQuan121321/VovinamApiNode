import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { json, urlencoded, type NextFunction, type Response } from 'express';
import type { Express } from 'express';
import { AppModule } from './app.module';
import { EnvService } from './config/env.service';
import { PinoLoggerService } from './logging/pino-logger.service';
import type { RequestWithRawBody } from './common/request-raw-body';
import { enrichOpenApiDocument } from './openapi/enrich-openapi';

/** Single source of the OpenAPI contract (used by bootstrap and scripts/generate-openapi.ts). */
export function buildOpenApiDocumentConfig() {
  return new DocumentBuilder()
    .setTitle('VovinamApiNode')
    .setDescription('Vovinam club management API')
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
}

// Swagger UI inlines scripts/styles and may load assets from a CDN; this relaxed
// CSP is scoped strictly to /docs and /docs-json when SWAGGER_ENABLED=true.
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

/**
 * Shared app factory used by main.ts AND the e2e suite so tests exercise the exact
 * production wiring (envelope, filters, helmet, pipes, prefix, Swagger gating).
 */
export async function createApp() {
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'], bodyParser: false });
  const env = app.get(EnvService);

  app.useLogger(app.get(PinoLoggerService));
  // Trust the first proxy hop (Render/nginx) so client IPs for rate limiting are real.
  (app.getHttpAdapter().getInstance() as Express).set('trust proxy', env.trustProxyHops);

  // The verify callback captures the untouched raw bytes so gateway webhook
  // signatures (plan 7.5) verify against exactly what the provider sent.
  app.use(
    json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as RequestWithRawBody).rawBody = buf;
      },
    }),
  );
  app.use(urlencoded({ extended: true, limit: '1mb' }));
  app.use(helmet());
  // Keep the API out of search indexes and casual crawlers: nothing here is meant for
  // public discovery, and Swagger (dev/staging only) must never be indexed either.
  app.use((_req: unknown, res: Response, next: NextFunction) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });
  if (env.corsOrigins.length > 0) {
    app.enableCors({ origin: env.corsOrigins, credentials: true });
  }
  app.setGlobalPrefix('api/v1', {
    exclude: [
      { path: 'healthz', method: RequestMethod.GET },
      { path: 'readyz', method: RequestMethod.GET },
      { path: 'version', method: RequestMethod.GET },
      { path: 'metrics', method: RequestMethod.GET },
    ],
  });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  app.enableShutdownHooks();

  if (env.swaggerEnabled) {
    app.use(
      ['/docs', '/docs-json'],
      helmet({ contentSecurityPolicy: { directives: swaggerCsp() } }),
    );
    SwaggerModule.setup(
      'docs',
      app,
      enrichOpenApiDocument(SwaggerModule.createDocument(app, buildOpenApiDocumentConfig())),
      {
        jsonDocumentUrl: 'docs-json',
      },
    );
  }

  return app;
}
