import { Hono, type Context } from 'hono';
import { audit, checkOwnPassword, requireUser, str } from '../auth.js';
import { HttpError, newId, now, type AppEnv, type Services, type User } from '../context.js';
import type { Row } from '../db.js';
import { normalizeSetupKey, UNLOCK_MINUTES } from '../../shared/twofa.js';

/**
 * 2FA backup codes. Kept apart from documents on purpose:
 * - Each entry is visible only to the person who added it, or also to admins if they choose.
 * - Codes are hidden until the viewer re-enters their password, which unlocks this session for a few minutes.
 * - They are never available to AI assistants (MCP keys can't reach these routes) and never appear in the document library.
 */
export const twofaRoutes = new Hono<AppEnv>();

type Code = { code: string; used_at: number | null };
type Visibility = 'private' | 'admins';

const canSee = (user: User, row: Row) => row.created_by === user.id || (row.visibility === 'admins' && user.role === 'admin');
const canEdit = canSee;

async function decodeCodes(svc: Services, row: Row): Promise<Code[]> {
  return JSON.parse((await svc.vault.decryptField(row.codes_enc)) ?? '[]');
}

function requireUnlocked(c: Context<AppEnv>) {
  if (c.get('unlockedUntil') < now()) throw new HttpError(423, 'Enter your password to see 2FA codes');
}

async function load(c: Context<AppEnv>, user: User): Promise<Row> {
  const row = await c.get('svc').db.get('SELECT * FROM twofa WHERE id = ?', [c.req.param('id') ?? '']);
  if (!row || !canSee(user, row)) throw new HttpError(404, 'Not found');
  return row;
}

function validCodes(value: unknown): Code[] {
  if (!Array.isArray(value) || value.length === 0) throw new HttpError(400, 'Add at least one code');
  if (value.length > 50) throw new HttpError(400, 'At most 50 codes');
  return value.map((v) => ({ code: str(v, 'Code', { required: true, max: 64 })!, used_at: null }));
}

async function fields(c: Context<AppEnv>, body: Row) {
  const svc = c.get('svc');
  const personId = str(body.person_id, 'Person');
  if (personId && !(await svc.db.get('SELECT id FROM people WHERE id = ?', [personId]))) throw new HttpError(400, 'Unknown person');
  const visibility: Visibility = body.visibility === 'admins' ? 'admins' : 'private';
  const setupKey = body.setup_key ? normalizeSetupKey(String(body.setup_key)) : '';
  if (setupKey && !/^[A-Z2-7]{8,128}$/.test(setupKey)) throw new HttpError(400, 'That setup key doesn’t look right. It should be letters A to Z and digits 2 to 7.');
  return {
    person_id: personId,
    service: str(body.service, 'Service', { required: true, max: 80 })!,
    account_enc: await svc.vault.encryptField(str(body.account, 'Account', { max: 120 })),
    setup_key_enc: await svc.vault.encryptField(setupKey || null),
    notes_enc: await svc.vault.encryptField(str(body.notes, 'Notes', { max: 1000 })),
    visibility,
  };
}

/** Full entry, including codes. Only after an unlock. */
async function reveal(svc: Services, row: Row) {
  return {
    id: row.id,
    service: row.service,
    account: await svc.vault.decryptField(row.account_enc),
    person_id: row.person_id,
    visibility: row.visibility,
    codes: await decodeCodes(svc, row),
    setup_key: await svc.vault.decryptField(row.setup_key_enc),
    notes: await svc.vault.decryptField(row.notes_enc),
    updated_at: row.updated_at,
    printed_at: row.printed_at,
  };
}

/** The list shows services, accounts and how many codes are left, never the codes themselves. */
twofaRoutes.get('/twofa', async (c) => {
  const user = requireUser(c);
  const svc = c.get('svc');
  const rows = await svc.db.all(
    `SELECT t.*, u.name AS owner_name FROM twofa t LEFT JOIN users u ON u.id = t.created_by
      WHERE t.created_by = ? OR (t.visibility = 'admins' AND ? = 'admin') ORDER BY t.service COLLATE NOCASE`,
    [user.id, user.role],
  );
  const entries = await Promise.all(
    rows.map(async (r) => {
      const codes = await decodeCodes(svc, r);
      return {
        id: r.id,
        service: r.service,
        account: await svc.vault.decryptField(r.account_enc),
        person_id: r.person_id,
        visibility: r.visibility,
        mine: r.created_by === user.id,
        owner_name: r.owner_name ?? 'A removed member',
        total: codes.length,
        left: codes.filter((x) => !x.used_at).length,
        has_setup_key: !!r.setup_key_enc,
        updated_at: r.updated_at,
        printed_at: r.printed_at,
      };
    }),
  );
  return c.json({ entries, unlockedUntil: c.get('unlockedUntil') > now() ? c.get('unlockedUntil') : null });
});

