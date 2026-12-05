/**
 * MCP (Model Context Protocol) server, so AI assistants such as Claude can find documents,
 * check what is expiring, read a file, and (with a write key) file new documents.
 *
 * Transport: Streamable HTTP in its stateless form. Every JSON-RPC message arrives as a POST
 * and gets a single JSON response; no sessions and no SSE streams, which keeps each request
 * cheap enough for the Cloudflare Workers free plan.
 *
 * Auth: personal API keys (Settings > Account > AI assistants), sent as `Authorization: Bearer`,
 * or embedded in the URL (/api/mcp/k/<key>) for apps that only accept a URL. A key acts as its
 * owner with their current role, and every tool call is written to the activity log.
 */
import { Hono, type Context } from 'hono';
import { fromBase64, toBase64 } from '../shared/encoding.js';
import { audit, baseUrl, clientIp, rateLimit, requireUser, ROLE_RANK, str } from './auth.js';
import { randomToken, sha256 } from './crypto.js';
import { HttpError, newId, now, type AppEnv, type Services, type User } from './context.js';
import { vaultSettings, type Row } from './db.js';
import { compareVersionsDesc, readFileBytes, type FileRow } from './files.js';
import { group, insertVersion } from './routes/library.js';

export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_VERSION = '0.3.0';
const KEY_PREFIX = 'kgz_';
const MAX_KEYS_PER_USER = 10;
const MAX_FILE_BYTES = 8 * 1024 * 1024;

export type Access = 'read' | 'write';
type Caller = { user: User; access: Access; keyName: string };
type Ctx = { c: Context<AppEnv>; svc: Services; caller: Caller; base: string };

// ---- Managing keys (cookie session, from the Settings page) -----------------------------------

export const apiKeyRoutes = new Hono<AppEnv>();

apiKeyRoutes.get('/me/api-keys', async (c) => {
  const user = requireUser(c);
  return c.json(
    await c.get('svc').db.all('SELECT id, name, access, created_at, last_used_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC', [user.id]),
  );
});

apiKeyRoutes.post('/me/api-keys', async (c) => {
  const user = requireUser(c);
  const svc = c.get('svc');
  if (!svc.settings.mcpEnabled) throw new HttpError(403, 'AI assistant access is turned off on this server');
  const body = await c.req.json();
  const name = str(body.name, 'Name', { required: true, max: 60 })!;
  const access: Access = body.access === 'write' ? 'write' : 'read';
  if (access === 'write' && ROLE_RANK[user.role] < ROLE_RANK.editor) throw new HttpError(403, 'Viewers can only create read-only keys');
  const count = await svc.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ?', [user.id]);
  if (Number(count!.n) >= MAX_KEYS_PER_USER) throw new HttpError(409, `You can have at most ${MAX_KEYS_PER_USER} keys. Revoke one you no longer use.`);
  const key = KEY_PREFIX + randomToken(32);
  const id = newId();
  await svc.db.run('INSERT INTO api_keys (id, user_id, name, key_hash, access, created_at) VALUES (?, ?, ?, ?, ?, ?)', [id, user.id, name, await sha256(key), access, now()]);
  await audit(c, 'api_key_created', id, `${name} (${access})`);
  const endpoint = `${baseUrl(c)}/api/mcp`;
  return c.json({ id, key, endpoint, connectorUrl: `${endpoint}/k/${key}` });
});

apiKeyRoutes.delete('/me/api-keys/:id', async (c) => {
  const user = requireUser(c);
  await c.get('svc').db.run('DELETE FROM api_keys WHERE id = ? AND user_id = ?', [c.req.param('id'), user.id]);
  await audit(c, 'api_key_revoked', c.req.param('id'));
  return c.json({ ok: true });
});

// ---- The MCP endpoint -------------------------------------------------------------------------

export const mcpRoutes = new Hono<AppEnv>();

/** MCP_ENABLED=false: the endpoint doesn't exist and no keys can be made. Existing keys stay stored but do nothing. */
mcpRoutes.use('*', async (c, next) => {
  if (!c.get('svc').settings.mcpEnabled) return c.json({ error: 'AI assistant access is turned off on this server' }, 404);
  await next();
});

