import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, ApiError } from '../api';
import { copyText, Empty, Field, Icon, Loading, Overlay, toast, useAction, useLoad } from '../components/ui';
import { useCatalog } from '../lib/catalog';
import { formatTime } from '../lib/format';
import { loginProof } from '../../../shared/passwords';
import { groupKey, normalizeSetupKey, parseBackupCodes, UNLOCK_MINUTES } from '../../../shared/twofa';

interface Entry {
  id: string;
  service: string;
  account: string | null;
  person_id: string | null;
  visibility: 'private' | 'admins';
  mine: boolean;
  owner_name: string;
  total: number;
  left: number;
  has_setup_key: boolean;
  updated_at: number;
  printed_at: number | null;
}
interface Code { code: string; used_at: number | null }
interface Full {
  id: string;
  service: string;
  account: string | null;
  person_id: string | null;
  visibility: 'private' | 'admins';
  codes: Code[];
  setup_key: string | null;
  notes: string | null;
  updated_at: number;
  printed_at: number | null;
}

const SERVICES = ['Google', 'Microsoft', 'Apple', 'Amazon', 'GitHub', 'Facebook', 'Instagram', 'WhatsApp', 'X (Twitter)', 'LinkedIn', 'Dropbox', 'Zoho', 'Cloudflare', 'Shopify', 'Razorpay', 'GoDaddy'];
const LOW = 3;

/** Opens the password prompt whenever the server says this session needs unlocking. */
function useUnlock(onUnlocked: (until: number) => void) {
  const [asking, setAsking] = useState<null | (() => void)>(null);
  const guard = async <T,>(fn: () => Promise<T>, retry: () => void): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        setAsking(() => retry);
        return undefined;
      }
      throw e;
    }
  };
  const sheet = asking ? (
    <UnlockSheet
      onClose={() => setAsking(null)}
      onUnlocked={(until) => {
        const then = asking;
        setAsking(null);
        onUnlocked(until);
        then();
      }}
    />
  ) : null;
  return { guard, sheet, ask: (then: () => void) => setAsking(() => then) };
}

