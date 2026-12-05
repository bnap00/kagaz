# Deployment guide

Kagaz is one container (or one Node process). It needs:

- a **database**: a SQLite file (default) or a remote libSQL/Turso database, and
- **file storage**: a folder (default) or any S3-compatible bucket.

Pick the setup that matches where you want to run it. In every case, set `MASTER_KEY` (`openssl rand -base64 32`) and keep a copy of it somewhere safe.

> Free tiers change often. The services below have offered free plans suitable for a family-sized vault (a few hundred documents, well under 1 GB), but check their current limits.

## 1. Home server, NAS or Raspberry Pi (recommended)

```bash
cp .env.example .env    # set MASTER_KEY and PUBLIC_URL
docker compose up -d
```

Data lives in `./data`. To use it away from home without opening ports:

- **Tailscale:** install it on the server and family phones, then open `http://<server-name>:8080`. Set `PUBLIC_URL` to that address.
- **Cloudflare Tunnel:** `cloudflared tunnel --url http://localhost:8080`, or a named tunnel with your domain. Set `PUBLIC_URL=https://docs.example.com`.

## 2. A free cloud VM (e.g. Oracle Cloud Always Free)

On a small Ubuntu VM with Docker installed:

```bash
git clone <repo> kagaz && cd kagaz
cp .env.example .env    # MASTER_KEY, PUBLIC_URL=https://docs.example.com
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

Download a backup on the old server, start the new one, choose **Restore from a backup** on its first screen. Everyone keeps their passwords and recovery codes. The new server can use a different `MASTER_KEY`.
