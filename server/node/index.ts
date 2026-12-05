import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApi, securityHeaders } from '../app.js';
import { cleanup } from '../auth.js';
import { loadConfig } from './config.js';
import { createNodeServices } from './services.js';

const cfg = loadConfig();
const svc = await createNodeServices(cfg);
const app = createApi(() => svc);

// The built web app (single page). Unknown paths fall back to index.html.
const indexFile = path.join(cfg.webDir, 'index.html');
if (existsSync(indexFile)) {
  const root = path.relative(process.cwd(), cfg.webDir) || '.';
  const index = readFileSync(indexFile, 'utf8');
  app.use('*', securityHeaders);
  app.use('/assets/*', async (c, next) => {
    await next();
    c.header('cache-control', 'public, max-age=31536000, immutable');
  });
  app.use('*', serveStatic({ root }));
  app.get('*', (c) => c.html(index));
} else {
  console.warn(`[kagaz] No web app found at ${cfg.webDir}; run "npm run build". Serving the API only.`);
}

serve({ fetch: app.fetch, port: cfg.port }, (info) => {
  console.log(`[kagaz] listening on http://localhost:${info.port}`);
  console.log(`[kagaz] database: ${cfg.databaseUrl.replace(/\?.*$/, '')} · storage: ${cfg.storage.driver}`);
});

setInterval(() => cleanup(svc).catch(() => {}), 3600_000).unref();
