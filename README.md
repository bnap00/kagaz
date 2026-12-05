# Kagaz

**A self-hosted vault for the papers a household or a small business keeps reaching for, built around one job: getting the right copy to the printer fast. It also keeps your 2FA backup codes, apart from your password manager and cloud drive.**

Kagaz (कागज़, "paper") keeps digital copies of everyday papers (Aadhaar, PAN, passports, voter ID, driving licences, GST and Udyam registrations, trade licences, electricity and phone bills, bank statements, insurance) organised by person and category, with every older version kept. Anyone you invite can find "Dad's Aadhaar, front and back on one page, two copies" or "the GST certificate and last month's electricity bill" and print it from their phone, Windows PC or Mac, to any USB or network printer.

It runs on Cloudflare's free plan with one click, or as a single small container on a home server or any cloud.

**Website and docs:** [kagaz.bnap.dev](https://kagaz.bnap.dev)

> **Status:** early (v0.x). Kagaz has not had an independent security review yet. Read [SECURITY.md](SECURITY.md) to decide whether it fits your needs.

<p>
  <img src="docs/images/library-desktop.png" alt="Documents screen with search, people filters, expiry reminders and ID cards grouped by person" width="64%" />
  <img src="docs/images/library-mobile.png" alt="The same screen on a phone" width="22%" />
</p>
<p>
  <img src="docs/images/print-desktop.png" alt="Print tray combining an Aadhaar at ID card size and an electricity bill into one job" width="52%" />
  <img src="docs/images/unlock.png" alt="Unlock dialog for a password-protected e-Aadhaar PDF" width="34%" />
</p>

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/bnap00/kagaz)