export function TwoFactor() {
  const cat = useCatalog();
  const list = useLoad(() => api<{ entries: Entry[]; unlockedUntil: number | null }>('/twofa'));
  const [until, setUntil] = useState<number | null>(null);
  const [editing, setEditing] = useState<Partial<Full> | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [printing, setPrinting] = useState<Full[] | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (list.data) setUntil(list.data.unlockedUntil);
  }, [list.data]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  const unlocked = !!until && until > now;
  const unlock = useUnlock((u) => setUntil(u));

  const [lock] = useAction(async () => {
    await api('/twofa/lock', { method: 'POST' });
    setUntil(null);
  });
  const open = (id: string) => (unlocked ? setViewing(id) : unlock.ask(() => setViewing(id)));
  const [print, printBusy] = useAction(async (ids: string[]) => {
    const run = async () => {
      const rows = await unlock.guard(() => api<Full[]>('/twofa/print', { method: 'POST', body: { ids } }), () => print(ids));
      if (rows) setPrinting(rows);
    };
    await run();
  });

  const entries = list.data?.entries ?? [];
  const byPerson = useMemo(() => {
    const groups = new Map<string, Entry[]>();
    for (const e of entries) {
      const key = e.person_id ?? '';
      groups.set(key, [...(groups.get(key) ?? []), e]);
    }
    return [...groups.entries()].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : cat.personName(a).localeCompare(cat.personName(b))));
  }, [entries, cat]);

  if (!list.data) return <main className="main"><Loading /></main>;
  const toggle = (id: string) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  return (
    <main className="main">
      <div className="page-head">
        <div>
          <h1>2FA backup codes</h1>
          <p className="sub">The one-time codes that get you back into an account when your phone is lost. Codes you add stay private unless you share them with admins.</p>
        </div>
        <button className="btn primary" onClick={() => setEditing({ visibility: 'private' })}>
          <Icon name="plus" weight="bold" /> Add codes
        </button>
      </div>

      {entries.length === 0 ? (
        <Empty title="Keep your backup codes here, not in your inbox">
          <p>
            When you turn on two-step verification, services like Google, Microsoft and GitHub give you a set of one-time backup codes.
            Kagaz keeps them encrypted, apart from your password manager and cloud drive, and prints them on one sheet for your file.
          </p>
          <button className="btn primary" onClick={() => setEditing({ visibility: 'private' })}><Icon name="plus" weight="bold" /> Add codes</button>
        </Empty>
      ) : (
        <>
          <div className={`lockbar ${unlocked ? 'open' : ''}`}>
            <Icon name={unlocked ? 'unlock' : 'lock'} />
            <span>
              {unlocked
                ? `Codes are visible on this device until ${new Date(until!).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.`
                : 'Codes are hidden. You’ll be asked for your password to see or print them.'}
            </span>
            {unlocked ? (
              <button className="btn small" onClick={lock}>Hide now</button>
            ) : (
              <button className="btn small" onClick={() => unlock.ask(() => undefined)}>Show codes</button>
            )}
          </div>

          {selected.size > 0 && (
            <div className="selection-bar">
              <span>{selected.size} selected</span>
              <button className="btn ghost small" onClick={() => setSelected(new Set())}>Clear</button>
              <button className="btn primary small" disabled={printBusy} onClick={() => print([...selected])}><Icon name="print" /> Print sheet</button>
            </div>
          )}

          {byPerson.map(([personId, group]) => (
            <section className="group" key={personId || 'none'} aria-label={personId ? cat.personName(personId) : 'Not linked to a person'}>
              <div className="group-head">
                <h2>{personId ? cat.personName(personId) : byPerson.length > 1 ? 'Other accounts' : 'Accounts'}</h2>
                <span className="fine">{group.length}</span>
              </div>
              <div className="twofa-list">
                {group.map((e) => (
                  <div className="twofa-row" key={e.id}>
                    <label className="twofa-pick" aria-label={`Select ${e.service} for printing`}>
                      <input type="checkbox" checked={selected.has(e.id)} onChange={() => toggle(e.id)} />
                    </label>
                    <button className="twofa-main" onClick={() => open(e.id)}>
                      <span className="twofa-service">{e.service}</span>
                      <span className="fine">{[e.account, !e.mine && `added by ${e.owner_name}`].filter(Boolean).join(' · ') || ' '}</span>
                    </button>
                    <span className={`status ${e.left === 0 ? 'bad' : e.left <= LOW ? 'warn' : 'neutral'}`}>
                      {e.left === 0 ? 'No codes left' : `${e.left} of ${e.total} left`}
                    </span>
                    <span className="status neutral twofa-vis" title={e.visibility === 'admins' ? 'You and admins can see these' : 'Only the person who added these can see them'}>
                      <Icon name={e.visibility === 'admins' ? 'user' : 'lock'} size={13} /> {e.visibility === 'admins' ? 'Admins too' : 'Only you'}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
          <p className="fine twofa-foot">
            Print a sheet and keep it with your passport and other papers. A thief with your phone and your password manager still can’t use paper in a drawer.
          </p>
        </>
      )}

      {editing && (
        <EntryForm
          entry={editing}
          onClose={() => setEditing(null)}
          onSaved={() => (setEditing(null), list.reload())}
        />
      )}
      {viewing && (
        <EntryView
          id={viewing}
          guard={unlock.guard}
          onClose={() => (setViewing(null), list.reload())}
          onEdit={(full) => (setViewing(null), setEditing(full))}
          onPrint={(id) => print([id])}
        />
      )}
      {printing && <PrintSheet entries={printing} onDone={() => (setPrinting(null), setSelected(new Set()), list.reload())} />}
      {unlock.sheet}
    </main>
  );
}

function UnlockSheet({ onClose, onUnlocked }: { onClose: () => void; onUnlocked: (until: number) => void }) {
  const cat = useCatalog();
  const [password, setPassword] = useState('');
  const [submit, busy] = useAction(async () => {
    const r = await api<{ unlockedUntil: number }>('/twofa/unlock', { method: 'POST', body: { password: await loginProof(cat.user.email, password) } });
    onUnlocked(r.unlockedUntil);
  });
  return (
    <Overlay title="Enter your password" onClose={onClose}>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), submit())}>
        <p className="fine">Backup codes stay hidden until you confirm it’s you. They’ll be visible on this device for {UNLOCK_MINUTES} minutes.</p>
        <Field label="Password">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required autoFocus />
        </Field>
        <div className="row end">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Checking…' : 'Show codes'}</button>
        </div>
      </form>
    </Overlay>
  );
}

function EntryView({
  id,
  guard,
  onClose,
  onEdit,
  onPrint,
}: {
  id: string;
  guard: <T>(fn: () => Promise<T>, retry: () => void) => Promise<T | undefined>;
  onClose: () => void;
  onEdit: (full: Full) => void;
  onPrint: (id: string) => void;
}) {
  const cat = useCatalog();
  const [full, setFull] = useState<Full | null>(null);
  const load = () => {
    guard(() => api<Full>(`/twofa/${id}`), load).then((f) => (f ? setFull(f) : onClose()), (e) => (toast((e as Error).message, 'bad'), onClose()));
  };
  useEffect(load, [id]);
  const [mark] = useAction(async (i: number) => {
    const used = !full!.codes[i].used_at;
    await api(`/twofa/${id}/codes/${i}`, { method: 'POST', body: { used } });
    setFull({ ...full!, codes: full!.codes.map((c, j) => (j === i ? { ...c, used_at: used ? Date.now() : null } : c)) });
  });
  const [remove] = useAction(async () => {
    if (!confirm(`Delete the ${full!.service} backup codes from Kagaz? Make sure you have another copy first.`)) return;
    await api(`/twofa/${id}`, { method: 'DELETE' });
    toast('Deleted');
    onClose();
  });

  if (!full) return null;
  const left = full.codes.filter((c) => !c.used_at).length;
  return (
    <Overlay title={full.service} onClose={onClose} wide>
      <div className="stack">
        <p className="fine">
          {[full.account, full.person_id && cat.personName(full.person_id), full.visibility === 'admins' ? 'Visible to you and admins' : 'Only you can see these'].filter(Boolean).join(' · ')}
        </p>
        {left <= LOW && (
          <div className="callout warn">
            <Icon name="alert" size={20} />
            <div><strong>{left === 0 ? 'All codes are used' : `Only ${left} code${left === 1 ? '' : 's'} left`}</strong><p>Make a new set in your {full.service} security settings, then press Edit and paste them here.</p></div>
          </div>
        )}
        <ol className="codes twofa-codes">
          {full.codes.map((c, i) => (
            <li key={i}>
              <button className={`code-btn ${c.used_at ? 'used' : ''}`} onClick={() => mark(i)} title={c.used_at ? `Used ${formatTime(c.used_at)}. Tap to undo.` : 'Tap once you’ve used this code'}>
                <code>{c.code}</code>
              </button>
            </li>
          ))}
        </ol>
        <p className="fine">Tap a code after you use it to cross it off. Each code works once.</p>
        {full.setup_key && (
          <Field label="Authenticator setup key">
            <div className="linkbox"><span>{groupKey(full.setup_key)}</span><button className="icon-btn" onClick={() => copyText(full.setup_key!)} aria-label="Copy setup key"><Icon name="copy" /></button></div>
          </Field>
        )}
        {full.notes && <Field label="Notes"><p className="pre">{full.notes}</p></Field>}
        <div className="row between">
          <button className="btn ghost danger" onClick={remove}><Icon name="trash" /> Delete</button>
          <div className="row">
            <button className="btn" onClick={() => copyText(full.codes.filter((c) => !c.used_at).map((c) => c.code).join('\n'))}><Icon name="copy" /> Copy unused</button>
            <button className="btn" onClick={() => onEdit(full)}><Icon name="edit" /> Edit</button>
            <button className="btn primary" onClick={() => onPrint(full.id)}><Icon name="print" /> Print</button>
          </div>
        </div>
      </div>
    </Overlay>
  );
}

function EntryForm({ entry, onClose, onSaved }: { entry: Partial<Full>; onClose: () => void; onSaved: () => void }) {
  const cat = useCatalog();
  const editing = !!entry.id;
  const [form, setForm] = useState({
    service: entry.service ?? '',
    account: entry.account ?? '',
    person_id: entry.person_id ?? (editing ? '' : (cat.people[0]?.id ?? '')),
    visibility: entry.visibility ?? 'private',
    setup_key: entry.setup_key ?? '',
    notes: entry.notes ?? '',
  });
  const [codesText, setCodesText] = useState('');
  const [showKey, setShowKey] = useState(!!entry.setup_key);
  const parsed = useMemo(() => parseBackupCodes(codesText), [codesText]);
  const set = (k: keyof typeof form) => (v: string) => setForm({ ...form, [k]: v });

  const [save, busy] = useAction(async () => {
    if (!editing && parsed.length === 0) throw new Error('Paste your backup codes first');
    const body: Record<string, unknown> = { ...form, setup_key: showKey ? form.setup_key : '' };
    if (parsed.length) body.codes = parsed;
    await api(editing ? `/twofa/${entry.id}` : '/twofa', { method: editing ? 'PATCH' : 'POST', body });
    toast(editing ? 'Saved' : `Saved ${parsed.length} codes for ${form.service}`);
    onSaved();
  });
  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 100_000) return toast('That file is too large for a list of codes', 'bad');
    setCodesText(await file.text());
  };

  return (
    <Overlay title={editing ? `Edit ${entry.service}` : 'Add backup codes'} onClose={onClose} wide>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), save())}>
        <div className="grid-2">
          <Field label="Service">
            <input type="text" list="twofa-services" value={form.service} onChange={(e) => set('service')(e.target.value)} placeholder="Google" required maxLength={80} autoFocus={!editing} />
            <datalist id="twofa-services">{SERVICES.map((s) => <option key={s} value={s} />)}</datalist>
          </Field>
          <Field label="Account (optional)">
            <input type="text" value={form.account} onChange={(e) => set('account')(e.target.value)} placeholder="name@gmail.com" maxLength={120} autoComplete="off" />
          </Field>
        </div>
        <Field label="Whose account">
          <select value={form.person_id} onChange={(e) => set('person_id')(e.target.value)}>
            {cat.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value="">Not linked to a person</option>
          </select>
        </Field>
        <Field
          label={editing ? 'Replace codes (optional)' : 'Backup codes'}
          hint={
            parsed.length
              ? `${parsed.length} code${parsed.length === 1 ? '' : 's'} found.${editing ? ' They will replace the current set.' : ''}`
              : 'Paste them as they are, numbered or not, several per line or one per line. Or load the .txt file the service gave you.'
          }
        >
          <textarea rows={5} className="mono" value={codesText} onChange={(e) => setCodesText(e.target.value)} placeholder={'1234 5678\n2345 6789\n…'} spellCheck={false} autoCapitalize="none" />
        </Field>
        <div className="row">
          <label className="btn small">
            <Icon name="upload" /> Load .txt file
            <input type="file" accept=".txt,text/plain" hidden onChange={(e) => readFile(e.target.files?.[0])} />
          </label>
        </div>
        {parsed.length > 0 && (
          <ol className="codes twofa-codes preview">
            {parsed.map((c) => <li key={c}><code>{c}</code></li>)}
          </ol>
        )}

        {showKey ? (
          <Field label="Authenticator setup key (optional)" hint="The text version of the QR code you scan when adding an authenticator app. With it you can set up a new phone without the service. Keeping it here means this sheet alone can sign in once someone has your password, so only add it if you want that.">
            <input type="text" className="mono" value={form.setup_key} onChange={(e) => set('setup_key')(e.target.value)} onBlur={() => set('setup_key')(normalizeSetupKey(form.setup_key))} placeholder="JBSW Y3DP EHPK 3PXP" autoComplete="off" spellCheck={false} />
          </Field>
        ) : (
          <button type="button" className="linklike left" onClick={() => setShowKey(true)}>Also keep the authenticator setup key</button>
        )}

        <Field label="Notes (optional)">
          <textarea rows={2} value={form.notes} onChange={(e) => set('notes')(e.target.value)} placeholder="Recovery phone, where the printed copy is kept…" maxLength={1000} />
        </Field>

        {(
          <div className="choice" role="radiogroup" aria-label="Who can see these codes">
            <label className={`choice-item ${form.visibility === 'private' ? 'on' : ''}`}>
              <input type="radio" name="vis" checked={form.visibility === 'private'} onChange={() => set('visibility')('private')} />
              <span><strong>Only me</strong><span className="fine">Nobody else in Kagaz can see them, admins included.</span></span>
            </label>
            <label className={`choice-item ${form.visibility === 'admins' ? 'on' : ''}`}>
              <input type="radio" name="vis" checked={form.visibility === 'admins'} onChange={() => set('visibility')('admins')} />
              <span><strong>Me and admins</strong><span className="fine">So {cat.vaultKind === 'business' ? 'the business' : 'someone you trust'} can still get in if you can’t. Good for shared accounts.</span></span>
            </label>
          </div>
        )}

        <div className="row end">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Overlay>
  );
}

