# Kagaz

**A self-hosted vault for your family's documents, built around one job: getting the right copy to the printer fast.**

Kagaz (कागज़, "paper") keeps digital copies of the papers a household keeps reaching for (Aadhaar, PAN, passports, voter ID, driving licences, electricity, water and gas bills, bank statements, insurance) organised by family member and category, with every older version kept. Anyone in the family can find "Dad's Aadhaar, front and back on one page, two copies" and print it from their phone, Windows PC or Mac, to any USB or network printer.

It runs as a single small container, on a home server or a free cloud tier.

## Features

- **Organised by person and category.** Seeded with Indian document types; add your own.
- **Versions, not overwrites.** A renewed passport becomes the current copy and the old one moves to history. Bills keep one copy per month, and back-filling an old month never hides the latest one.
- **Print tray.** Pick documents from anywhere, set copies, and print everything as **one PDF**:
  - **ID card size:** front and back at true ID-1 size (85.6 × 54 mm) on one A4 sheet, like a photocopy.
  - **Full page:** photos fitted to A4, PDFs printed as they are.
  - Desktop browsers open the system print dialog directly. Phones open the PDF for AirPrint (iOS) or the Android print service.
- **Password-protected PDFs** (e-Aadhaar, e-PAN, bank statements) are unlocked **in your browser** once, saved as a printable copy, and the original can be kept too. See [docs/password-protected-pdfs.md](docs/password-protected-pdfs.md).
- **Phone friendly.** Take photos with the camera. Images are straightened, converted (HEIC/WebP to JPEG) and resized before upload.
- **Expiry reminders.** Documents that have expired or expire within 90 days show at the top of the home screen.
- **Family accounts.** Invite links, with admin, editor and viewer roles.
- **Secure, but recoverable.** Files are encrypted at rest. A forgotten password is never the end: use a recovery code, ask an admin for a reset link, or have the server owner run one command.
- **Portable backups.** One passphrase-encrypted `.kagaz` file holds everything. Restore it on any new server, or open it with a short script and no Kagaz at all.
- **Activity log.** See who signed in, printed, downloaded or changed what.

## Quick start (Docker)

```bash
git clone <this repo> kagaz && cd kagaz
cp .env.example .env
echo "MASTER_KEY=$(openssl rand -base64 32)" >> .env    # back this value up!
docker compose up -d
```

Open http://localhost:8080 and create your family vault. The first person becomes the admin, then invites everyone else from **Settings › Members**.

To reach it from outside your home, put it behind HTTPS (see [deployment](docs/deployment.md)) and set `PUBLIC_URL`.

## Free hosting options

| Option | What you need | Notes |
|---|---|---|
| Home server, NAS or Raspberry Pi | Docker | Add [Tailscale](https://tailscale.com) or a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) for access from anywhere, no open ports. |
| Always-free cloud VM (e.g. Oracle Cloud) | Docker + Caddy for HTTPS | Everything on the VM's disk. Copy backups off the VM. |
| Stateless container host (e.g. Google Cloud Run, Render, Koyeb) | Turso (database) + Cloudflare R2 or Backblaze B2 (files) | Nothing stored on the container, so restarts and redeploys are safe. |

Free tiers change, so check current limits. Step-by-step guides are in [docs/deployment.md](docs/deployment.md).

## How security works (short version)

- Every file is encrypted with its own random key (AES-256-GCM). That key is encrypted with the server's `MASTER_KEY`. Document numbers, notes and remembered PDF passwords are encrypted the same way. A leaked bucket or a copied disk only contains ciphertext.
- Passwords are only for signing in (hashed with scrypt). They do **not** encrypt your data, which is exactly why a forgotten password can be recovered.
- Sessions use HttpOnly, SameSite cookies, with CSRF protection, rate-limited logins, a strict Content-Security-Policy and an audit log.
- The one thing you must not lose is `MASTER_KEY` **or** a recent backup plus its passphrase.

Read [SECURITY.md](SECURITY.md) for the full model, including what Kagaz deliberately does *not* protect against.

## Forgot a password?

1. **Recovery code.** Everyone gets 10 one-time codes when they join (print them and keep them with your physical documents). Use **Forgot password?** on the sign-in page.
2. **Admin reset link.** A family admin opens **Settings › Members › Reset password** and sends the link.
3. **Server owner.** `docker compose exec kagaz node dist/server/cli.js reset-link someone@example.com`

## Backups

**Settings › Backup** downloads an encrypted `.kagaz` file. To restore, start a fresh Kagaz and pick **Restore from a backup** on the first screen. To open a backup without Kagaz:

```bash
node scripts/decrypt-backup.mjs kagaz-backup-2026-12-05.kagaz backup.zip
```

The zip contains `manifest.json` (all records) and `files/<id>` (each original file).

## Configuration

All settings are environment variables; see [.env.example](.env.example).

| Variable | Default | |
|---|---|---|
| `MASTER_KEY` | generated into `DATA_DIR/master.key` for local setups | Required for remote DB / S3. 32 bytes, base64 or hex. |
| `PUBLIC_URL` | request origin | Used in invite links; `https://` enables secure cookies. |
| `DATA_DIR` | `./data` | SQLite database and files (local storage). |
| `DATABASE_URL` / `DATABASE_AUTH_TOKEN` | SQLite in `DATA_DIR` | `libsql://…` for Turso. |
| `STORAGE_DRIVER` | `fs` | `s3` for R2, B2, MinIO, AWS S3 (`S3_*` variables). |
| `MAX_UPLOAD_MB` | `25` | Per file. |

Server commands (inside the container: `node dist/server/cli.js …`):

```
reset-link <email>    one-time password reset link (24 h)
make-admin <email>    promote a user (e.g. if the only admin left)
users                 list accounts
gen-key               print a new random MASTER_KEY
```

## Development

```bash
npm install
npm run dev        # API on :8080 with reload, web app on :5173
npm test           # end-to-end API tests
npm run typecheck
npm run build && npm start
```

Stack: Node 22+, [Hono](https://hono.dev), [libSQL](https://github.com/tursodatabase/libsql-client-ts) (SQLite/Turso), [pdf-lib](https://pdf-lib.js.org) for print jobs, React + Vite, [pdf.js](https://mozilla.github.io/pdf.js/) for in-browser PDF unlocking. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap ideas

- Crop and straighten for phone photos of cards (auto edge detection)
- Optional two-factor sign-in (TOTP)
- Scheduled automatic backups to a second bucket
- Master key rotation
- Hindi and other Indian language translations
- "Self-attested" signature stamp on printed copies

## License

[MIT](LICENSE)