const notStreaming = (c: Context<AppEnv>) =>
  c.json({ error: 'This MCP server is stateless: send JSON-RPC messages with POST.' }, 405, { allow: 'POST' });

mcpRoutes.post('/', (c) => handle(c));
mcpRoutes.post('/k/:key', (c) => handle(c, c.req.param('key')));
mcpRoutes.get('/', notStreaming);
mcpRoutes.get('/k/:key', notStreaming);
mcpRoutes.delete('/', notStreaming);
mcpRoutes.delete('/k/:key', notStreaming);

async function handle(c: Context<AppEnv>, pathKey?: string) {
  // DNS-rebinding guard from the MCP spec: browsers always send Origin, server-side clients don't.
  const origin = c.req.header('origin');
  if (origin && origin !== new URL(baseUrl(c)).origin) return c.json({ error: 'Origin not allowed' }, 403);

  const caller = await authenticate(c, pathKey);
  if (!caller) {
    return c.json({ error: 'Missing or invalid API key. Create one in Kagaz under Settings › Account › AI assistants.' }, 401, {
      'www-authenticate': 'Bearer realm="kagaz"',
    });
  }
  c.set('user', caller.user);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(rpcError(null, -32700, 'Parse error'), 400);
  }
  const ctx: Ctx = { c, svc: c.get('svc'), caller, base: baseUrl(c) };
  const messages = Array.isArray(body) ? body : [body];
  const replies: object[] = [];
  for (const m of messages) {
    const reply = await dispatch(ctx, m);
    if (reply) replies.push(reply);
  }
  if (replies.length === 0) return c.body(null, 202);
  return c.json(Array.isArray(body) ? replies : replies[0]);
}

async function authenticate(c: Context<AppEnv>, pathKey?: string): Promise<Caller | null> {
  const header = c.req.header('authorization');
  const key = header?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? pathKey;
  if (key?.startsWith(KEY_PREFIX)) {
    const db = c.get('svc').db;
    const row = await db.get(
      `SELECT k.id AS key_id, k.name AS key_name, k.access, k.last_used_at, u.id, u.email, u.name, u.role
         FROM api_keys k JOIN users u ON u.id = k.user_id
        WHERE k.key_hash = ? AND u.disabled = 0`,
      [await sha256(key)],
    );
    if (row) {
      if (!row.last_used_at || now() - row.last_used_at > 60_000) await db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', [now(), row.key_id]);
      return { user: { id: row.id, email: row.email, name: row.name, role: row.role }, access: row.access, keyName: row.key_name };
    }
  }
  await rateLimit(c, `mcp:${clientIp(c)}`, 30);
  return null;
}

