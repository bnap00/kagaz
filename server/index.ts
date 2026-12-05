import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import { createApp, createServices } from './app.js';

const cfg = loadConfig();
const svc = await createServices(cfg);
const app = createApp(svc);

serve({ fetch: app.fetch, port: cfg.port }, (info) => {
  console.log(`[kagaz] listening on http://localhost:${info.port}`);
  console.log(`[kagaz] database: ${cfg.databaseUrl.replace(/\?.*$/, '')} · storage: ${cfg.storage.driver}`);
});

// Clean up expired sessions and tokens once an hour.
setInterval(async () => {
  const t = Date.now();
  await svc.db.run('DELETE FROM sessions WHERE expires_at < ?', [t]).catch(() => {});
  await svc.db.run('DELETE FROM tokens WHERE expires_at < ?', [t - 7 * 86400_000]).catch(() => {});
}, 3600_000).unref();
