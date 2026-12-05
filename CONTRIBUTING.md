# Contributing

Thanks for helping. Kagaz is meant to stay small enough that one person can run it for their family without thinking about it.

## Setup

```bash
npm install
npm run dev       # http://localhost:5173 (API proxied to :8080)
npm test
npm run typecheck
```

## Layout

```
server/            Hono API (Node)
  routes/          auth & account, admin (members, backup, audit), library (people, documents, files, print)
  crypto.ts        password hashing, envelope encryption, backup encryption
  print.ts         builds print-ready PDFs with pdf-lib (ID-card and full-page layouts)
  backup.ts        export / restore of .kagaz backups
  db.ts            libSQL wrapper + migrations (append-only list)
web/src/           React app (hash routing, no state library)
  lib/prepare.ts   in-browser image normalisation and PDF unlocking (pdf.js)
  lib/print.ts     hands the PDF to the OS print dialog / phone viewer
tests/             end-to-end API tests (node:test, in-process)
scripts/           dev runner, standalone backup decryptor
```

## Guidelines

- **Migrations are append-only.** Add a new entry to `MIGRATIONS` in `server/db.ts`; never edit an old one.
- **Encrypt anything sensitive** that you add to the database with `vault.encryptField`, and include it (decrypted) in `backup.ts`.
- **Audit** user actions that touch documents or accounts with `audit(c, 'action')`.
- **UI:** follow [DESIGN.md](DESIGN.md). Plain, familiar, fast to print. Use Phosphor icons through the `Icon` component, the CSS tokens in `styles.css`, and keep every screen usable at 360 px wide.
- Add or update a test in `tests/` for API changes.