twofaRoutes.post('/twofa/unlock', async (c) => {
  const user = requireUser(c);
  const hash = c.get('sessionHash');
  if (!hash) throw new HttpError(401, 'Please sign in');
  await checkOwnPassword(c, user.id, (await c.req.json()).password);
  const until = now() + UNLOCK_MINUTES * 60_000;
  await c.get('svc').db.run('UPDATE sessions SET unlocked_until = ? WHERE token_hash = ?', [until, hash]);
  await audit(c, 'twofa_unlocked');
  return c.json({ unlockedUntil: until });
});

twofaRoutes.post('/twofa/lock', async (c) => {
  requireUser(c);
  const hash = c.get('sessionHash');
  if (hash) await c.get('svc').db.run('UPDATE sessions SET unlocked_until = NULL WHERE token_hash = ?', [hash]);
  return c.json({ ok: true });
});

twofaRoutes.post('/twofa', async (c) => {
  const user = requireUser(c);
  const svc = c.get('svc');
  const body = await c.req.json();
  const f = await fields(c, body);
  const codes = validCodes(body.codes);
  const id = newId();
  await svc.db.run(
    `INSERT INTO twofa (id, person_id, service, account_enc, codes_enc, setup_key_enc, notes_enc, visibility, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, f.person_id, f.service, f.account_enc, (await svc.vault.encryptField(JSON.stringify(codes)))!, f.setup_key_enc, f.notes_enc, f.visibility, user.id, now(), now()],
  );
  await audit(c, 'twofa_created', id, f.service);
  return c.json({ id });
});

twofaRoutes.get('/twofa/:id', async (c) => {
  const user = requireUser(c);
  requireUnlocked(c);
  const row = await load(c, user);
  await audit(c, 'twofa_viewed', row.id, row.service);
  return c.json(await reveal(c.get('svc'), row));
});

/** Edit details. Sending `codes` replaces the whole set, e.g. after generating new codes on the service. */
twofaRoutes.patch('/twofa/:id', async (c) => {
  const user = requireUser(c);
  requireUnlocked(c);
  const svc = c.get('svc');
  const row = await load(c, user);
  if (!canEdit(user, row)) throw new HttpError(403, 'Only the person who added these codes can change them');
  const body = await c.req.json();
  const f = await fields(c, body);
  // Only the owner decides who else can see their codes.
  if (row.created_by !== user.id) f.visibility = row.visibility;
  const codesEnc = body.codes === undefined ? row.codes_enc : await svc.vault.encryptField(JSON.stringify(validCodes(body.codes)));
  await svc.db.run(
    'UPDATE twofa SET person_id = ?, service = ?, account_enc = ?, codes_enc = ?, setup_key_enc = ?, notes_enc = ?, visibility = ?, updated_at = ? WHERE id = ?',
    [f.person_id, f.service, f.account_enc, codesEnc, f.setup_key_enc, f.notes_enc, f.visibility, now(), row.id],
  );
  await audit(c, body.codes === undefined ? 'twofa_updated' : 'twofa_codes_replaced', row.id, f.service);
  return c.json({ ok: true });
});

/** Cross a code off once it has been used (or undo that). */
twofaRoutes.post('/twofa/:id/codes/:index', async (c) => {
  const user = requireUser(c);
  requireUnlocked(c);
  const svc = c.get('svc');
  const row = await load(c, user);
  const codes = await decodeCodes(svc, row);
  const i = Number(c.req.param('index'));
  if (!Number.isInteger(i) || !codes[i]) throw new HttpError(404, 'No such code');
  const used = !!(await c.req.json()).used;
  codes[i].used_at = used ? now() : null;
  await svc.db.run('UPDATE twofa SET codes_enc = ?, updated_at = ? WHERE id = ?', [await svc.vault.encryptField(JSON.stringify(codes)), now(), row.id]);
  if (used) await audit(c, 'twofa_code_used', row.id, row.service);
  return c.json({ left: codes.filter((x) => !x.used_at).length });
});

twofaRoutes.delete('/twofa/:id', async (c) => {
  const user = requireUser(c);
  requireUnlocked(c);
  const row = await load(c, user);
  await c.get('svc').db.run('DELETE FROM twofa WHERE id = ?', [row.id]);
  await audit(c, 'twofa_deleted', row.id, row.service);
  return c.json({ ok: true });
});

/** Everything needed to print a sheet of codes. Printing happens in the browser. */
twofaRoutes.post('/twofa/print', async (c) => {
  const user = requireUser(c);
  requireUnlocked(c);
  const svc = c.get('svc');
  const ids = (await c.req.json()).ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100) throw new HttpError(400, 'Choose what to print');
  const rows = (await svc.db.all(`SELECT * FROM twofa WHERE id IN (${ids.map(() => '?').join(',')})`, ids.map(String))).filter((r) => canSee(user, r));
  if (!rows.length) throw new HttpError(404, 'Not found');
  await svc.db.run(`UPDATE twofa SET printed_at = ? WHERE id IN (${rows.map(() => '?').join(',')})`, [now(), ...rows.map((r) => r.id)]);
  await audit(c, 'twofa_printed', null, rows.map((r) => r.service).join(', '));
  return c.json(await Promise.all(rows.map((r) => reveal(svc, r))));
});