const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function dispatch(ctx: Ctx, m: any): Promise<object | null> {
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return rpcError(m?.id ?? null, -32600, 'Invalid request');
  if (typeof m.method !== 'string') return null; // a response from the client: nothing to do
  if (!('id' in m)) return null; // notification (e.g. notifications/initialized)
  const { id, method, params } = m;
  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      return rpcResult(id, {
        protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'kagaz', title: 'Kagaz documents', version: SERVER_VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: visibleTools(ctx.caller).map(({ run, write, ...def }) => def) });
    case 'tools/call': {
      const tool = visibleTools(ctx.caller).find((t) => t.name === params?.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        const result = await tool.run(ctx, params?.arguments ?? {});
        // Write tools log their own document actions; reads are logged here, with what was read.
        if (!tool.write) await audit(ctx.c, `mcp_${tool.name}`, params?.arguments?.document_id ?? params?.arguments?.file_id ?? null, `key: ${ctx.caller.keyName}`);
        return rpcResult(id, result);
      } catch (e) {
        if (e instanceof HttpError) return rpcResult(id, { content: [{ type: 'text', text: e.message }], isError: true });
        console.error('[kagaz] mcp', e);
        return rpcError(id, -32603, 'Internal error');
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

const INSTRUCTIONS = `Kagaz is a document vault for a household, a small business or one person: ID cards (Aadhaar, PAN, passport, voter ID, driving licence), licences and registrations, bills and other papers, organised by person and category, with older versions kept. Documents not tied to a person are shared (list_people shows what this vault calls them).
- 2FA backup codes are kept in Kagaz too, but they are never available over MCP. If asked for them, tell the user to open Kagaz.
- Use search_documents to find documents (by words in the title, the person's name or the category). Use expiring_documents for renewals.
- Document numbers are masked unless you pass include_number to get_document; only ask for the full number when the user needs it.
- get_file returns the scan or PDF of the current copy. Password-protected PDFs are returned as they are; their passwords are never shared over MCP.
- Printing happens in the Kagaz web app: give the user the document's url and tell them to press Print there (ID cards print at real size).`;

// ---- Tools ------------------------------------------------------------------------------------

type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  annotations: object;
  write?: boolean;
  run: (ctx: Ctx, args: any) => Promise<object>;
};

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const writeHints = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

function visibleTools(caller: Caller) {
  const canWrite = caller.access === 'write' && ROLE_RANK[caller.user.role] >= ROLE_RANK.editor;
  return TOOLS.filter((t) => !t.write || canWrite);
}

/** JSON for the model, plus structuredContent for clients that use it. */
const ok = (data: Record<string, unknown>) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data });

