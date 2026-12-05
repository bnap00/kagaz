import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Config } from './config.js';
import { Vault } from './crypto.js';
import { openDb } from './db.js';
import { createStorage } from './storage.js';
import { csrfGuard, loadUser } from './auth.js';
import { HttpError, type AppEnv, type Services } from './context.js';
import { authRoutes } from './routes/auth.js';
import { adminRoutes } from './routes/admin.js';
import { libraryRoutes } from './routes/library.js';

export async function createServices(cfg: Config): Promise<Services> {
  return {
    cfg,
    db: await openDb(cfg.databaseUrl, cfg.databaseAuthToken),
    storage: createStorage(cfg.storage),
    vault: new Vault(cfg.masterKey),
  };
}

function sizeLimits(cfg: Config): MiddlewareHandler<AppEnv> {
  const tooLarge = () => {
    throw new HttpError(413, 'Upload is too large');
  };
  const json = bodyLimit({ maxSize: 1024 * 1024, onError: tooLarge });
  const uploads = bodyLimit({ maxSize: cfg.maxUploadBytes * 20, onError: tooLarge });
  const restore = bodyLimit({ maxSize: 4 * 1024 * 1024 * 1024, onError: tooLarge });
  return (c, next) => {
    const p = c.req.path;
    if (p === '/api/setup/restore') return restore(c, next);
    if (/\/(versions|files)$/.test(p)) return uploads(c, next);
    return json(c, next);
  };
}

export function createApp(svc: Services) {
  const app = new Hono<AppEnv>();

  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'blob:', 'data:'],
        frameSrc: ["'self'", 'blob:'],
        workerSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'", 'blob:', 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'self'"],
      },
      referrerPolicy: 'no-referrer',
      crossOriginEmbedderPolicy: false,
    }),
  );

  const api = new Hono<AppEnv>();
  api.use('*', async (c, next) => {
    c.set('svc', svc);
    c.header('cache-control', 'no-store');
    await next();
  });
  api.use('*', sizeLimits(svc.cfg));
  api.use('*', csrfGuard);
  api.use('*', loadUser);
  api.route('/', authRoutes);
  api.route('/', adminRoutes);
  api.route('/', libraryRoutes);
  api.get('/health', (c) => c.json({ ok: true }));
  api.notFound((c) => c.json({ error: 'Not found' }, 404));

  app.route('/api', api);

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error('[kagaz]', err);
    return c.json({ error: 'Something went wrong on the server' }, 500);
  });

  // The built web app (single page). Unknown paths fall back to index.html.
  const indexFile = path.join(svc.cfg.webDir, 'index.html');
  if (existsSync(indexFile)) {
    const root = path.relative(process.cwd(), svc.cfg.webDir) || '.';
    app.use('/assets/*', async (c, next) => {
      await next();
      c.header('cache-control', 'public, max-age=31536000, immutable');
    });
    app.use('*', serveStatic({ root }));
    const index = readFileSync(indexFile, 'utf8');
    app.get('*', (c) => c.html(index));
  }

  return app;
}
