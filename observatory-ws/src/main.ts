import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { setupSwagger } from './swagger/swagger';
import { AppConfig } from './config/configuration';
import { MongoUnavailableFilter } from './common/mongo-unavailable.filter';
import { loadShed } from './common/load-shed';
import { NEXT_CURSOR_HEADER, RECORD_COUNT_HEADER } from './export/export.controller';

async function bootstrap(): Promise<void> {
  // Typed as NestExpressApplication (not the platform-agnostic default) specifically so
  // app.set('trust proxy', ...) below is available -- the rate limiter and logging both need it.
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const logger = new Logger('Bootstrap');
  const config = app.get(ConfigService<AppConfig, true>);

  // Every controller route lands under /api -- matches the `location /api/ { ... }` proxy rule
  // already shipped in observatory-ui/nginx.conf (Phase 4), so that file needs no change here.
  // Swagger is mounted at the literal path 'api/docs' in swagger.ts rather than relying on this
  // prefix to reach it -- SwaggerModule.setup()'s path is not auto-prefixed by setGlobalPrefix().
  app.setGlobalPrefix('api');

  // CSP off: this API serves JSON plus its own Swagger UI (which needs inline scripts to render)
  // under the same origin -- nginx's frontend image, not this one, is where a real CSP belongs.
  app.use(helmet({ contentSecurityPolicy: false }));

  // Bounded backlog: past this many requests in progress, answer 503 at once. See load-shed.ts.
  app.use(loadShed(config.get('maxInFlight', { infer: true })));

  // The throttler guard keys on req.ip, which Express reads from X-Forwarded-For only as far back
  // as it is told to trust. Behind the UI's nginx alone that is 1 hop. Production also has the
  // host's own proxy in front, so it needs 2: at 1, every visitor resolved to that proxy's address
  // and shared a single rate-limit bucket (seen 2026-12-06).
  app.set('trust proxy', config.get('trustProxyHops', { infer: true }));

  // FRONTEND_URL is optional and defaults to the dev origin, so a deployment that forgets it
  // boots clean and silently trusts localhost as its CORS origin. Harmless in the shipped
  // topology (nginx proxies /api/ same-origin, so CORS is never consulted) but wrong for a
  // split-host deployment -- say so loudly at boot rather than letting it pass unnoticed.
  const frontendUrl = config.get('frontendUrl', { infer: true });
  if (process.env.NODE_ENV === 'production' && frontendUrl.includes('localhost')) {
    logger.warn(
      `FRONTEND_URL is "${frontendUrl}" in a production build -- set it to the real public ` +
        `origin. This only matters if the frontend is served from a different origin than /api.`,
    );
  }
  // exposedHeaders is what makes /api/export usable from a browser at all: a cross-origin
  // response's custom headers are invisible to JS unless the server lists them, so without this a
  // fetch() client could read the NDJSON body but never the cursor telling it there is more.
  // Same-origin callers (the shipped topology, and curl) are unaffected either way. `Link` is the
  // FAIR Signposting relation the JSON-LD endpoint sends back to its record page.
  app.enableCors({
    origin: frontendUrl,
    exposedHeaders: [NEXT_CURSOR_HEADER, RECORD_COUNT_HEADER, 'Link'],
  });

  // whitelist: true strips any query param that isn't declared on a DTO -- an unrecognised param
  // must never silently become a Mongo filter. transform: true lets Nest coerce query strings
  // (e.g. "2") into the numbers/booleans the DTOs declare.
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: false,
    }),
  );

  // Turns a Mongo outage (VPN down, the MongoDB server unreachable) into a clean 503 for /api/records etc.
  // instead of a bare "Internal server error" -- see that filter's header comment for the
  // VPN-drop test that found the gap.
  app.useGlobalFilters(new MongoUnavailableFilter());

  // Closes the Mongo connection on SIGTERM instead of leaving `docker stop` to SIGKILL the
  // process after its 10s grace period. Measured at 1.5s in-container.
  app.enableShutdownHooks();

  setupSwagger(app);

  const port = config.get('port', { infer: true });
  // Bind 0.0.0.0 explicitly, not the Node default -- inside a container, binding only the
  // loopback interface would make the service unreachable from other containers on the same
  // Docker network (see Phase 6).
  await app.listen(port, '0.0.0.0');
  logger.log(`observatory-ws listening on 0.0.0.0:${port}`);
}

bootstrap().catch((err: unknown) => {
  console.error('Fatal error during bootstrap:', err);
  process.exit(1);
});