const TOOLS: Tool[] = [
  {
    name: 'search_documents',
    title: 'Search documents',
    description:
      'Find documents. Every word in `query` must match the title, the person or the category (e.g. "dad aadhaar", "electricity", "passport"). Returns each match with its current copy, expiry status and a link to open or print it in Kagaz.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to match. Leave empty to list everything.' },
        person: { type: 'string', description: 'Only documents of this person (name or id). Use "shared" for documents not tied to a person.' },
        category: { type: 'string', description: 'Only this category (name or id), e.g. "Aadhaar" or "Electricity bill".' },
        include_archived: { type: 'boolean', default: false },
      },
    },
    annotations: { title: 'Search documents', ...read },
    run: async (ctx, args) => {
      const lib = await loadLibrary(ctx.svc);
      const words = String(args.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const person = args.person ? String(args.person).toLowerCase() : null;
      const category = args.category ? String(args.category).toLowerCase() : null;
      const matches = lib.docs.filter((d) => {
        if (d.archived && !args.include_archived) return false;
        const p = d.person_id ? lib.people.get(d.person_id) : null;
        const t = lib.types.get(d.type_id);
        if (person && !(lib.isShared(person) ? !p : p && (p.id === person || p.name.toLowerCase() === person))) return false;
        if (category && !(t && (t.id === category || t.name.toLowerCase() === category))) return false;
        const hay = [d.title, p?.name, p?.relation, t?.name, p ? '' : `shared ${lib.sharedLabel}`].join(' ').toLowerCase();
        return words.every((w) => hay.includes(w));
      });
      return ok({ count: matches.length, documents: matches.slice(0, 50).map((d) => summarize(ctx, lib, d)) });
    },
  },
  {
    name: 'get_document',
    title: 'Get document details',
    description: 'Full details of one document: every version (newest first) with dates and files. The document number is masked unless include_number is true.',
    inputSchema: {
      type: 'object',
      properties: {
        document_id: { type: 'string' },
        include_number: { type: 'boolean', default: false, description: 'Return the full document number (logged in the activity log).' },
      },
      required: ['document_id'],
    },
    annotations: { title: 'Get document details', ...read },
    run: async (ctx, args) => {
      const lib = await loadLibrary(ctx.svc);
      const d = lib.docs.find((x) => x.id === args.document_id);
      if (!d) throw new HttpError(404, 'Document not found. Use search_documents to find its id.');
      const row = await ctx.svc.db.get('SELECT number_enc, notes_enc FROM documents WHERE id = ?', [d.id]);
      const number = await ctx.svc.vault.decryptField(row!.number_enc);
      if (number && args.include_number) await audit(ctx.c, 'mcp_number_viewed', d.id);
      const versions = await Promise.all(
        (lib.versionsByDoc.get(d.id) ?? []).map(async (v) => ({
          id: v.id,
          issued_on: v.issued_on,
          expires_on: v.expires_on,
          period: v.period,
          added: new Date(v.created_at).toISOString().slice(0, 10),
          notes: await ctx.svc.vault.decryptField(v.notes_enc),
          has_saved_pdf_password: !!v.pdf_password_enc,
          files: (lib.filesByVersion.get(v.id) ?? []).map(fileInfo),
        })),
      );
      return ok({
        ...summarize(ctx, lib, d),
        number: number ? (args.include_number ? number : mask(number)) : null,
        notes: await ctx.svc.vault.decryptField(row!.notes_enc),
        versions,
      });
    },
  },
  {
    name: 'expiring_documents',
    title: 'Expiring documents',
    description: 'Documents whose current copy has expired or expires within the given number of days (default 90), soonest first.',
    inputSchema: { type: 'object', properties: { within_days: { type: 'integer', minimum: 0, maximum: 3650, default: 90 } } },
    annotations: { title: 'Expiring documents', ...read },
    run: async (ctx, args) => {
      const lib = await loadLibrary(ctx.svc);
      const days = Math.min(3650, Math.max(0, Number(args.within_days ?? 90) || 0));
      const limit = new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
      const list = lib.docs
        .filter((d) => !d.archived)
        .map((d) => ({ d, exp: lib.current(d.id)?.expires_on as string | null }))
        .filter((x) => x.exp && x.exp <= limit)
        .sort((a, b) => (a.exp! < b.exp! ? -1 : 1));
      return ok({ within_days: days, count: list.length, documents: list.map((x) => summarize(ctx, lib, x.d)) });
    },
  },
  {
    name: 'list_people',
    title: 'List people and categories',
    description: 'The people and document categories in this vault, with how many documents each has, and the name used for shared documents.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { title: 'List people and categories', ...read },
    run: async (ctx) => {
      const lib = await loadLibrary(ctx.svc);
      const count = (pred: (d: Row) => boolean) => lib.docs.filter((d) => !d.archived && pred(d)).length;
      return ok({
        people: [...lib.people.values()].map((p) => ({ id: p.id, name: p.name, relation: p.relation, documents: count((d) => d.person_id === p.id) })),
        shared: { label: lib.sharedLabel, documents: count((d) => !d.person_id) },
        categories: [...lib.types.values()].map((t) => ({ id: t.id, name: t.name, kind: t.kind, print_layout: t.print_layout, documents: count((d) => d.type_id === t.id) })),
      });
    },
  },
  {
    name: 'get_file',
    title: 'Get a file',
    description: 'The contents of one file (a scan as an image, or a PDF). Use the file ids from search_documents or get_document.',
    inputSchema: { type: 'object', properties: { file_id: { type: 'string' } }, required: ['file_id'] },
    annotations: { title: 'Get a file', ...read },
    run: async (ctx, args) => {
      const f = await ctx.svc.db.get<FileRow & { title: string }>(
        'SELECT f.*, d.title FROM files f JOIN versions v ON v.id = f.version_id JOIN documents d ON d.id = v.document_id WHERE f.id = ?',
        [String(args.file_id ?? '')],
      );
      if (!f) throw new HttpError(404, 'File not found');
      if (f.size > MAX_FILE_BYTES) throw new HttpError(413, 'This file is too large to send to an assistant. Open it in Kagaz instead.');
      const bytes = await readFileBytes(ctx.svc, f);
      const label = `${f.title}${f.label ? `, ${f.label}` : ''}`;
      if (f.mime.startsWith('image/')) return { content: [{ type: 'text', text: label }, { type: 'image', data: toBase64(bytes), mimeType: f.mime }] };
      return {
        content: [
          { type: 'text', text: f.locked ? `${label}. This PDF is password protected; its password is not shared over MCP.` : label },
          { type: 'resource', resource: { uri: `kagaz://files/${f.id}`, mimeType: f.mime, blob: toBase64(bytes) } },
        ],
      };
    },
  },
  {
    name: 'create_document',
    title: 'Create a document',
    description:
      'Create a new document entry (without files). Then call add_version with the scan or PDF. Look up categories and people with list_people first; omit person for shared documents such as utility bills or business registrations.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'e.g. "Ramesh’s PAN card" or "Electricity, MG Road home"' },
        category: { type: 'string', description: 'Category name or id, e.g. "PAN card"' },
        person: { type: 'string', description: 'Person name or id. Omit for shared documents.' },
        number: { type: 'string', description: 'Document number (stored encrypted)' },
        notes: { type: 'string' },
      },
      required: ['title', 'category'],
    },
    annotations: { title: 'Create a document', ...writeHints },
    write: true,
    run: async (ctx, args) => {
      const lib = await loadLibrary(ctx.svc);
      const type = findByNameOrId(lib.types, args.category, 'category');
      const person = args.person ? findByNameOrId(lib.people, args.person, 'person') : null;
      const id = newId();
      await ctx.svc.db.run(
        `INSERT INTO documents (id, person_id, type_id, title, number_enc, notes_enc, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          person?.id ?? null,
          type.id,
          str(args.title, 'Title', { required: true, max: 120 }),
          await ctx.svc.vault.encryptField(str(args.number, 'Number', { max: 60 })),
          await ctx.svc.vault.encryptField(str(args.notes, 'Notes', { max: 2000 })),
          ctx.caller.user.id,
          now(),
          now(),
        ],
      );
      await audit(ctx.c, 'document_created', id, 'via MCP');
      return ok({ id, url: `${ctx.base}/#/doc/${id}`, next: 'Call add_version with the files for this document.' });
    },
  },
  {
    name: 'add_version',
    title: 'Add a new copy',
    description:
      'Upload a new copy of a document: a renewed passport, this month’s bill, or the first scan of a new document. It becomes the current copy (bills: the newest period wins) and older copies stay in history. Files are base64 JPEG, PNG or PDF.',
    inputSchema: {
      type: 'object',
      properties: {
        document_id: { type: 'string' },
        files: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              data: { type: 'string', description: 'Base64 file contents (a data: URL also works)' },
              name: { type: 'string', description: 'File name, e.g. "aadhaar-front.jpg"' },
              label: { type: 'string', description: 'e.g. "Front", "Back", "Page 1"' },
            },
            required: ['data'],
          },
        },
        issued_on: { type: 'string', description: 'YYYY-MM-DD' },
        expires_on: { type: 'string', description: 'YYYY-MM-DD' },
        period: { type: 'string', description: 'For bills and statements: YYYY-MM' },
        notes: { type: 'string' },
        pdf_password: { type: 'string', description: 'If a PDF is password protected and the user gave you the password, it is saved (encrypted) so the file prints without asking.' },
      },
      required: ['document_id', 'files'],
    },
    annotations: { title: 'Add a new copy', ...writeHints },
    write: true,
    run: async (ctx, args) => {
      if (!Array.isArray(args.files) || args.files.length === 0) throw new HttpError(400, 'Add at least one file');
      if (args.files.length > 10) throw new HttpError(400, 'At most 10 files at a time');
      const files = args.files.map((f: any, i: number) => {
        if (typeof f?.data !== 'string') throw new HttpError(400, `File ${i + 1} has no data`);
        let bytes: Uint8Array;
        try {
          bytes = decodeBase64(f.data);
        } catch {
          throw new HttpError(400, `File ${i + 1} is not valid base64`);
        }
        return { bytes, name: typeof f.name === 'string' ? f.name : null, label: typeof f.label === 'string' ? f.label.slice(0, 40) : null };
      });
      const versionId = await insertVersion(ctx.svc, ctx.caller.user.id, String(args.document_id ?? ''), args, files);
      await audit(ctx.c, 'version_uploaded', String(args.document_id), `${files.length} file(s) via MCP`);
      const locked = await ctx.svc.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM files WHERE version_id = ? AND locked = 1', [versionId]);
      return ok({
        version_id: versionId,
        url: `${ctx.base}/#/doc/${args.document_id}`,
        ...(Number(locked!.n) > 0 && !args.pdf_password
          ? { note: 'A PDF is password protected. Ask the user to open the document in Kagaz and press Unlock to print, or call again with pdf_password.' }
          : {}),
      });
    },
  },
];