/** A plain sheet for the paper file: one block per account, a box to tick for each code. Printed with the browser's dialog. */
function PrintSheet({ entries, onDone }: { entries: Full[]; onDone: () => void }) {
  const cat = useCatalog();
  useEffect(() => {
    document.body.classList.add('printing-sheet');
    const done = () => onDone();
    window.addEventListener('afterprint', done);
    const t = setTimeout(() => window.print(), 50);
    return () => {
      clearTimeout(t);
      window.removeEventListener('afterprint', done);
      document.body.classList.remove('printing-sheet');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const date = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  return createPortal(
    <div className="print-sheet-2fa">
      <header>
        <h1>2FA backup codes</h1>
        <p>{cat.vaultName} · printed {date} by {cat.user.name}</p>
      </header>
      {entries.map((e) => (
        <section key={e.id}>
          <h2>{e.service}</h2>
          <p className="meta">{[e.account, e.person_id && cat.personName(e.person_id)].filter(Boolean).join(' · ')}</p>
          <ol>
            {e.codes.map((c, i) => (
              <li key={i} className={c.used_at ? 'used' : ''}><span className="box" aria-hidden="true" />{c.code}</li>
            ))}
          </ol>
          {e.setup_key && <p className="key">Authenticator setup key: <strong>{groupKey(e.setup_key)}</strong></p>}
          {e.notes && <p className="meta">{e.notes}</p>}
        </section>
      ))}
      <footer>
        Each code works once. Tick it when you use it, and print a new sheet when you make new codes.
        Keep this page with your important papers, not with your phone.
      </footer>
    </div>,
    document.body,
  );
}
