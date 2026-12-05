import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { csrfGuard, loadUser } from './auth.js';
import { HttpError, type AppEnv, type Services } from './context.js';
import { authRoutes } from './routes/auth.js';
import { adminRoutes } from './routes/admin.js';
import { libraryRoutes } from './routes/library.js';
import { twofaRoutes } from './routes/twofa.js';
import { apiKeyRoutes, mcpRoutes } from './mcp.js';

/** Same Content-Security-Policy everywhere (also written to web/public/_headers for Cloudflare static assets). */
export const securityHeaders = secureHeaders({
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
});

function sizeLimits(maxUploadBytes: number): MiddlewareHandler<AppEnv> {
  const tooLarge = () => {
    throw new HttpError(413, 'Upload is too large');
  };
  const json = bodyLimit({ maxSize: 1024 * 1024, onError: tooLarge });
  const uploads = bodyLimit({ maxSize: maxUploadBytes * 20, onError: tooLarge });
  const manifest = bodyLimit({ maxSize: 50 * 1024 * 1024, onError: tooLarge });
  return (c, next) => {
    const p = c.req.path;
    if (p === '/api/setup/restore/finish') return manifest(c, next);
    if (/\/(versions|files|restore\/file)$/.test(p) || p.startsWith('/api/mcp')) return uploads(c, next);
    return json(c, next);
  };
}

/** The API, independent of runtime. `getServices` lets Workers create services per isolate lazily. */
export function createApi(getServices: (env: unknown) => Services | Promise<Services>) {
  const api = new Hono<AppEnv>();
  api.use('*', securityHeaders);
  api.use('*', async (c, next) => {
    const svc = await getServices(c.env);
    c.set('svc', svc);
    c.header('cache-control', 'no-store');
    return sizeLimits(svc.settings.maxUploadBytes)(c, next);
  });
  api.use('*', csrfGuard);
  api.use('*', loadUser);
  api.route('/', authRoutes);
  api.route('/', adminRoutes);
  api.route('/', libraryRoutes);
  api.route('/', twofaRoutes);
  api.route('/', apiKeyRoutes);
  api.route('/mcp', mcpRoutes);
  api.get('/health', (c) => c.json({ ok: true }));
  api.notFound((c) => c.json({ error: 'Not found' }, 404));
  api.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error('[kagaz]', err);
    return c.json({ error: 'Something went wrong on the server' }, 500);
  });
  const app = new Hono<AppEnv>();
  app.route('/api', api);
  // Unknown API paths get a JSON 404 instead of falling through to the web app.
  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));
  return app;
}