// ---- helpers ----------------------------------------------------------------------------------

async function loadLibrary(svc: Services) {
  const [settings, people, types, docs, versions, files] = await Promise.all([
    vaultSettings(svc.db),
    svc.db.all('SELECT id, name, relation FROM people ORDER BY sort, created_at'),
    svc.db.all('SELECT id, name, kind, print_layout FROM doc_types ORDER BY sort, name'),
    svc.db.all('SELECT id, person_id, type_id, title, archived, updated_at FROM documents ORDER BY title'),
    svc.db.all('SELECT id, document_id, issued_on, expires_on, period, notes_enc, pdf_password_enc, created_at FROM versions'),
    svc.db.all('SELECT id, version_id, position, label, name, mime, size, locked FROM files ORDER BY position'),
  ]);
  const versionsByDoc = group(versions, 'document_id');
  for (const list of versionsByDoc.values()) list.sort(compareVersionsDesc);
  const sharedLabel = settings.sharedLabel;
  return {
    sharedLabel,
    isShared: (v: string) => ['shared', 'household', sharedLabel.toLowerCase()].includes(v.toLowerCase()),
    people: new Map(people.map((p) => [p.id, p])),
    types: new Map(types.map((t) => [t.id, t])),
    docs,
    versionsByDoc,
    filesByVersion: group(files, 'version_id'),
    current: (docId: string) => versionsByDoc.get(docId)?.[0],
  };
}
type Library = Awaited<ReturnType<typeof loadLibrary>>;

