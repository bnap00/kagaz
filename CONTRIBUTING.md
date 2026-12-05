# Contributing

Thanks for helping. Kagaz is meant to stay small enough that one person can run it for their family or small business without thinking about it.

## Setup

```bash
npm install
npm run dev       # http://localhost:5173 (API proxied to :8080)
npm test
npm run typecheck
npm run dev:worker   # Cloudflare version locally
```

## Layout

```
shared/            runs in browser, Node and Workers: password stretching, print layout (pdf-lib), backup format, TOTP, 2FA code parsing
server/            Hono API, runtime neutral (WebCrypto only; no Node built-ins)
  routes/          auth & account (incl. two-step sign-in), admin (members, backup manifest, audit), library (people, documents, files), twofa (2FA backup codes)
  mcp.ts           MCP endpoint for AI assistants, and their API keys
  backup.ts        backup manifest and restore
  crypto.ts        login-proof hashing, envelope encryption
  db.ts            Db interface + append-only migrations
  node/            Node entry: libSQL (SQLite/Turso), disk or S3 storage, static files, CLI
worker/            Cloudflare Workers entry: D1, R2, cron
web/src/           React app (hash routing, no state library)
  lib/prepare.ts   in-browser image normalisation and PDF unlocking (pdf.js)
  lib/print.ts     builds the print PDF in the browser and hands it to the OS print dialog
  lib/backup.ts    builds / restores encrypted backups in the browser
tests/             end-to-end API tests (node:test, in-process)
```

## Guidelines

- **Keep server work cheap.** The Cloudflare free plan allows 10 ms of CPU per request. Anything heavy (PDF work, key stretching, zipping) belongs in the browser or `shared/`.
- **No Node built-ins in `server/` or `shared/`** (only in `server/node/`). Use WebCrypto and `shared/encoding.ts`.
- **Migrations are append-only.** Add a new entry to `MIGRATIONS` in `server/db.ts`; never edit an old one.
- **Encrypt anything sensitive** that you add to the database with `vault.encryptField`, and include it (decrypted) in `backup.ts`.
- **Audit** user actions that touch documents or accounts with `audit(c, 'action')`.
- **UI:** follow [DESIGN.md](DESIGN.md). Plain, familiar, fast to print. Use Phosphor icons through the `Icon` component, the CSS tokens in `styles.css`, and keep every screen usable at 360 px wide.
- Add or update a test in `tests/` for API changes.
