import { Hono } from 'hono';
import { audit, baseUrl, checkOwnPassword, createToken, requireUser, str } from '../auth.js';
import { HttpError, type AppEnv, type Role } from '../context.js';
import { backupManifest } from '../backup.js';

export const adminRoutes = new Hono<AppEnv>();
const ROLES: Role[] = ['admin', 'editor', 'viewer'];

adminRoutes.get('/users', async (c) => {
  requireUser(c, 'admin');
  const users = await c.get('svc').db.all(
    `SELECT u.id, u.email, u.name, u.role, u.disabled, u.created_at,
            (SELECT MAX(created_at) FROM sessions s WHERE s.user_id = u.id) AS last_login,
            (SELECT COUNT(*) FROM recovery_codes r WHERE r.user_id = u.id AND r.used_at IS NULL) AS codes_left,
            (u.totp_secret_enc IS NOT NULL) AS two_step
       FROM users u ORDER BY u.created_at`,
  );
  return c.json(users);
});

adminRoutes.post('/invites', async (c) => {
  const user = requireUser(c, 'admin');
  const body = await c.req.json();
  const role = ROLES.includes(body.role) ? (body.role as Role) : 'viewer';
  const token = await createToken(c.get('svc'), 'invite', { role, createdBy: user.id, ttlHours: 72 });
  await audit(c, 'invite_created', role);
  return c.json({ url: `${baseUrl(c)}/#/invite/${token}`, expiresInHours: 72 });
});

adminRoutes.patch('/users/:id', async (c) => {
  const me = requireUser(c, 'admin');
  const db = c.get('svc').db;
  const id = c.req.param('id');
  const body = await c.req.json();
  const target = await db.get<{ role: Role }>('SELECT role FROM users WHERE id = ?', [id]);
  if (!target) throw new HttpError(404, 'User not found');
  if (id === me.id && (body.role && body.role !== 'admin' || body.disabled)) {
    throw new HttpError(400, "You can't demote or disable yourself. Ask another admin.");
  }
  if (body.role !== undefined) {
    if (!ROLES.includes(body.role)) throw new HttpError(400, 'Unknown role');
    await db.run('UPDATE users SET role = ? WHERE id = ?', [body.role, id]);
  }
  if (body.disabled !== undefined) {
    await db.run('UPDATE users SET disabled = ? WHERE id = ?', [body.disabled ? 1 : 0, id]);
    if (body.disabled) await db.run('DELETE FROM sessions WHERE user_id = ?', [id]);
  }
  await audit(c, 'user_updated', id, JSON.stringify(body));
  return c.json({ ok: true });
});

adminRoutes.delete('/users/:id', async (c) => {
  const me = requireUser(c, 'admin');
  const id = c.req.param('id');
  if (id === me.id) throw new HttpError(400, "You can't remove yourself");
  await c.get('svc').db.batch([
    { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [id] },
    { sql: 'DELETE FROM recovery_codes WHERE user_id = ?', args: [id] },
    { sql: 'DELETE FROM api_keys WHERE user_id = ?', args: [id] },
    // Their own 2FA codes go with them. Codes they shared with admins stay, so the team keeps access.
    { sql: "DELETE FROM twofa WHERE created_by = ? AND visibility = 'private'", args: [id] },
    { sql: 'DELETE FROM users WHERE id = ?', args: [id] },
  ]);
  await audit(c, 'user_removed', id);
  return c.json({ ok: true });
});

/** Admin helps a member who lost both password and recovery codes. */
adminRoutes.post('/users/:id/reset-link', async (c) => {
  const me = requireUser(c, 'admin');
  const id = c.req.param('id');
  if (!(await c.get('svc').db.get('SELECT id FROM users WHERE id = ?', [id]))) throw new HttpError(404, 'User not found');
  const token = await createToken(c.get('svc'), 'reset', { userId: id, createdBy: me.id, ttlHours: 24 });
  await audit(c, 'reset_link_created', id);
  return c.json({ url: `${baseUrl(c)}/#/reset/${token}`, expiresInHours: 24 });
});

/**
 * For a member who lost their phone and their recovery codes. Needs the admin's password, is logged,
 * and the member can see it's off in their settings. Their password is unchanged.
 */
adminRoutes.post('/users/:id/two-step/off', async (c) => {
  const me = requireUser(c, 'admin');
  const id = c.req.param('id');
  if (id === me.id) throw new HttpError(400, 'Turn off your own two-step sign-in in Settings › Account');
  await checkOwnPassword(c, me.id, (await c.req.json()).password);
  const db = c.get('svc').db;
  if (!(await db.get('SELECT id FROM users WHERE id = ?', [id]))) throw new HttpError(404, 'User not found');
  await db.run('UPDATE users SET totp_secret_enc = NULL, totp_last_step = NULL WHERE id = ?', [id]);
  await audit(c, 'two_step_reset_by_admin', id);
  return c.json({ ok: true });
});

adminRoutes.patch('/settings', async (c) => {
  requireUser(c, 'admin');
  const body = await c.req.json();
  const db = c.get('svc').db;
  await db.setSetting('vault_name', str(body.vaultName, 'Vault name', { required: true, max: 80 })!);
  await db.setSetting('shared_label', str(body.sharedLabel, 'Shared label', { required: true, max: 40 })!);
  await audit(c, 'settings_updated');
  return c.json({ ok: true });
});

adminRoutes.get('/audit', async (c) => {
  requireUser(c, 'admin');
  const rows = await c.get('svc').db.all(
    `SELECT a.id, a.action, a.target, a.detail, a.ip, a.at, u.name AS user_name
       FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300`,
  );
  return c.json(rows);
});

/**
 * Everything needed for a backup except file contents; the browser fetches files, zips and encrypts.
 * Other members' private 2FA codes are left out unless the server allows it (BACKUP_PRIVATE_2FA=allow)
 * and the admin asks for them. Needs the admin's password again; the activity log says what was in it.
 */
adminRoutes.post('/backup/manifest', async (c) => {
  const me = requireUser(c, 'admin');
  const svc = c.get('svc');
  const body = await c.req.json();
  await checkOwnPassword(c, me.id, body.password);
  const includePrivate = body.includePrivateTwofa === true;
  if (includePrivate && !svc.settings.backupPrivateTwofa) throw new HttpError(403, 'This server doesn’t allow other members’ private 2FA codes in backups');
  const manifest = await backupManifest(svc, { adminId: me.id, includePrivateTwofa: includePrivate });
  const twofa = manifest.twofa ?? [];
  const othersPrivate = twofa.filter((t) => t.created_by !== me.id && t.visibility === 'private').length;
  await audit(
    c,
    'backup_export',
    null,
    `${manifest.documents.length} documents, ${manifest.files.length} files, ${twofa.length} 2FA entries` +
      (includePrivate ? ` (${othersPrivate} private to other members)` : ` (${manifest.twofaLeftOut ?? 0} private entries of other members left out)`),
  );
  return c.json(manifest);
});