function summarize(ctx: Ctx, lib: Library, d: Row) {
  const cur = lib.current(d.id);
  return {
    id: d.id,
    title: d.title,
    person: d.person_id ? (lib.people.get(d.person_id)?.name ?? null) : lib.sharedLabel,
    category: lib.types.get(d.type_id)?.name ?? null,
    print_layout: lib.types.get(d.type_id)?.print_layout ?? 'page',
    archived: !!d.archived,
    versions: lib.versionsByDoc.get(d.id)?.length ?? 0,
    status: expiryStatus(cur?.expires_on),
    current: cur
      ? { version_id: cur.id, issued_on: cur.issued_on, expires_on: cur.expires_on, period: cur.period, files: (lib.filesByVersion.get(cur.id) ?? []).map(fileInfo) }
      : null,
    url: `${ctx.base}/#/doc/${d.id}`,
  };
}

const fileInfo = (f: Row) => ({ id: f.id, label: f.label, name: f.name, mime: f.mime, size: f.size, password_protected: !!f.locked });

function expiryStatus(expires?: string | null) {
  if (!expires) return null;
  const days = Math.ceil((Date.parse(expires.length === 7 ? `${expires}-28` : expires) - Date.now()) / 86400_000);
  return days < 0 ? `expired ${expires}` : days <= 90 ? `expires in ${days} days` : `valid until ${expires}`;
}

const mask = (n: string) => (n.length <= 4 ? '••••' : `${'•'.repeat(Math.min(8, n.length - 4))}${n.slice(-4)}`);

function findByNameOrId(map: Map<string, Row>, value: unknown, what: string): Row {
  const v = String(value ?? '').trim().toLowerCase();
  for (const row of map.values()) if (row.id === v || row.name.toLowerCase() === v) return row;
  throw new HttpError(400, `Unknown ${what} "${value}". Known: ${[...map.values()].map((r) => r.name).join(', ')}`);
}

function decodeBase64(data: string): Uint8Array {
  const b64 = data.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  return native ? native(b64.replace(/-/g, '+').replace(/_/g, '/')) : fromBase64(b64);
}
