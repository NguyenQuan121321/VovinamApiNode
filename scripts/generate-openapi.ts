process.env.SWAGGER_ENABLED = 'true';
process.env.NODE_ENV ??= 'local';
process.env.DATABASE_URL ??= 'postgresql://u:p@localhost:5432/unused?schema=public';
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';
process.env.JWT_SECRET ??= 'ci-jwt-secret-0123456789abcdef0123456789abcdef';
process.env.APP_ENCRYPTION_KEY ??=
  'abababababababababababababababababababababababababababababababab';
// PAYMENTS_GATEWAY defaults to simulated, which fail-fasts without a webhook secret.
process.env.PAYMENTS_WEBHOOK_SECRET ??= 'ci-webhook-secret-0123456789abcdef';

import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { SwaggerModule } from '@nestjs/swagger';
import { createApp, buildOpenApiDocumentConfig } from '../src/bootstrap';
import { enrichOpenApiDocument } from '../src/openapi/enrich-openapi';

/**
 * Generates the committed OpenAPI contract (openapi.json) without opening any
 * connection: module compilation is enough to build the document, so DATABASE_URL
 * and REDIS_URL only have to pass validation, never to answer. Lifecycle hooks
 * do not run here — NestFactory.create() never calls app.init() — so Prisma is
 * never asked to connect and the fail-fast Redis ping never fires.
 *
 * CI regenerates this file and fails when it is stale, then runs the same
 * Spectral rules as local contract validation.
 */
async function main(): Promise<void> {
  const app = await createApp();
  const document = enrichOpenApiDocument(
    SwaggerModule.createDocument(app, buildOpenApiDocumentConfig()),
  );
  writeFileSync('openapi.json', `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  console.info(`openapi.json written (${Object.keys(document.paths ?? {}).length} paths)`);
}

void main();
