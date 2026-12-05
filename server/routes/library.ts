import { Hono } from 'hono';
import { audit, requireUser, str } from '../auth.js';
import { HttpError, newId, now, type AppEnv, type Services } from '../context.js';
import type { Row } from '../db.js';
import { compareVersionsDesc, deleteFiles, readFileBytes, storeFile, type FileRow } from '../files.js';

export const libraryRoutes = new Hono<AppEnv>();

const DATE = /^\d{4}-\d{2}(-\d{2})?$/;
export function date(value: unknown, field: string): string | null {
  const v = str(value, field, { max: 10 });
  if (v && !DATE.test(v)) throw new HttpError(400, `${field} must look like 2026-12 or 2026-12-31`);
  return v;
}

const fileView = (f: Row) => ({
  id: f.id,
  position: f.position,
  label: f.label,
  name: f.name,
  mime: f.mime,
  size: f.size,
  locked: !!f.locked,
});

// ---- People -------------------------------------------------------------------------

libraryRoutes.get('/people', async (c) => {
  requireUser(c);
  return c.json(await c.get('svc').db.all('SELECT id, name, relation, sort FROM people ORDER BY sort, created_at'));
});

libraryRoutes.post('/people', async (c) => {
  requireUser(c, 'editor');
  const body = await c.req.json();
  const id = newId();
  await c.get('svc').db.run('INSERT INTO people (id, name, relation, sort, created_at) VALUES (?, ?, ?, ?, ?)', [
    id,
    str(body.name, 'Name', { required: true, max: 80 }),
    str(body.relation, 'Relation', { max: 40 }),
    Number(body.sort ?? 100),
    now(),
  ]);
  await audit(c, 'person_created', id);
  return c.json({ id });
});

libraryRoutes.patch('/people/:id', async (c) => {
  requireUser(c, 'editor');
  const body = await c.req.json();
  await c.get('svc').db.run('UPDATE people SET name = ?, relation = ? WHERE id = ?', [
    str(body.name, 'Name', { required: true, max: 80 }),
    str(body.relation, 'Relation', { max: 40 }),
    c.req.param('id'),
  ]);
  return c.json({ ok: true });
});

libraryRoutes.delete('/people/:id', async (c) => {
  requireUser(c, 'editor');
  const db = c.get('svc').db;
  const n = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM documents WHERE person_id = ?', [c.req.param('id')]);
  if (Number(n!.n) > 0) throw new HttpError(409, 'Move or delete this person’s documents first');
  await db.run('DELETE FROM people WHERE id = ?', [c.req.param('id')]);
  await audit(c, 'person_deleted', c.req.param('id'));
  return c.json({ ok: true });
});

// ---- Document types ---------------------------------------------------------------------

const KINDS = ['identity', 'recurring', 'other'];
const LAYOUTS = ['card', 'page'];

libraryRoutes.get('/types', async (c) => {
  requireUser(c);
  return c.json(await c.get('svc').db.all('SELECT id, name, kind, print_layout, sort FROM doc_types ORDER BY sort, name'));
});

libraryRoutes.post('/types', async (c) => {
  requireUser(c, 'editor');
  const body = await c.req.json();
  if (!KINDS.includes(body.kind) || !LAYOUTS.includes(body.print_layout)) throw new HttpError(400, 'Invalid kind or layout');
  const id = newId();
  await c.get('svc').db.run('INSERT INTO doc_types (id, name, kind, print_layout, sort) VALUES (?, ?, ?, ?, 100)', [
    id,
    str(body.name, 'Name', { required: true, max: 60 }),
    body.kind,
    body.print_layout,
  ]);
  return c.json({ id });
});

libraryRoutes.patch('/types/:id', async (c) => {
  requireUser(c, 'editor');
  const body = await c.req.json();
  if (!KINDS.includes(body.kind) || !LAYOUTS.includes(body.print_layout)) throw new HttpError(400, 'Invalid kind or layout');
  await c.get('svc').db.run('UPDATE doc_types SET name = ?, kind = ?, print_layout = ? WHERE id = ?', [
    str(body.name, 'Name', { required: true, max: 60 }),
    body.kind,
    body.print_layout,
    c.req.param('id'),
  ]);
  return c.json({ ok: true });
});

libraryRoutes.delete('/types/:id', async (c) => {
  requireUser(c, 'editor');
  const db = c.get('svc').db;
  const n = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM documents WHERE type_id = ?', [c.req.param('id')]);
  if (Number(n!.n) > 0) throw new HttpError(409, 'Documents still use this category');
  await db.run('DELETE FROM doc_types WHERE id = ?', [c.req.param('id')]);
  return c.json({ ok: true });
});

// ---- Documents ----------------------------------------------------------------------------

