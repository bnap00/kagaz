# Security model

Kagaz aims to be **secure by default without ever locking you out of your own documents.** These are the design choices, and the trade-offs that come with them.

## What is protected, and how

| Threat | Protection |
|---|---|
| Someone gets the storage bucket, a disk image or a copy of the files | Each file is encrypted with its own random 256-bit key (AES-256-GCM). That key is wrapped with `MASTER_KEY`. Document numbers, notes and remembered PDF passwords are field-encrypted with the same master key. |
| Someone gets the database only | Passwords are stretched in the browser with PBKDF2-SHA256 (600k iterations, salted with the email) and the server stores a salted SHA-256 of that result, so every offline guess still costs 600k iterations. Recovery codes and session/invite/reset tokens are stored as SHA-256 hashes. Sensitive fields are ciphertext. |
| A stolen or guessed password | Optional two-step sign-in with an authenticator app (TOTP, RFC 6238; secret encrypted with `MASTER_KEY`; each code accepted once). A recovery code can stand in for the authenticator at sign-in. Resetting a password with a recovery code also needs the authenticator code; an admin's reset link only changes the password, without signing in or issuing new recovery codes. Admins can turn a member's two-step sign-in off (their password required, audited); so can the server CLI. |
| Password guessing | Login, recovery and token endpoints are rate limited (counters live in the database, so they hold across Cloudflare isolates and restarts). Unknown emails take the same time and return the same error as wrong passwords. Failed logins are written to the activity log. |
| Cross-site attacks | HttpOnly, SameSite=Lax session cookies (always Secure on Cloudflare; on Docker, Secure when `PUBLIC_URL` is https). Every state-changing request must carry a custom `X-Kagaz` header, which other sites can't send. Strict Content-Security-Policy, `X-Frame-Options`, `nosniff`, `no-referrer`. |
| Malicious uploads | File type is detected from content, not name. Only JPEG, PNG and PDF are accepted and they're served with a fixed content type. |
| A lost phone | **Settings › Account › Sign out everywhere**, or an admin can disable the account. Sessions last 30 days and extend while used. |
| AI assistants (MCP) | `MCP_ENABLED=false` turns the endpoint off for the whole server. Per-person API keys, stored as SHA-256 hashes, read-only or read-and-add (never delete). A key acts with its owner's current role and stops working when revoked or when the owner is disabled. Document numbers are masked unless explicitly requested; remembered PDF passwords are never returned. Cookies are ignored on `/api/mcp`, so it can't be used cross-site; requests with a foreign `Origin` are rejected; failed key attempts are rate limited; every call is audited. Keys embedded in a connector URL can leak through logs, so prefer the `Authorization` header. |
| 2FA backup codes | Encrypted at rest like other fields. Visible only to the member who added them, or also to admins if that member chooses. Codes are never in list responses; viewing, editing, deleting or printing needs the member's password again, which unlocks only that session for 5 minutes. Not reachable with MCP keys. Views, prints, uses and unlocks are audited. Admin backups include the admin's own entries and those shared with admins; other members' private entries are left out unless the server sets `BACKUP_PRIVATE_2FA=allow` and the admin ticks a box, which is audited. Treat backup files and their passphrases as sensitive as the codes. An admin who resets the password of a member *without* two-step sign-in could sign in as them, and an admin can turn a member's two-step sign-in off first (audited); choose admins accordingly. |
| Leaking backups | Only admins can make backups, and only after re-entering their password. Backups hold members' Kagaz two-step secrets so a restore keeps two-step sign-in on; that also means whoever holds a backup and its passphrase could generate members' sign-in codes. Backups are built and encrypted in the browser with a passphrase you choose (PBKDF2-SHA256, 600k iterations, AES-256-GCM). The server never sees the passphrase. |

## Password-protected PDFs

When a PDF needs a password (e.g. e-Aadhaar), it is opened **in the browser** with pdf.js. You choose to save an unlocked printable copy (stored encrypted like any other file), or to keep the PDF locked and remember its password. A remembered password is stored encrypted with `MASTER_KEY`; it is fetched by the browser when printing that document, and every fetch is written to the activity log.

## What Kagaz deliberately does not do

- **It is not end-to-end / zero-knowledge encrypted.** The server can decrypt files (it has to, to serve them to everyone you invite and to let you reset a forgotten password). Anyone with full control of the running server **and** its `MASTER_KEY` can read documents. If your threat model includes the server operator, host it yourself on hardware you control. An optional end-to-end encrypted vault for 2FA codes (unlocked only in the owner's browser, with its own passphrase) is possible; we'll build it if there's demand, so ask in an [issue](https://github.com/bnap00/kagaz/issues).
- **Admins can reset other members' passwords and turn off their two-step sign-in**, by design and audited. Only make people admins if you would trust them with the physical file folder.
- **Password strength is enforced in the browser.** The server only ever sees stretched proofs, so it can't check length. A modified client could set a weak password for its own account.
- **Salting the browser stretch with the email** means two Kagaz servers derive the same proof for the same email and password. Don't reuse your Kagaz password elsewhere.
- **Two-step sign-in is optional** and uses authenticator codes. Passkeys and hardware security keys aren't supported yet.

## Keys and recovery

- Keep `MASTER_KEY` somewhere other than the server (password manager, printed and kept with your papers). Without it, stored files cannot be decrypted.
- A `.kagaz` backup does **not** depend on `MASTER_KEY`. With a recent backup and its passphrase you can rebuild everything on a new server even if the key is lost.
- On Cloudflare, `MASTER_KEY` is a Worker secret: it isn't visible in the dashboard after it's saved, so keep your own copy.
- For local setups without `MASTER_KEY` set, Kagaz generates one at `DATA_DIR/master.key` (file mode 600). That protects against bucket leaks but not against someone who copies the whole data folder. Set `MASTER_KEY` from the environment for stronger separation.

## Reporting a vulnerability

Please open a private security advisory on the repository (GitHub › Security › Report a vulnerability) rather than a public issue.