> See [Deploy to Cloudflare](#deploy-to-cloudflare-free-plan) for what it sets up and the manual alternative.

## Features

- **Set up for how you'll use it.** A short setup wizard asks whether this is for a household, a small business or just you, and seeds matching Indian document types and people. Rename or add anything later.
- **Versions, not overwrites.** A renewed passport becomes the current copy and the old one moves to history. Bills keep one copy per month, and back-filling an old month never hides the latest one.
- **Print tray.** Pick documents from anywhere, set copies, and print everything as **one PDF**:
  - **ID card size:** front and back at true ID-1 size (85.6 × 54 mm) on one A4 sheet, like a photocopy.
  - **Full page:** photos fitted to A4, PDFs printed as they are.
  - Desktop browsers open the system print dialog directly. Phones open the PDF for AirPrint (iOS) or the Android print service.
- **Password-protected PDFs** (e-Aadhaar, e-PAN, bank statements): enter the password once, **in your browser**, then either save an unlocked printable copy, or keep the PDF locked with its password remembered (encrypted) so it prints automatically. See [docs/password-protected-pdfs.md](docs/password-protected-pdfs.md).
- **Phone friendly.** Take photos with the camera. Images are turned the right way up, converted (HEIC/WebP to JPEG) and resized before upload.
- **Expiry reminders.** Documents that have expired or expire within 90 days show at the top of the home screen.
- **Organised by person and category.** Family members, partners or staff, plus a shared group for things like utility bills and business registrations.
- **2FA backup codes.** Keep the one-time backup codes for Google, Microsoft, GitHub and other accounts, private to you or shared with admins, hidden until you re-enter your password, and printed on one sheet for your paper file. See [2FA backup codes](#2fa-backup-codes).
- **Accounts and roles.** Invite links, with admin, editor and viewer roles. Optional two-step sign-in with an authenticator app.
- **Secure, but recoverable.** Files are encrypted at rest. A forgotten password is never the end: use a recovery code, ask an admin for a reset link, or have the server owner run one command.
- **Portable backups.** One passphrase-encrypted `.kagaz` file holds every document, version and account (other members' private 2FA codes are left out by default). Restore it on any new server, or open it with a short script and no Kagaz at all.
- **Activity log.** Admins see who signed in, printed, downloaded or changed what.
- **AI assistants (MCP).** A built-in [Model Context Protocol](https://modelcontextprotocol.io) server lets Claude and other MCP apps search documents, check expiry dates, read files and file new bills, with per-person read-only or read-and-add keys. See [AI assistants](#ai-assistants-mcp).

## Deploy to Cloudflare (free plan)

Click **Deploy to Cloudflare** above. Cloudflare copies this repository into your GitHub account, creates a **D1** database and an **R2** bucket, asks you for `MASTER_KEY`, builds the web app and deploys it. Your vault is then live at `https://kagaz.<your-subdomain>.workers.dev`.

- **MASTER_KEY:** generate with `openssl rand -base64 32` and keep a copy (password manager or printed). Without it, stored files can't be decrypted.
- **R2** must be enabled on your Cloudflare account once (it has a free tier, but Cloudflare may ask for a payment method).
- Everything fits the Workers free plan's 10 ms CPU limit per request: password stretching, building print PDFs and backups run in the browser, and the server only does cheap encryption and database work. Uploads are capped at 10 MB per file on Cloudflare (`MAX_UPLOAD_MB` in `wrangler.jsonc`); photos are shrunk in the browser first, so this is rarely reached.

Manual deploy, without the button:

```bash
npm install
npx wrangler login
npx wrangler secret put MASTER_KEY        # paste the output of: openssl rand -base64 32
npm run build && npm run deploy           # creates D1 + R2 automatically on first deploy
```

Run the Cloudflare version locally with `cp .dev.vars.example .dev.vars` (fill in MASTER_KEY) and `npm run dev:worker`.

## Quick start (Docker)

```bash
git clone https://github.com/bnap00/kagaz && cd kagaz
cp docker.env.example .env
echo "MASTER_KEY=$(openssl rand -base64 32)" >> .env    # back this value up!
docker compose up -d
```

Open http://localhost:8080 and follow the setup wizard. The first person becomes the admin, then invites everyone else from **Settings › Members**.

To reach it from outside your home, put it behind HTTPS (see [deployment](docs/deployment.md)) and set `PUBLIC_URL`.

## Free hosting options

| Option | What you need | Notes |
|---|---|---|
| Cloudflare Workers (free plan) | A Cloudflare account | One click with the button above. D1 + R2 + Workers. |
| Home server, NAS or Raspberry Pi | Docker | Add [Tailscale](https://tailscale.com) or a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) for access from anywhere, no open ports. |
| Always-free cloud VM (e.g. Oracle Cloud) | Docker + Caddy for HTTPS | Everything on the VM's disk. Copy backups off the VM. |
| Stateless container host (e.g. Google Cloud Run, Render, Koyeb) | Turso (database) + Cloudflare R2 or Backblaze B2 (files) | Nothing stored on the container, so restarts and redeploys are safe. |

Free tiers change, so check current limits. Step-by-step guides are in [docs/deployment.md](docs/deployment.md).

## How security works (short version)

- Every file is encrypted with its own random key (AES-256-GCM). That key is encrypted with the server's `MASTER_KEY`. Document numbers, notes and remembered PDF passwords are encrypted the same way. A leaked bucket or a copied disk only contains ciphertext.
- Passwords are only for signing in. They're stretched in the browser (PBKDF2, 600k iterations) and the server stores only a salted hash of the result. They do **not** encrypt your data, which is exactly why a forgotten password can be recovered.
- Optional two-step sign-in with any authenticator app. Recovery codes stand in for a lost phone, and an admin's reset link alone can't get past it (admins can turn it off for a member, which is logged).
- Sessions use HttpOnly, SameSite cookies, with CSRF protection, rate-limited logins, a strict Content-Security-Policy and an audit log.
- Not end-to-end encrypted: whoever runs the server can decrypt. An optional end-to-end encrypted 2FA vault will be built if people want it; [open an issue](https://github.com/bnap00/kagaz/issues) to ask.
- The one thing you must not lose is `MASTER_KEY` **or** a recent backup plus its passphrase.

Read [SECURITY.md](SECURITY.md) for the full model, including what Kagaz deliberately does *not* protect against.

## AI assistants (MCP)

Each person can create keys in **Settings › Account › AI assistants** (unless the server sets `MCP_ENABLED=false`, which turns AI access off entirely). A key works as its owner (with their current role), is stored only as a hash, and can be revoked any time. Every call is in the activity log.

```bash
# Claude Code
claude mcp add --transport http kagaz https://your-kagaz/api/mcp --header "Authorization: Bearer kgz_..."
```

Apps that only accept a URL (such as claude.ai custom connectors) can use `https://your-kagaz/api/mcp/k/kgz_...`; treat that URL as a secret.

| Tool | Key | |
|---|---|---|
| `search_documents`, `get_document`, `expiring_documents`, `list_people`, `get_file` | read | Find documents, details, expiry, scans and PDFs. Numbers are masked unless asked for. |
| `create_document`, `add_version` | read and add | File new documents and copies. Nothing can be deleted over MCP. |

Remembered PDF passwords are never sent over MCP. Full guide: [kagaz.bnap.dev/docs/ai-assistants](https://kagaz.bnap.dev/docs/ai-assistants/).

<img src="docs/images/mcp-connect.png" alt="Connect an assistant dialog" width="420" />

## 2FA backup codes

When you turn on two-step verification, most services give you a set of one-time backup codes. They usually end up in a downloads folder, an email to yourself, or the same password manager that holds the password, so one compromised account or one lost phone takes both.

Kagaz keeps them somewhere else:

- **Private by default.** Only the person who added the codes can see them. They can choose to share an entry with admins, so a family or a business can still get in if that person can't.
- **Hidden until you re-enter your password.** Viewing or printing unlocks this one session for 5 minutes. Every view, print and use is in the activity log.
- **Never sent to AI assistants.** MCP keys can't reach 2FA codes.
- **Paste anything.** Numbered lists, Google's "1234 5678" format, several codes per line, or the `.txt` file the service gave you. Optionally keep the authenticator setup key too.
- **Print one sheet.** Pick accounts and print them together with a tick box per code, then cross codes off in Kagaz as you use them. It warns when you're down to the last few.
- **Encrypted at rest.** Admin backups include codes shared with admins but leave other members' private codes out (unless the server sets `BACKUP_PRIVATE_2FA=allow`), so keep your printed sheet.

<img src="docs/images/twofa.png" alt="2FA backup codes grouped by person, with codes left and who can see them" width="64%" />

## Forgot a password?

1. **Recovery code.** Everyone gets 10 one-time codes when they join (print them and keep them with your physical documents). Use **Forgot password?** on the sign-in page. With two-step sign-in on, the authenticator code is needed too.
2. **Admin reset link.** An admin opens **Settings › Members › Reset password** and sends the link. With two-step sign-in on, the link only sets a new password; signing in still needs the authenticator code or a recovery code.
3. **Server owner.** `docker compose exec kagaz node dist/node/server/node/cli.js reset-link someone@example.com`

Lost the phone with the authenticator app? A recovery code works instead of the 6-digit code. If those are gone too, an admin can use **Settings › Members › Turn off two-step**, or the server owner can run `cli.js two-step-off someone@example.com`.

## Backups

**Settings › Backup** (admins only, after re-entering your password) downloads an encrypted `.kagaz` file, built and encrypted in your browser (the passphrase never leaves your device). Backups work across both versions: back up from Docker, restore on Cloudflare, or the other way round. To restore, start a fresh Kagaz and pick **Restore from a backup** on the first screen. To open a backup without Kagaz:

```bash
node scripts/decrypt-backup.mjs kagaz-backup-2026-12-05.kagaz backup.zip
```

The zip contains `manifest.json` (all records, including the 2FA backup codes it holds) and `files/<id>` (each original file). Keep backups as safe as the vault itself.

## Configuration

Docker / Node settings are environment variables; see [docker.env.example](docker.env.example). On Cloudflare, `MASTER_KEY` is a Worker secret and the rest is in [wrangler.jsonc](wrangler.jsonc).

| Variable | Default | |
|---|---|---|
| `MASTER_KEY` | generated into `DATA_DIR/master.key` for local setups | Required for remote DB / S3. 32 bytes, base64 or hex. |
| `PUBLIC_URL` | request origin | Used in invite links; `https://` enables secure cookies. |
| `DATA_DIR` | `./data` | SQLite database and files (local storage). |
| `DATABASE_URL` / `DATABASE_AUTH_TOKEN` | SQLite in `DATA_DIR` | `libsql://…` for Turso. |
| `STORAGE_DRIVER` | `fs` | `s3` for R2, B2, MinIO, AWS S3 (`S3_*` variables). |
| `MAX_UPLOAD_MB` | `25` | Per file. |
| `MCP_ENABLED` | `true` | `false` turns off AI assistant access for the whole server. |
| `BACKUP_PRIVATE_2FA` | off | `allow` lets admins choose to include other members' private 2FA codes in a backup (logged). |

Server commands (inside the container: `node dist/node/server/node/cli.js …`):

```
reset-link <email>    one-time password reset link (24 h)
two-step-off <email>  turn off two-step sign-in (lost phone and recovery codes)
make-admin <email>    promote a user (e.g. if the only admin left)
users                 list accounts
gen-key               print a new random MASTER_KEY
```

## Development

```bash
npm install
npm run dev          # Node API on :8080 with reload, web app on :5173
npm run dev:worker   # the Cloudflare version locally (D1/R2 simulated)
npm test             # end-to-end API tests
npm run typecheck    # Node, Worker and web
npm run build:node && npm start
npm run site:build   # landing page + docs in site/ (deployed to kagaz.bnap.dev)
```

Stack: [Hono](https://hono.dev) API that runs on both Node 22+ ([libSQL](https://github.com/tursodatabase/libsql-client-ts): SQLite/Turso, disk or S3) and Cloudflare Workers (D1, R2); React + Vite; [pdf-lib](https://pdf-lib.js.org) builds print jobs and [pdf.js](https://mozilla.github.io/pdf.js/) opens locked PDFs, both in the browser. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap ideas

- Crop and straighten for phone photos of cards (auto edge detection)
- Templates for other countries' document types
- Scheduled automatic backups to a second bucket
- Master key rotation
- Hindi and other Indian language translations
- "Self-attested" signature stamp on printed copies

## License

[MIT](LICENSE)