/** Every document with its current version and that version's files. A vault holds hundreds of documents, not millions, so one pass is fine. */
libraryRoutes.get('/documents', async (c) => {
  requireUser(c);
  const db = c.get('svc').db;
  const docs = await db.all('SELECT id, person_id, type_id, title, archived, updated_at FROM documents ORDER BY title');
  const versions = await db.all('SELECT id, document_id, issued_on, expires_on, period, created_at FROM versions');
  const files = await db.all('SELECT id, version_id, position, label, name, mime, size, locked FROM files ORDER BY position');
  const filesByVersion = group(files, 'version_id');
  const versionsByDoc = group(versions, 'document_id');
  return c.json(
    docs.map((d) => {
      const vs = (versionsByDoc.get(d.id) ?? []).sort(compareVersionsDesc);
      const cur = vs[0];
      return {
        ...d,
        archived: !!d.archived,
        versionCount: vs.length,
        current: cur
          ? {
              id: cur.id,
              issued_on: cur.issued_on,
              expires_on: cur.expires_on,
              period: cur.period,
              created_at: cur.created_at,
              files: (filesByVersion.get(cur.id) ?? []).map(fileView),
            }
          : null,
      };
    }),
  );
});

libraryRoutes.post('/documents', async (c) => {
  const user = requireUser(c, 'editor');
  const svc = c.get('svc');
  const body = await c.req.json();
  const typeId = str(body.type_id, 'Category', { required: true })!;
  if (!(await svc.db.get('SELECT id FROM doc_types WHERE id = ?', [typeId]))) throw new HttpError(400, 'Unknown category');
  const personId = str(body.person_id, 'Person');
  if (personId && !(await svc.db.get('SELECT id FROM people WHERE id = ?', [personId]))) throw new HttpError(400, 'Unknown person');
  const id = newId();
  await svc.db.run(
    `INSERT INTO documents (id, person_id, type_id, title, number_enc, notes_enc, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      personId,
      typeId,
      str(body.title, 'Title', { required: true, max: 120 }),
      await svc.vault.encryptField(str(body.number, 'Number', { max: 60 })),
      await svc.vault.encryptField(str(body.notes, 'Notes', { max: 2000 })),
      user.id,
      now(),
      now(),
    ],
  );
  await audit(c, 'document_created', id);
  return c.json({ id });
});

libraryRoutes.get('/documents/:id', async (c) => {
  requireUser(c);
  const svc = c.get('svc');
  const doc = await svc.db.get('SELECT * FROM documents WHERE id = ?', [c.req.param('id')]);
  if (!doc) throw new HttpError(404, 'Document not found');
  const versions = (
    await svc.db.all(
      `SELECT v.*, u.name AS created_by_name FROM versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.document_id = ?`,
      [doc.id],
    )
  ).sort(compareVersionsDesc);
  const files = versions.length
    ? await svc.db.all(
        `SELECT id, version_id, position, label, name, mime, size, locked FROM files
          WHERE version_id IN (${versions.map(() => '?').join(',')}) ORDER BY position`,
        versions.map((v) => v.id),
      )
    : [];
  const filesByVersion = group(files, 'version_id');
  return c.json({
    id: doc.id,
    person_id: doc.person_id,
    type_id: doc.type_id,
    title: doc.title,
    number: await svc.vault.decryptField(doc.number_enc),
    notes: await svc.vault.decryptField(doc.notes_enc),
    archived: !!doc.archived,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    versions: await Promise.all(versions.map(async (v) => ({
      id: v.id,
      issued_on: v.issued_on,
      expires_on: v.expires_on,
      period: v.period,
      notes: await svc.vault.decryptField(v.notes_enc),
      hasPdfPassword: !!v.pdf_password_enc,
      created_by_name: v.created_by_name,
      created_at: v.created_at,
      files: (filesByVersion.get(v.id) ?? []).map(fileView),
    }))),
  });
});

libraryRoutes.patch('/documents/:id', async (c) => {
  requireUser(c, 'editor');
  const svc = c.get('svc');
  const body = await c.req.json();
  const id = c.req.param('id');
  if (!(await svc.db.get('SELECT id FROM documents WHERE id = ?', [id]))) throw new HttpError(404, 'Document not found');
  await svc.db.run(
    'UPDATE documents SET person_id = ?, type_id = ?, title = ?, number_enc = ?, notes_enc = ?, archived = ?, updated_at = ? WHERE id = ?',
    [
      str(body.person_id, 'Person'),
      str(body.type_id, 'Category', { required: true }),
      str(body.title, 'Title', { required: true, max: 120 }),
      await svc.vault.encryptField(str(body.number, 'Number', { max: 60 })),
      await svc.vault.encryptField(str(body.notes, 'Notes', { max: 2000 })),
      body.archived ? 1 : 0,
      now(),
      id,
    ],
  );
  await audit(c, 'document_updated', id);
  return c.json({ ok: true });
});

libraryRoutes.delete('/documents/:id', async (c) => {
  requireUser(c, 'editor');
  const svc = c.get('svc');
  const id = c.req.param('id');
  const versions = await svc.db.all('SELECT id FROM versions WHERE document_id = ?', [id]);
  for (const v of versions) await deleteVersion(svc, v.id);
  await svc.db.run('DELETE FROM documents WHERE id = ?', [id]);
  await audit(c, 'document_deleted', id);
  return c.json({ ok: true });
});

// ---- Versions & files ---------------------------------------------------------------------

/** Multipart: fields issued_on, expires_on, period, notes, pdf_password, labels (JSON array) and one or more `files`. */
libraryRoutes.post('/documents/:id/versions', async (c) => {
  const user = requireUser(c, 'editor');
  const svc = c.get('svc');
  const docId = c.req.param('id');
  const body = await c.req.parseBody({ all: true });
  const files = collectFiles(body.files);
  const labels = parseLabels(body.labels);
  const uploads = await Promise.all(files.map(async (f, i) => ({ bytes: new Uint8Array(await f.arrayBuffer()), name: f.name, label: labels[i] })));
  const versionId = await insertVersion(svc, user.id, docId, body, uploads);
  await audit(c, 'version_uploaded', docId, `${files.length} file(s)`);
  return c.json({ id: versionId });
});

/** Creates a version with its files (web uploads and the MCP add_version tool share this). */
export async function insertVersion(
  svc: Services,
  userId: string,
  docId: string,
  fields: Record<string, unknown>,
  files: { bytes: Uint8Array; name?: string | null; label?: string | null }[],
): Promise<string> {
  if (!(await svc.db.get('SELECT id FROM documents WHERE id = ?', [docId]))) throw new HttpError(404, 'Document not found');
  if (files.length === 0) throw new HttpError(400, 'Add at least one file');
  if (files.length > 20) throw new HttpError(400, 'At most 20 files per upload');
  const versionId = newId();
  await svc.db.run(
    `INSERT INTO versions (id, document_id, issued_on, expires_on, period, notes_enc, pdf_password_enc, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      versionId,
      docId,
      date(fields.issued_on, 'Issue date'),
      date(fields.expires_on, 'Expiry date'),
      date(fields.period, 'Period'),
      await svc.vault.encryptField(str(fields.notes, 'Notes', { max: 2000 })),
      await svc.vault.encryptField(str(fields.pdf_password, 'PDF password', { max: 100 })),
      userId,
      now(),
    ],
  );
  try {
    for (const [i, f] of files.entries()) await storeFile(svc, versionId, i, f);
  } catch (e) {
    await deleteVersion(svc, versionId);
    throw e;
  }
  await svc.db.run('UPDATE documents SET updated_at = ? WHERE id = ?', [now(), docId]);
  return versionId;
}

libraryRoutes.patch('/versions/:id', async (c) => {
  requireUser(c, 'editor');
  const svc = c.get('svc');
  const body = await c.req.json();
  const sets = ['issued_on = ?', 'expires_on = ?', 'period = ?', 'notes_enc = ?'];
  const args: (string | null)[] = [
    date(body.issued_on, 'Issue date'),
    date(body.expires_on, 'Expiry date'),
    date(body.period, 'Period'),
    await svc.vault.encryptField(str(body.notes, 'Notes', { max: 2000 })),
  ];
  if ('pdf_password' in body) {
    sets.push('pdf_password_enc = ?');
    args.push(await svc.vault.encryptField(str(body.pdf_password, 'PDF password', { max: 100 })));
  }
  await svc.db.run(`UPDATE versions SET ${sets.join(', ')} WHERE id = ?`, [...args, c.req.param('id')]);
  return c.json({ ok: true });
});

libraryRoutes.delete('/versions/:id', async (c) => {
  requireUser(c, 'editor');
  await deleteVersion(c.get('svc'), c.req.param('id'));
  await audit(c, 'version_deleted', c.req.param('id'));
  return c.json({ ok: true });
});

/** The remembered PDF password (e.g. for the original e-Aadhaar file), revealed on demand and audited. */
libraryRoutes.get('/versions/:id/pdf-password', async (c) => {
  requireUser(c);
  const svc = c.get('svc');
  const v = await svc.db.get('SELECT pdf_password_enc FROM versions WHERE id = ?', [c.req.param('id')]);
  if (!v) throw new HttpError(404, 'Version not found');
  await audit(c, 'pdf_password_viewed', c.req.param('id'));
  return c.json({ password: await svc.vault.decryptField(v.pdf_password_enc) });
});

/** Add files to an existing version, e.g. the unlocked copy of a password-protected PDF. */
libraryRoutes.post('/versions/:id/files', async (c) => {
  requireUser(c, 'editor');
  const svc = c.get('svc');
  const versionId = c.req.param('id');
  if (!(await svc.db.get('SELECT id FROM versions WHERE id = ?', [versionId]))) throw new HttpError(404, 'Version not found');
  const body = await c.req.parseBody({ all: true });
  const files = collectFiles(body.files);
  const labels = parseLabels(body.labels);
  const start = Number((await svc.db.get<{ n: number }>('SELECT COALESCE(MAX(position) + 1, 0) AS n FROM files WHERE version_id = ?', [versionId]))!.n);
  const ids: string[] = [];
  for (const [i, f] of files.entries()) {
    ids.push(await storeFile(svc, versionId, start + i, { bytes: new Uint8Array(await f.arrayBuffer()), name: f.name, label: labels[i] }));
  }
  await audit(c, 'files_added', versionId, `${files.length} file(s)`);
  return c.json({ ids });
});

libraryRoutes.get('/files/:id', async (c) => {
  requireUser(c);
  const svc = c.get('svc');
  const f = await svc.db.get<FileRow>('SELECT * FROM files WHERE id = ?', [c.req.param('id')]);
  if (!f) throw new HttpError(404, 'File not found');
  const download = c.req.query('download') === '1';
  if (download) await audit(c, 'file_downloaded', f.id, f.name);
  const bytes = await readFileBytes(svc, f);
  const name = (f.name ?? `file-${f.position + 1}`).replace(/[^\w.\- ]+/g, '_');
  return c.body(new Uint8Array(bytes), 200, {
    'content-type': f.mime,
    'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${name}"`,
    'cache-control': 'private, max-age=3600',
  });
});

libraryRoutes.delete('/files/:id', async (c) => {
  requireUser(c, 'editor');
  const svc = c.get('svc');
  const f = await svc.db.get('SELECT * FROM files WHERE id = ?', [c.req.param('id')]);
  if (!f) throw new HttpError(404, 'File not found');
  await deleteFiles(svc, [f]);
  await audit(c, 'file_deleted', f.id);
  return c.json({ ok: true });
});

// ---- Printing -------------------------------------------------------------------------------
// Print PDFs are built in the browser (shared/print.ts), which also opens locked PDFs with their
// remembered password. The server only describes versions and records what was printed.

libraryRoutes.get('/versions/:id', async (c) => {
  requireUser(c);
  const v = await c.get('svc').db.get(
    `SELECT v.id, v.document_id, v.pdf_password_enc, d.title, t.print_layout FROM versions v
       JOIN documents d ON d.id = v.document_id JOIN doc_types t ON t.id = d.type_id WHERE v.id = ?`,
    [c.req.param('id')],
  );
  if (!v) throw new HttpError(404, 'This version no longer exists');
  const files = await c.get('svc').db.all('SELECT id, version_id, position, label, name, mime, size, locked FROM files WHERE version_id = ? ORDER BY position', [v.id]);
  return c.json({ id: v.id, document_id: v.document_id, title: v.title, print_layout: v.print_layout, hasPdfPassword: !!v.pdf_password_enc, files: files.map(fileView) });
});

libraryRoutes.post('/print/log', async (c) => {
  requireUser(c);
  const body = await c.req.json();
  await audit(c, 'print', null, str(body.summary, 'Summary', { max: 500 }));
  return c.json({ ok: true });
});

// ---- helpers ---------------------------------------------------------------------------------

export function group<T extends Row>(rows: T[], key: string) {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const list = m.get(r[key]) ?? [];
    list.push(r);
    m.set(r[key], list);
  }
  return m;
}

function collectFiles(value: unknown): File[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const files = list.filter((v): v is File => v instanceof File);
  if (files.length > 20) throw new HttpError(400, 'At most 20 files per upload');
  return files;
}

function parseLabels(value: unknown): (string | null)[] {
  if (typeof value !== 'string') return [];
  try {
    const arr = JSON.parse(value);
    return Array.isArray(arr) ? arr.map((l) => (typeof l === 'string' ? l.slice(0, 40) : null)) : [];
  } catch {
    return [];
  }
}

export async function deleteVersion(svc: Services, versionId: string) {
  const files = await svc.db.all('SELECT * FROM files WHERE version_id = ?', [versionId]);
  await deleteFiles(svc, files);
  await svc.db.run('DELETE FROM versions WHERE id = ?', [versionId]);
}
