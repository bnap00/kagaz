# Deployment guide

Kagaz is one container (or one Node process). It needs:

- a **database**: a SQLite file (default) or a remote libSQL/Turso database, and
- **file storage**: a folder (default) or any S3-compatible bucket.

Pick the setup that matches where you want to run it. In every case, set `MASTER_KEY` (`openssl rand -base64 32`) and keep a copy of it somewhere safe.

> Free tiers change often. The services below have offered free plans suitable for a household or small-business vault (a few hundred documents, well under 1 GB), but check their current limits.

## 0. Cloudflare Workers, free plan (one click)

Use the **Deploy to Cloudflare** button in the README, or deploy by hand:

```bash
npm install
npx wrangler login
npx wrangler secret put MASTER_KEY     # openssl rand -base64 32
npm run build && npm run deploy
```

What gets created (names come from `wrangler.jsonc`):

| Resource | Binding | Holds |
|---|---|---|
| Worker `kagaz` + static assets | | API and web app |
| D1 database `kagaz` | `DB` | records; tables are created automatically on the first request |
| R2 bucket `kagaz-files` | `FILES` | encrypted files |
| Cron trigger (daily) | | clears expired sessions and links |

To use your own domain, add it under **Workers & Pages › kagaz › Settings › Domains & Routes**, and optionally set `PUBLIC_URL` in `wrangler.jsonc` `vars` so invite links use it.

Why it fits the free plan: the free plan allows 10 ms of CPU per request. Kagaz keeps the expensive parts in the browser (password stretching, laying out print PDFs, opening locked PDFs, backup encryption); the Worker only encrypts and decrypts files with AES-GCM and runs small D1 queries.

## 1. Home server, NAS or Raspberry Pi

```bash
cp docker.env.example .env    # set MASTER_KEY and PUBLIC_URL
docker compose up -d
```

Data lives in `./data`. To use it away from home without opening ports:

- **Tailscale:** install it on the server and everyone's phones, then open `http://<server-name>:8080`. Set `PUBLIC_URL` to that address.
- **Cloudflare Tunnel:** `cloudflared tunnel --url http://localhost:8080`, or a named tunnel with your domain. Set `PUBLIC_URL=https://docs.example.com`.

## 2. A free cloud VM (e.g. Oracle Cloud Always Free)

On a small Ubuntu VM with Docker installed:

```bash
git clone <repo> kagaz && cd kagaz
cp docker.env.example .env    # MASTER_KEY, PUBLIC_URL=https://docs.example.com
docker compose up -d
```

HTTPS with [Caddy](https://caddyserver.com) (automatic certificates). Point your domain's DNS at the VM, open ports 80/443, then run:

```bash
caddy reverse-proxy --from docs.example.com --to localhost:8080
```

Download a backup regularly (**Settings › Backup**) and keep it off the VM.

## 3. Stateless container host + managed database + bucket

Use this when the host can wipe the container at any time (most free container platforms). Nothing important lives in the container.

1. **Database: Turso.** Create a database and an auth token:
   ```bash
   turso db create kagaz
   turso db show kagaz --url          # DATABASE_URL
   turso db tokens create kagaz       # DATABASE_AUTH_TOKEN
   ```
2. **Files: Cloudflare R2 or Backblaze B2.** Create a private bucket and an access key limited to that bucket.
   - R2: `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`, `S3_REGION=auto`
   - B2: `S3_ENDPOINT=https://s3.<region>.backblazeb2.com`, `S3_REGION=<region>`
3. **Run the container** (Google Cloud Run, Render, Koyeb, …) from this repo's `Dockerfile`, with these environment variables:
   ```
   MASTER_KEY=...
   PUBLIC_URL=https://your-app-url
   DATABASE_URL=libsql://kagaz-you.turso.io
   DATABASE_AUTH_TOKEN=...
   STORAGE_DRIVER=s3
   S3_ENDPOINT=...
   S3_REGION=...
   S3_BUCKET=kagaz
   S3_ACCESS_KEY_ID=...
   S3_SECRET_ACCESS_KEY=...
   ```
   Kagaz refuses to start without `MASTER_KEY` in this mode, so a key can't silently be lost on redeploy.

Hosts that sleep idle apps make the first page load slower, which is fine for this use.

## Upgrading

```bash
git pull && docker compose up -d --build
```

Database migrations run automatically on start. Take a backup first.

## Moving servers

Download a backup on the old server, start the new one, choose **Restore from a backup** on its first screen. Everyone keeps their passwords, recovery codes and two-step sign-in. Other members' private 2FA codes are left out of the backup unless `BACKUP_PRIVATE_2FA=allow` is set and the admin ticks the box, so they should keep their own printed copy. The new server can use a different `MASTER_KEY`.
