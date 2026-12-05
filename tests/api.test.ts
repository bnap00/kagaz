import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { loadConfig } from '../server/node/config.js';
import { createNodeServices } from '../server/node/services.js';
import { createApi } from '../server/app.js';
import { cleanup } from '../server/auth.js';
import { loginProof } from '../shared/passwords.js';
import { buildPrintPdf, type PrintItem } from '../shared/print.js';
import { packBackup, unpackBackup } from '../shared/backupFormat.js';
import { normalizeSetupKey, parseBackupCodes } from '../shared/twofa.js';
import { base32Encode, newTotpSecret, totpCode, totpStep } from '../shared/totp.js';

const P = loginProof; // the browser stretches passwords before sending them

async function makeInstance(env: Record<string, string> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kagaz-test-'));
  const cfg = loadConfig({ DATA_DIR: dir, WEB_DIR: path.join(dir, 'none'), ...env } as NodeJS.ProcessEnv);
  const svc = await createNodeServices(cfg);
  const app = createApi(() => svc);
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

test('full flow: setup, documents, versions, locked PDFs, print, recovery, invites, backup & restore', async () => {
  const a = await makeInstance();

  assert.equal((await a.json('GET', '/api/status')).setupRequired, true);
  const setup = await a.json('POST', '/api/setup', { vaultName: 'Sharma family', name: 'Asha', email: 'asha@example.com', password: await P('asha@example.com', 'correct horse battery') });
  assert.equal(setup.recoveryCodes.length, 10);
  const status = await a.json('GET', '/api/status');
  assert.equal(status.user.role, 'admin');
  assert.equal(status.vaultName, 'Sharma family');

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

  // Print (built in the browser): fetch version info + file bytes, then build one PDF
  const printItem = async (versionId: string, layout?: 'card' | 'page'): Promise<PrintItem> => {
    const v = await a.json('GET', `/api/versions/${versionId}`);
    const files = await Promise.all(
      v.files.map(async (f: any) => ({ name: f.name, mime: f.mime, locked: f.locked, bytes: new Uint8Array(await (await a.call('GET', `/api/files/${f.id}`)).arrayBuffer()) })),
    );
    return { title: v.title, layout: layout ?? v.print_layout, copies: 1, files };
  };
  const items = [await printItem(doc.versions[1].id), await printItem(v2.id, 'card'), { ...(await printItem(nov.id)), copies: 2 }];
  const printed = await PDFDocument.load(await buildPrintPdf(items));
  // 1 card page (front+back) + 1 full page (portrait unlocked page stays full size even in card mode; locked original skipped) + 2 bill pages
  assert.equal(printed.getPageCount(), 4);
  // A version with only a locked PDF prints an explanation page instead of failing
  const lockedOnly = await a.json('POST', `/api/documents/${docId}/versions`, form({}, [['only-locked.pdf', await pdf(true)]]));
  assert.equal((await PDFDocument.load(await buildPrintPdf([await printItem(lockedOnly.id)]))).getPageCount(), 1);
  await a.json('DELETE', `/api/versions/${lockedOnly.id}`);

  // Invite a parent as viewer; viewers can't edit
  const invite = await a.json('POST', '/api/invites', { role: 'viewer' });
  const token = invite.url.split('/invite/')[1];
  const adminCookie = a.getCookie();
  a.setCookie('');
  assert.equal((await a.json('GET', `/api/auth/token/${token}`)).kind, 'invite');
  const joined = await a.json('POST', '/api/auth/accept-invite', { token, name: 'Ramesh', email: 'ramesh@example.com', password: await P('ramesh@example.com', 'mango season 1965') });
  assert.equal(joined.recoveryCodes.length, 10);
  assert.equal((await a.call('POST', '/api/people', { name: 'x' })).status, 403);
  assert.equal((await a.call('GET', `/api/versions/${nov.id}`)).status, 200);
  assert.equal((await a.call('POST', '/api/print/log', { summary: 'bill' })).status, 200);

  // Forgot password: recovery code works once
  a.setCookie('');
  const code = joined.recoveryCodes[0].toUpperCase();
  await a.json('POST', '/api/auth/recover', { email: 'ramesh@example.com', code, newPassword: await P('ramesh@example.com', 'new password here') });
  assert.equal((await a.call('POST', '/api/auth/recover', { email: 'ramesh@example.com', code, newPassword: await P('ramesh@example.com', 'another password') })).status, 400);
  a.setCookie('');
  assert.equal((await a.call('POST', '/api/auth/login', { email: 'ramesh@example.com', password: await P('ramesh@example.com', 'mango season 1965') })).status, 401);
  await a.json('POST', '/api/auth/login', { email: 'ramesh@example.com', password: await P('ramesh@example.com', 'new password here') });
  // Plain-text passwords are refused: only stretched proofs are accepted
  assert.equal((await a.call('POST', '/api/auth/login', { email: 'ramesh@example.com', password: 'new password here' })).status, 400);

  // Admin reset link (when codes are lost too)
  a.setCookie(adminCookie);
  const users = await a.json('GET', '/api/users');
  const ramesh = users.find((u: any) => u.email === 'ramesh@example.com');
  const reset = await a.json('POST', `/api/users/${ramesh.id}/reset-link`);
  a.setCookie('');
  await a.json('POST', '/api/auth/reset', { token: reset.url.split('/reset/')[1], password: await P('ramesh@example.com', 'reset by admin ok') });

  // Backup (built in the browser): manifest + file bytes, zipped and encrypted with the passphrase
  a.setCookie(adminCookie);
  await a.json('POST', '/api/twofa', { service: 'Google', account: 'asha@gmail.com', codes: ['1111 2222', '3333 4444'], visibility: 'private' });
  // It contains every member's 2FA codes, so the admin must enter their password again.
  assert.equal((await a.call('GET', '/api/backup/manifest')).status, 404);
  assert.equal((await a.call('POST', '/api/backup/manifest', {})).status, 400);
  assert.equal((await a.call('POST', '/api/backup/manifest', { password: await P('asha@example.com', 'wrong password!!') })).status, 400);
  const manifest = await a.json('POST', '/api/backup/manifest', { password: await P('asha@example.com', 'correct horse battery') });
  const exported = (await a.json('GET', '/api/audit')).find((r: any) => r.action === 'backup_export');
  assert.match(exported.detail, /1 2FA entries/);
  assert.equal(manifest.twofa[0].codes[1].code, '3333 4444');
  assert.equal(manifest.documents.find((d: any) => d.id === docId).number, '1234 5678 9012');
  const blobs = new Map<string, Uint8Array>();
  for (const f of manifest.files) blobs.set(f.id, new Uint8Array(await (await a.call('GET', `/api/files/${f.id}`)).arrayBuffer()));
  const backup = await packBackup(manifest, blobs, 'family vault backup 2026');
  assert.equal(Buffer.from(backup.subarray(0, 8)).toString(), 'KAGAZBK1');
  await assert.rejects(unpackBackup(backup, 'nope nope nope'), /Wrong passphrase/);

  // Restore into a brand new instance with a different master key
  const b = await makeInstance();
  const opened = await unpackBackup(backup, 'family vault backup 2026');
  const files = [];
  for (const f of opened.manifest.files) {
    const fd = new FormData();
    fd.append('file', new File([opened.files.get(f.id)! as Uint8Array<ArrayBuffer>], f.id));
    files.push({ ...f, ...(await b.json('POST', '/api/setup/restore/file', fd)) });
  }
  const restored = await b.json('POST', '/api/setup/restore/finish', { ...opened.manifest, files });
  assert.deepEqual([restored.users, restored.documents], [2, 2]);
  await b.json('POST', '/api/auth/login', { email: 'asha@example.com', password: await P('asha@example.com', 'correct horse battery') });
  const bdoc = await b.json('GET', `/api/documents/${docId}`);
  assert.equal(bdoc.number, '1234 5678 9012');
  assert.equal((await b.json('GET', `/api/versions/${v2.id}/pdf-password`)).password, 'RAME1965');
  const bServed = new Uint8Array(await (await b.call('GET', `/api/files/${fileRow!.id}`)).arrayBuffer());
  assert.deepEqual(Buffer.from(bServed), Buffer.from(png()));
  assert.equal(restored.twofa, 1);
  await b.json('POST', '/api/twofa/unlock', { password: await P('asha@example.com', 'correct horse battery') });
  const [bEntry] = (await b.json('GET', '/api/twofa')).entries;
  assert.deepEqual((await b.json('GET', `/api/twofa/${bEntry.id}`)).codes.map((c: any) => c.code), ['1111 2222', '3333 4444']);
  assert.equal((await b.call('POST', '/api/setup/restore/finish', { ...opened.manifest, files })).status, 409);
});

test('login is rate limited and does not reveal which emails exist', async () => {
  const a = await makeInstance();
  await a.json('POST', '/api/setup', { vaultName: 'F', name: 'A', email: 'a@example.com', password: await P('a@example.com', 'long enough pw') });
  a.setCookie('');
  const wrongProof = await P('a@example.com', 'whatever123');
  const unknown = await a.call('POST', '/api/auth/login', { email: 'nobody@example.com', password: wrongProof });
  const wrong = await a.call('POST', '/api/auth/login', { email: 'a@example.com', password: wrongProof });
  assert.deepEqual(await unknown.json(), await wrong.json());
  let last = 0;
  for (let i = 0; i < 11; i++) last = (await a.call('POST', '/api/auth/login', { email: 'a@example.com', password: wrongProof })).status;
  assert.equal(last, 429);
  await cleanup(a.svc); // daily housekeeping (Node timer / Workers cron) runs cleanly
});

test('MCP: API keys, read tools, write tools, roles and revocation', async () => {
  const a = await makeInstance();
  await a.json('POST', '/api/setup', { vaultName: 'Sharma family', name: 'Asha', email: 'asha@example.com', password: await P('asha@example.com', 'correct horse battery') });
  const types = await a.json('GET', '/api/types');
  const { id: dad } = await a.json('POST', '/api/people', { name: 'Ramesh', relation: 'Father' });
  const { id: docId } = await a.json('POST', '/api/documents', { person_id: dad, type_id: types.find((t: any) => t.name === 'Passport').id, title: "Ramesh's Passport", number: 'Z1234567' });
  await a.json('POST', `/api/documents/${docId}/versions`, form({ issued_on: '2017-01-10', expires_on: new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10) }, [['photo.png', png()]]));

  const readKey = await a.json('POST', '/api/me/api-keys', { name: 'Claude (read)', access: 'read' });
  const writeKey = await a.json('POST', '/api/me/api-keys', { name: 'Claude (write)', access: 'write' });
  assert.match(readKey.key, /^kgz_/);
  assert.equal(readKey.connectorUrl, `${readKey.endpoint}/k/${readKey.key}`);
  const keys = await a.json('GET', '/api/me/api-keys');
  assert.equal(keys.length, 2);
  assert.ok(!JSON.stringify(keys).includes(readKey.key), 'keys are never listed again');

  let rpcId = 0;
  const mcp = async (key: string | null, method: string, params?: unknown, opts: { url?: string; origin?: string } = {}) => {
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (key) headers.authorization = `Bearer ${key}`;
    if (opts.origin) headers.origin = opts.origin;
    return a.app.request(opts.url ?? 'http://localhost/api/mcp', { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  };
  const call = async (key: string, name: string, args: unknown = {}) => {
    const res = await mcp(key, 'tools/call', { name, arguments: args });
    assert.equal(res.status, 200);
    return ((await res.json()) as any).result;
  };

  // Auth: no key, bad key, wrong origin; no cookies or CSRF header involved
  assert.equal((await mcp(null, 'initialize')).status, 401);
  assert.equal((await mcp('kgz_nope', 'initialize')).status, 401);
  assert.equal((await mcp(readKey.key, 'initialize', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await a.app.request('http://localhost/api/mcp', { method: 'GET', headers: { authorization: `Bearer ${readKey.key}` } })).status, 405);

  const init = (await (await mcp(readKey.key, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })).json()) as any;
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'kagaz');
  const notif = await a.app.request('http://localhost/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${readKey.key}` }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(notif.status, 202);

  // The key can also live in the URL, for apps that only take a URL
  const viaUrl = (await (await mcp(null, 'tools/list', {}, { url: `http://localhost/api/mcp/k/${readKey.key}` })).json()) as any;
  const readTools = viaUrl.result.tools.map((t: any) => t.name);
  assert.deepEqual(readTools.sort(), ['expiring_documents', 'get_document', 'get_file', 'list_people', 'search_documents']);
  const writeTools = ((await (await mcp(writeKey.key, 'tools/list')).json()) as any).result.tools.map((t: any) => t.name);
  assert.ok(writeTools.includes('create_document') && writeTools.includes('add_version'));

  // Read tools
  const found = (await call(readKey.key, 'search_documents', { query: 'ramesh passport' })).structuredContent;
  assert.equal(found.count, 1);
  assert.match(found.documents[0].status, /expires in \d+ days/);
  assert.match(found.documents[0].url, new RegExp(`#/doc/${docId}$`));
  assert.equal((await call(readKey.key, 'search_documents', { query: 'electricity' })).structuredContent.count, 0);
  assert.equal((await call(readKey.key, 'expiring_documents', { within_days: 60 })).structuredContent.count, 1);
  const detail = (await call(readKey.key, 'get_document', { document_id: docId })).structuredContent;
  assert.equal(detail.number, '••••4567', 'numbers are masked by default');
  assert.equal((await call(readKey.key, 'get_document', { document_id: docId, include_number: true })).structuredContent.number, 'Z1234567');
  const file = await call(readKey.key, 'get_file', { file_id: detail.versions[0].files[0].id });
  assert.equal(file.content[1].type, 'image');
  assert.equal(file.content[1].mimeType, 'image/png');
  const denied = ((await (await mcp(readKey.key, 'tools/call', { name: 'create_document', arguments: { title: 'x', category: 'Other' } })).json()) as any);
  assert.equal(denied.error.code, -32602, 'a read key cannot see write tools');

  // Write tools: file this month's electricity bill, including a locked PDF with its password
  const created = (await call(writeKey.key, 'create_document', { title: 'Electricity, MG Road home', category: 'electricity bill' })).structuredContent;
  const added = (await call(writeKey.key, 'add_version', { document_id: created.id, period: '2026-11', pdf_password: 'BILL123', files: [{ name: 'bill.pdf', data: Buffer.from(await pdf(true)).toString('base64') }] })).structuredContent;
  assert.ok(added.version_id);
  assert.equal(added.note, undefined);
  const bill = await a.json('GET', `/api/documents/${created.id}`);
  assert.equal(bill.versions[0].period, '2026-11');
  assert.equal(bill.versions[0].files[0].locked, true);
  assert.equal(bill.versions[0].hasPdfPassword, true);
  const badCategory = await call(writeKey.key, 'create_document', { title: 'x', category: 'Spaceship' });
  assert.equal(badCategory.isError, true);
  const badFile = await call(writeKey.key, 'add_version', { document_id: created.id, files: [{ data: Buffer.from('hello').toString('base64') }] });
  assert.equal(badFile.isError, true);
  assert.match(badFile.content[0].text, /JPEG, PNG and PDF/);

  // Everything is in the activity log
  const log = await a.json('GET', '/api/audit');
  const actions = log.map((e: any) => e.action);
  for (const x of ['api_key_created', 'mcp_search_documents', 'mcp_get_file', 'mcp_number_viewed', 'version_uploaded']) assert.ok(actions.includes(x), x);

  // Revoked keys stop working immediately
  await a.json('DELETE', `/api/me/api-keys/${writeKey.id}`);
  assert.equal((await mcp(writeKey.key, 'tools/list')).status, 401);
});

test('setup wizard seeds a vault for its use', async () => {
  const a = await makeInstance();
  await a.json('POST', '/api/setup', {
    kind: 'business',
    vaultName: 'Sharma Traders',
    people: ['Ramesh', 'Meera', 'ramesh', 'Asha'],
    name: 'Asha',
    email: 'asha@example.com',
    password: await P('asha@example.com', 'correct horse battery'),
  });
  const status = await a.json('GET', '/api/status');
  assert.deepEqual([status.vaultName, status.vaultKind, status.sharedLabel], ['Sharma Traders', 'business', 'Business']);
  const people = await a.json('GET', '/api/people');
  assert.deepEqual(people.map((p: any) => p.name), ['Asha', 'Ramesh', 'Meera'], 'self first, duplicates dropped');
  assert.equal(people[0].relation, 'Owner');
  const types = (await a.json('GET', '/api/types')).map((t: any) => t.name);
  assert.ok(types.includes('GST registration') && types.includes('Udyam registration'));
  await a.json('PATCH', '/api/settings', { vaultName: 'Sharma Traders LLP', sharedLabel: 'Company' });
  assert.equal((await a.json('GET', '/api/status')).sharedLabel, 'Company');
});

test('2FA codes: private by default, hidden until unlocked, never over MCP', async () => {
  const a = await makeInstance();
  await a.json('POST', '/api/setup', { kind: 'household', vaultName: 'Sharma family', name: 'Asha', email: 'asha@example.com', password: await P('asha@example.com', 'correct horse battery') });
  const adminCookie = a.getCookie();
  const google = await a.json('POST', '/api/twofa', {
    service: 'Google',
    account: 'asha@gmail.com',
    codes: parseBackupCodes('Backup codes for asha@gmail.com\n1. 1234 5678    6. 2345 6789\n2. 3456 7890\n(Each code can be used once.)'),
    setup_key: 'jbsw y3dp ehpk 3pxp',
    visibility: 'private',
  });
  const shared = await a.json('POST', '/api/twofa', { service: 'GoDaddy', codes: ['aaaa-1111', 'bbbb-2222'], visibility: 'admins' });

  // Listing never includes codes, and viewing needs the password first
  const list = await a.json('GET', '/api/twofa');
  assert.equal(list.unlockedUntil, null);
  assert.ok(!JSON.stringify(list).includes('1234 5678'));
  assert.deepEqual(list.entries.find((e: any) => e.id === google.id).total, 3);
  assert.equal((await a.call('GET', `/api/twofa/${google.id}`)).status, 423);
  assert.equal((await a.call('POST', '/api/twofa/unlock', { password: await P('asha@example.com', 'wrong password!!') })).status, 400);
  await a.json('POST', '/api/twofa/unlock', { password: await P('asha@example.com', 'correct horse battery') });
  const full = await a.json('GET', `/api/twofa/${google.id}`);
  assert.deepEqual(full.codes.map((c: any) => c.code), ['1234 5678', '2345 6789', '3456 7890']);
  assert.equal(full.setup_key, 'JBSWY3DPEHPK3PXP');
  assert.equal((await a.json('POST', `/api/twofa/${google.id}/codes/0`, { used: true })).left, 2);
  const printed = await a.json('POST', '/api/twofa/print', { ids: [google.id, shared.id] });
  assert.equal(printed.length, 2);
  await a.json('POST', '/api/twofa/lock');
  assert.equal((await a.call('GET', `/api/twofa/${google.id}`)).status, 423);

  // Another admin sees only the entry shared with admins; an editor sees neither
  const invite = async (role: string, email: string) => {
    a.setCookie(adminCookie);
    const { url } = await a.json('POST', '/api/invites', { role });
    a.setCookie('');
    await a.json('POST', '/api/auth/accept-invite', { token: url.split('/invite/')[1], name: email, email, password: await P(email, 'another long pw') });
    await a.json('POST', '/api/twofa/unlock', { password: await P(email, 'another long pw') });
  };
  await invite('admin', 'ravi@example.com');
  assert.deepEqual((await a.json('GET', '/api/twofa')).entries.map((e: any) => e.service), ['GoDaddy']);
  assert.equal((await a.call('GET', `/api/twofa/${google.id}`)).status, 404);
  assert.equal((await a.json('GET', `/api/twofa/${shared.id}`)).codes.length, 2);
  await invite('editor', 'meera@example.com');
  assert.deepEqual((await a.json('GET', '/api/twofa')).entries, []);
  assert.equal((await a.call('GET', `/api/twofa/${shared.id}`)).status, 404);
  assert.equal((await a.call('POST', '/api/twofa/print', { ids: [shared.id] })).status, 404);

  // AI assistant keys can't reach 2FA codes
  a.setCookie(adminCookie);
  const { key } = await a.json('POST', '/api/me/api-keys', { name: 'Claude', access: 'write' });
  a.setCookie('');
  const res = await a.app.request('http://localhost/api/twofa', { headers: { authorization: `Bearer ${key}` } });
  assert.equal(res.status, 401);
  const tools = await a.app.request('http://localhost/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.ok(!JSON.stringify(await tools.json()).toLowerCase().includes('2fa'));
});

test('backup code parser', () => {
  assert.deepEqual(parseBackupCodes('1. 1234 5678\t2. 2345 6789\n3. 3456 7890  4. 4567 8901'), ['1234 5678', '2345 6789', '3456 7890', '4567 8901']);
  assert.deepEqual(parseBackupCodes('a1b2c-3d4e5\nf6g7h-8i9j0\n\nSave these codes!'), ['a1b2c-3d4e5', 'f6g7h-8i9j0']);
  assert.deepEqual(parseBackupCodes('Google Account\nname@gmail.com\n12345678, 23456789'), ['12345678', '23456789']);
  assert.equal(normalizeSetupKey('otpauth://totp/Acme:me?secret=jbswy3dpehpk3pxp&issuer=Acme'), 'JBSWY3DPEHPK3PXP');
});

test('TOTP matches the RFC 6238 test vector', async () => {
  const secret = base32Encode(new TextEncoder().encode('12345678901234567890'));
  assert.equal(await totpCode(secret, Math.floor(59 / 30)), '287082');
  assert.equal(await totpCode(secret, Math.floor(1111111109 / 30)), '081804');
});

test('two-step sign-in: authenticator codes, recovery codes, reset links and admin turn-off', async () => {
  const a = await makeInstance();
  const pw = await P('asha@example.com', 'correct horse battery');
  const setup = await a.json('POST', '/api/setup', { vaultName: 'F', name: 'Asha', email: 'asha@example.com', password: pw });
  const adminCookie = a.getCookie();
  assert.equal((await a.json('GET', '/api/me/two-step')).enabled, false);

  // Turning it on needs the password and a working code for the new secret
  const secret = newTotpSecret();
  const step = totpStep();
  assert.equal((await a.call('POST', '/api/me/two-step', { secret, code: '000000', password: pw })).status, 400);
  assert.equal((await a.call('POST', '/api/me/two-step', { secret, code: await totpCode(secret, step), password: await P('asha@example.com', 'wrong password!!') })).status, 400);
  await a.json('POST', '/api/me/two-step', { secret, code: await totpCode(secret, step), password: pw });
  assert.equal((await a.json('GET', '/api/me/two-step')).enabled, true);
  // A session plus the password can't swap in another authenticator or mint recovery codes without a code
  const other = newTotpSecret();
  assert.equal((await a.call('POST', '/api/me/two-step', { secret: other, code: await totpCode(other, step), password: pw })).status, 409);
  assert.equal((await a.call('POST', '/api/me/recovery-codes', { password: pw })).status, 400);

  // Password alone no longer signs in
  a.setCookie('');
  assert.deepEqual(await a.json('POST', '/api/auth/login', { email: 'asha@example.com', password: pw }), { twoStep: true });
  assert.equal((await a.call('GET', '/api/people')).status, 401);
  assert.equal((await a.call('POST', '/api/auth/login', { email: 'asha@example.com', password: pw, code: '123456' })).status, 401);
  // The code used to turn it on can't be replayed; the next one works once
  assert.equal((await a.call('POST', '/api/auth/login', { email: 'asha@example.com', password: pw, code: await totpCode(secret, step) })).status, 401);
  const next = await totpCode(secret, step + 1);
  await a.json('POST', '/api/auth/login', { email: 'asha@example.com', password: pw, code: next });
  a.setCookie('');
  assert.equal((await a.call('POST', '/api/auth/login', { email: 'asha@example.com', password: pw, code: next })).status, 401);

  // A recovery code works instead of the phone, once
  const [rc1, rc2] = setup.recoveryCodes;
  assert.equal((await a.json('POST', '/api/auth/login', { email: 'asha@example.com', password: pw, code: rc1 })).codesLeft, 9);
  a.setCookie('');
  assert.equal((await a.call('POST', '/api/auth/login', { email: 'asha@example.com', password: pw, code: rc1 })).status, 401);

  // Forgot password: a recovery code alone isn't enough, the authenticator code is needed too
  const newPw = await P('asha@example.com', 'a brand new passphrase');
  assert.deepEqual(await a.json('POST', '/api/auth/recover', { email: 'asha@example.com', code: rc2, newPassword: newPw }), { twoStep: true });
  assert.equal((await a.call('POST', '/api/auth/login', { email: 'asha@example.com', password: newPw, code: rc2 })).status, 401); // password unchanged
  const fresh = (await a.json('POST', '/api/auth/login', { email: 'asha@example.com', password: pw, code: rc2 })).codesLeft;
  assert.equal(fresh, 8); // rc2 was not used up by the half-finished recovery
  a.setCookie(adminCookie);

  // An admin's reset link changes the password but doesn't sign in or hand out new recovery codes
  const { url } = await a.json('POST', '/api/invites', { role: 'admin' });
  a.setCookie('');
  const ravi = await a.json('POST', '/api/auth/accept-invite', { token: url.split('/invite/')[1], name: 'Ravi', email: 'ravi@example.com', password: await P('ravi@example.com', 'ravi long password') });
  const raviCookie = a.getCookie();
  const raviSecret = newTotpSecret();
  await a.json('POST', '/api/me/two-step', { secret: raviSecret, code: await totpCode(raviSecret, totpStep()), password: await P('ravi@example.com', 'ravi long password') });
  a.setCookie(adminCookie);
  const ra = (await a.json('GET', '/api/users')).find((u: any) => u.email === 'ravi@example.com');
  assert.equal(ra.two_step, 1);
  const reset = await a.json('POST', `/api/users/${ra.id}/reset-link`);
  a.setCookie('');
  const raviPw = await P('ravi@example.com', 'admin picked this one');
  assert.deepEqual(await a.json('POST', '/api/auth/reset', { token: reset.url.split('/reset/')[1], password: raviPw }), { recoveryCodes: null, twoStep: true });
  assert.equal(a.getCookie(), '');
  assert.deepEqual(await a.json('POST', '/api/auth/login', { email: 'ravi@example.com', password: raviPw }), { twoStep: true });
  assert.equal((await a.call('POST', '/api/auth/login', { email: 'ravi@example.com', password: raviPw, code: ravi.recoveryCodes[0] })).status, 200);
  void raviCookie;

  // Admin turn-off needs the admin's password, is logged, and can't be used on yourself
  a.setCookie(adminCookie);
  const me = (await a.json('GET', '/api/users')).find((u: any) => u.email === 'asha@example.com');
  assert.equal((await a.call('POST', `/api/users/${me.id}/two-step/off`, { password: pw })).status, 400);
  assert.equal((await a.call('POST', `/api/users/${ra.id}/two-step/off`, { password: raviPw })).status, 400);
  await a.json('POST', `/api/users/${ra.id}/two-step/off`, { password: pw });
  a.setCookie('');
  assert.deepEqual(await a.json('POST', '/api/auth/login', { email: 'ravi@example.com', password: raviPw }), { ok: true });
  a.setCookie(adminCookie);
  assert.ok((await a.json('GET', '/api/audit')).some((r: any) => r.action === 'two_step_reset_by_admin'));

  // Turning your own off needs the password and a code
  assert.equal((await a.call('POST', '/api/me/two-step/off', { password: pw, code: '111111' })).status, 400);
  await a.json('POST', '/api/me/two-step/off', { password: pw, code: setup.recoveryCodes[2] });
  assert.equal((await a.json('GET', '/api/me/two-step')).enabled, false);
});

test('backups leave out other members’ private 2FA codes unless the server allows them', async () => {
  for (const allow of [false, true]) {
    const a = await makeInstance(allow ? { BACKUP_PRIVATE_2FA: 'allow' } : {});
    const pw = await P('asha@example.com', 'correct horse battery');
    await a.json('POST', '/api/setup', { vaultName: 'F', name: 'Asha', email: 'asha@example.com', password: pw });
    const adminCookie = a.getCookie();
    assert.equal((await a.json('GET', '/api/status')).backupPrivateTwofa, allow);
    await a.json('POST', '/api/twofa', { service: 'Mine', codes: ['1111 2222'] });
    const { url } = await a.json('POST', '/api/invites', { role: 'editor' });
    a.setCookie('');
    await a.json('POST', '/api/auth/accept-invite', { token: url.split('/invite/')[1], name: 'Meera', email: 'meera@example.com', password: await P('meera@example.com', 'meera long password') });
    await a.json('POST', '/api/twofa', { service: 'Meera private', codes: ['3333 4444'] });
    await a.json('POST', '/api/twofa', { service: 'Meera shared', codes: ['5555 6666'], visibility: 'admins' });
    a.setCookie(adminCookie);

    const plain = await a.json('POST', '/api/backup/manifest', { password: pw });
    assert.deepEqual(plain.twofa.map((t: any) => t.service).sort(), ['Meera shared', 'Mine']);
    assert.equal(plain.twofaLeftOut, 1);
    const withPrivate = await a.call('POST', '/api/backup/manifest', { password: pw, includePrivateTwofa: true });
    if (!allow) assert.equal(withPrivate.status, 403);
    else assert.equal((await withPrivate.json()).twofa.length, 3);
    const log = (await a.json('GET', '/api/audit')).filter((r: any) => r.action === 'backup_export'); // newest first
    assert.match(log.at(-1).detail, /1 private entries of other members left out/);
    if (allow) assert.match(log[0].detail, /3 2FA entries \(1 private to other members\)/);
    else assert.equal(log.length, 1);
  }
});

test('MCP_ENABLED=false turns off AI-assistant access', async () => {
  const a = await makeInstance({ MCP_ENABLED: 'false' });
  await a.json('POST', '/api/setup', { vaultName: 'F', name: 'A', email: 'a@example.com', password: await P('a@example.com', 'long enough pw') });
  assert.equal((await a.json('GET', '/api/status')).mcpEnabled, false);
  assert.equal((await a.call('POST', '/api/me/api-keys', { name: 'Claude' })).status, 403);
  const res = await a.app.request('http://localhost/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 404);
});

test('second-factor guesses are limited per account, whatever the IP', async () => {
  const a = await makeInstance();
  const pw = await P('a@example.com', 'long enough pw');
  await a.json('POST', '/api/setup', { vaultName: 'F', name: 'A', email: 'a@example.com', password: pw });
  const secret = newTotpSecret();
  await a.json('POST', '/api/me/two-step', { secret, code: await totpCode(secret, totpStep()), password: pw });
  a.setCookie('');
  const login = (ip: string, code: string) =>
    a.app.request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-kagaz': '1', 'x-forwarded-for': ip },
      body: JSON.stringify({ email: 'a@example.com', password: pw, code }),
    });
  // Exactly 10 guesses get checked, even sent all at once (the limiter counts with one atomic upsert).
  const statuses = (await Promise.all(Array.from({ length: 20 }, (_, i) => login(`10.0.0.${i}`, '000000')))).map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 401).length, 10);
  assert.equal(statuses.filter((s) => s === 429).length, 10);
  assert.equal((await login('10.0.1.1', await totpCode(secret, totpStep() + 1))).status, 429);
});
