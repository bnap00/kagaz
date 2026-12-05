import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { loadConfig } from '../server/config.js';
import { createApp, createServices } from '../server/app.js';

async function makeInstance() {
  const dir = mkdtempSync(path.join(tmpdir(), 'kagaz-test-'));
  const cfg = loadConfig({ DATA_DIR: dir, WEB_DIR: path.join(dir, 'none') } as NodeJS.ProcessEnv);
  const svc = await createServices(cfg);
  const app = createApp(svc);
  let cookie = '';
  const call = async (method: string, url: string, body?: unknown, extra: { csrf?: boolean } = {}) => {
    const headers: Record<string, string> = { cookie };
    if (extra.csrf !== false) headers['x-kagaz'] = '1';
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await app.request(url, { method, headers, body: payload });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return res;
  };
  const json = async (method: string, url: string, body?: unknown) => {
    const res = await call(method, url, body);
    const data = await res.json();
    if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${JSON.stringify(data)}`);
    return data as any;
  };
  return { svc, app, call, json, setCookie: (c: string) => (cookie = c), getCookie: () => cookie };
}

function png(w = 40, h = 25): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x80);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function pdf(locked = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 400]);
  const bytes = Buffer.from(await doc.save({ useObjectStreams: false }));
  if (!locked) return bytes;
  // Mark the PDF as encrypted the way e-Aadhaar files are (trailer /Encrypt entry).
  return Buffer.from(bytes.toString('latin1').replace('trailer\n<<', 'trailer\n<<\n/Encrypt 1 0 R'), 'latin1');
}

const form = (fields: Record<string, string>, files: [string, Uint8Array][]) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const [name, bytes] of files) fd.append('files', new File([bytes], name));
  return fd;
};

test('full family flow: setup, documents, versions, locked PDFs, print, recovery, invites, backup & restore', async () => {
  const a = await makeInstance();

  assert.equal((await a.json('GET', '/api/status')).setupRequired, true);
  const setup = await a.json('POST', '/api/setup', { familyName: 'Sharma family', name: 'Asha', email: 'asha@example.com', password: 'correct horse battery' });
  assert.equal(setup.recoveryCodes.length, 10);
  const status = await a.json('GET', '/api/status');
  assert.equal(status.user.role, 'admin');
  assert.equal(status.familyName, 'Sharma family');

  // CSRF header is enforced
  assert.equal((await a.call('POST', '/api/people', { name: 'x' }, { csrf: false })).status, 403);

  const types = await a.json('GET', '/api/types');
  const aadhaar = types.find((t: any) => t.name === 'Aadhaar');
  const bill = types.find((t: any) => t.name === 'Electricity bill');
  const { id: dad } = await a.json('POST', '/api/people', { name: 'Ramesh', relation: 'Father' });

  // An ID card with front & back, and a sensitive number that is encrypted in the DB
  const { id: docId } = await a.json('POST', '/api/documents', { person_id: dad, type_id: aadhaar.id, title: "Ramesh's Aadhaar", number: '1234 5678 9012' });
  const raw = await a.svc.db.get('SELECT number_enc FROM documents WHERE id = ?', [docId]);
  assert.match(raw!.number_enc, /^e1:/);
  await a.json('POST', `/api/documents/${docId}/versions`, form({ issued_on: '2020-01-10', labels: '["Front","Back"]' }, [['front.png', png()], ['back.png', png()]]));

  // Locked e-Aadhaar PDF is accepted, flagged, and its password remembered (encrypted)
  const v2 = await a.json('POST', `/api/documents/${docId}/versions`, form({ issued_on: '2024-03-01', pdf_password: 'RAME1965' }, [['eaadhaar.pdf', await pdf(true)]]));
  let doc = await a.json('GET', `/api/documents/${docId}`);
  assert.equal(doc.number, '1234 5678 9012');
  assert.equal(doc.versions.length, 2);
  assert.equal(doc.versions[0].id, v2.id, 'newest issue date is current');
  assert.equal(doc.versions[0].files[0].locked, true);
  assert.equal((await a.json('GET', `/api/versions/${v2.id}/pdf-password`)).password, 'RAME1965');

  // Unlocking = the browser uploads printable page images to the same version
  await a.json('POST', `/api/versions/${v2.id}/files`, form({ labels: '["Page 1 (unlocked)"]' }, [['page-1.png', png(210, 297)]]));
  doc = await a.json('GET', `/api/documents/${docId}`);
  assert.equal(doc.versions[0].files.length, 2);

  // Stored blobs are ciphertext, served bytes are the original
  const fileRow = await a.svc.db.get('SELECT * FROM files WHERE version_id = ? AND position = 0', [doc.versions[1].id]);
  const stored = await a.svc.storage.get(fileRow!.storage_key);
  assert.notDeepEqual(stored.subarray(0, 8), png().subarray(0, 8));
  const served = new Uint8Array(await (await a.call('GET', `/api/files/${fileRow!.id}`)).arrayBuffer());
  assert.deepEqual(Buffer.from(served), Buffer.from(png()));

  // Rejects unknown file types
  const bad = await a.call('POST', `/api/documents/${docId}/versions`, form({}, [['evil.html', new TextEncoder().encode('<script>')]]));
  assert.equal(bad.status, 400);

  // Bills: back-filling an older month doesn't replace the latest one
  const { id: billId } = await a.json('POST', '/api/documents', { type_id: bill.id, title: 'Electricity – home' });
  const nov = await a.json('POST', `/api/documents/${billId}/versions`, form({ period: '2026-11' }, [['nov.pdf', await pdf()]]));
  await a.json('POST', `/api/documents/${billId}/versions`, form({ period: '2026-10' }, [['oct.pdf', await pdf()]]));
  const list = await a.json('GET', '/api/documents');
  assert.equal(list.find((d: any) => d.id === billId).current.id, nov.id);

  // Print: ID card (old version, card layout) + locked version (prints the unlocked page, notes the locked one) + bill x2
  const printRes = await a.call('POST', '/api/print', {
    items: [
      { versionId: doc.versions[1].id, copies: 1 },
      { versionId: v2.id, copies: 1, layout: 'page' },
      { versionId: nov.id, copies: 2 },
    ],
  });
  assert.equal(printRes.status, 200);
  assert.equal(printRes.headers.get('content-type'), 'application/pdf');
  const printed = await PDFDocument.load(new Uint8Array(await printRes.arrayBuffer()));
  // 1 card page + 1 unlocked image page (locked original skipped) + 2 bill pages
  assert.equal(printed.getPageCount(), 4);
  // A version with only a locked PDF prints an explanation page instead of failing
  const lockedOnly = await a.json('POST', `/api/documents/${docId}/versions`, form({}, [['only-locked.pdf', await pdf(true)]]));
  const noteRes = await a.call('POST', '/api/print', { items: [{ versionId: lockedOnly.id }] });
  assert.equal((await PDFDocument.load(new Uint8Array(await noteRes.arrayBuffer()))).getPageCount(), 1);
  await a.json('DELETE', `/api/versions/${lockedOnly.id}`);

  // Invite a parent as viewer; viewers can't edit
  const invite = await a.json('POST', '/api/invites', { role: 'viewer' });
  const token = invite.url.split('/invite/')[1];
  const adminCookie = a.getCookie();
  a.setCookie('');
  assert.equal((await a.json('GET', `/api/auth/token/${token}`)).kind, 'invite');
  const joined = await a.json('POST', '/api/auth/accept-invite', { token, name: 'Ramesh', email: 'ramesh@example.com', password: 'mango season 1965' });
  assert.equal(joined.recoveryCodes.length, 10);
  assert.equal((await a.call('POST', '/api/people', { name: 'x' })).status, 403);
  assert.equal((await a.call('POST', '/api/print', { items: [{ versionId: nov.id }] })).status, 200);

  // Forgot password: recovery code works once
  a.setCookie('');
  const code = joined.recoveryCodes[0].toUpperCase();
  await a.json('POST', '/api/auth/recover', { email: 'ramesh@example.com', code, newPassword: 'new password here' });
  assert.equal((await a.call('POST', '/api/auth/recover', { email: 'ramesh@example.com', code, newPassword: 'another password' })).status, 400);
  a.setCookie('');
  assert.equal((await a.call('POST', '/api/auth/login', { email: 'ramesh@example.com', password: 'mango season 1965' })).status, 401);
  await a.json('POST', '/api/auth/login', { email: 'ramesh@example.com', password: 'new password here' });

  // Admin reset link (when codes are lost too)
  a.setCookie(adminCookie);
  const users = await a.json('GET', '/api/users');
  const ramesh = users.find((u: any) => u.email === 'ramesh@example.com');
  const reset = await a.json('POST', `/api/users/${ramesh.id}/reset-link`);
  a.setCookie('');
  await a.json('POST', '/api/auth/reset', { token: reset.url.split('/reset/')[1], password: 'reset by admin ok' });

  // Backup → restore into a brand new instance with a different master key
  a.setCookie(adminCookie);
  assert.equal((await a.call('POST', '/api/backup', { passphrase: 'short' })).status, 400);
  const backupRes = await a.call('POST', '/api/backup', { passphrase: 'family vault backup 2026' });
  assert.equal(backupRes.status, 200);
  const backup = new Uint8Array(await backupRes.arrayBuffer());
  assert.equal(Buffer.from(backup.subarray(0, 8)).toString(), 'KAGAZBK1');

  const b = await makeInstance();
  const wrong = new FormData();
  wrong.append('file', new File([backup], 'b.kagaz'));
  wrong.append('passphrase', 'nope nope nope');
  assert.equal((await b.call('POST', '/api/setup/restore', wrong)).status, 400);
  const fd = new FormData();
  fd.append('file', new File([backup], 'b.kagaz'));
  fd.append('passphrase', 'family vault backup 2026');
  const restored = await b.json('POST', '/api/setup/restore', fd);
  assert.deepEqual([restored.users, restored.documents], [2, 2]);
  await b.json('POST', '/api/auth/login', { email: 'asha@example.com', password: 'correct horse battery' });
  const bdoc = await b.json('GET', `/api/documents/${docId}`);
  assert.equal(bdoc.number, '1234 5678 9012');
  assert.equal((await b.json('GET', `/api/versions/${v2.id}/pdf-password`)).password, 'RAME1965');
  const bServed = new Uint8Array(await (await b.call('GET', `/api/files/${fileRow!.id}`)).arrayBuffer());
  assert.deepEqual(Buffer.from(bServed), Buffer.from(png()));
  assert.equal((await b.call('POST', '/api/setup/restore', fd)).status, 409);
});

test('login is rate limited and does not reveal which emails exist', async () => {
  const a = await makeInstance();
  await a.json('POST', '/api/setup', { familyName: 'F', name: 'A', email: 'a@example.com', password: 'long enough pw' });
  a.setCookie('');
  const unknown = await a.call('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'whatever123' });
  const wrong = await a.call('POST', '/api/auth/login', { email: 'a@example.com', password: 'whatever123' });
  assert.deepEqual(await unknown.json(), await wrong.json());
  let last = 0;
  for (let i = 0; i < 11; i++) last = (await a.call('POST', '/api/auth/login', { email: 'a@example.com', password: 'nope' + i })).status;
  assert.equal(last, 429);
});
