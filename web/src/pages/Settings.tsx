import { useState } from 'react';
import { api } from '../api';
import { RecoveryCodes } from '../components/RecoveryCodes';
import { copyText, Field, Icon, Loading, Overlay, toast, useAction, useLoad } from '../components/ui';
import { useCatalog } from '../lib/catalog';
import { formatTime } from '../lib/format';
import type { DocType, Person, Role } from '../types';
import { downloadBackup } from '../lib/backup';
import { loginProof, passwordProblem } from '../../../shared/passwords';
import { newTotpSecret, totpUri } from '../../../shared/totp';
import { QrCode } from '../components/QrCode';

export function Settings({ tab }: { tab: string }) {
  const cat = useCatalog();
  const tabs = [
    { id: 'account', label: 'Account' },
    { id: 'library', label: 'People & categories' },
    ...(cat.isAdmin
      ? [
          { id: 'members', label: 'Members' },
          { id: 'backup', label: 'Backup' },
          { id: 'activity', label: 'Activity' },
        ]
      : []),
  ];
  const active = tabs.find((t) => t.id === tab)?.id ?? 'account';
  return (
    <main className="main narrow">
      <div className="page-head"><h1>Settings</h1></div>
      <nav className="tabs" aria-label="Settings sections">
        {tabs.map((t) => (
          <a key={t.id} href={`#/settings/${t.id}`} aria-current={t.id === active ? 'page' : undefined}>{t.label}</a>
        ))}
      </nav>
      {active === 'account' && <Account />}
      {active === 'library' && <LibrarySettings />}
      {active === 'members' && <Members />}
      {active === 'backup' && <Backup />}
      {active === 'activity' && <Activity />}
    </main>
  );
}

// ---- Account --------------------------------------------------------------------------

function Account() {
  const cat = useCatalog();
  const codes = useLoad(() => api<{ remaining: number }>('/me/recovery-codes'));
  const twoStep = useLoad(() => api<{ enabled: boolean }>('/me/two-step'));
  const [regenCode, setRegenCode] = useState('');
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [regen, setRegen] = useState(false);
  const [regenPassword, setRegenPassword] = useState('');
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [changePw, changing] = useAction(async () => {
    const problem = passwordProblem(pw.newPassword);
    if (problem) throw new Error(problem);
    const [currentPassword, newPassword] = await Promise.all([loginProof(cat.user.email, pw.currentPassword), loginProof(cat.user.email, pw.newPassword)]);
    await api('/me/password', { method: 'POST', body: { currentPassword, newPassword } });
    setPw({ currentPassword: '', newPassword: '' });
    toast('Password changed. Other devices were signed out.');
  });
  const [makeCodes, making] = useAction(async () => {
    setNewCodes((await api('/me/recovery-codes', { method: 'POST', body: { password: await loginProof(cat.user.email, regenPassword), code: regenCode } })).recoveryCodes);
    setRegenPassword('');
    setRegenCode('');
    codes.reload();
  });
  const [logout] = useAction(async () => {
    await api('/auth/logout', { method: 'POST' });
    window.dispatchEvent(new Event('kagaz:signed-out'));
  });
  const [logoutAll] = useAction(async () => {
    if (!confirm('Sign out on every device, including this one?')) return;
    await api('/me/logout-everywhere', { method: 'POST' });
    window.dispatchEvent(new Event('kagaz:signed-out'));
  });
  const roleText: Record<Role, string> = { admin: 'Admin: manages members and backups', editor: 'Editor: adds and updates documents', viewer: 'Viewer: views and prints' };

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>{cat.user.name}</h2>
            <p className="fine">{cat.user.email}</p>
          </div>
          <button className="btn" onClick={logout}>Sign out</button>
        </div>
        <p className="muted">{roleText[cat.user.role]}</p>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Change password</h2></div>
        <form className="stack" onSubmit={(e) => (e.preventDefault(), changePw())}>
          <Field label="Current password"><input type="password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} autoComplete="current-password" required /></Field>
          <Field label="New password" hint="At least 10 characters."><input type="password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} autoComplete="new-password" minLength={10} required /></Field>
          <div className="row end"><button className="btn primary" disabled={changing}>Change password</button></div>
        </form>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Recovery codes</h2>
          {codes.data && <span className={`status ${codes.data.remaining <= 3 ? 'warn' : 'neutral'}`}>{codes.data.remaining} of 10 left</span>}
        </div>
        <p className="muted" style={{ marginBottom: 14 }}>If you forget your password, a recovery code lets you set a new one without anyone’s help. Make new codes if you’ve used some or can’t find them.</p>
        <button className="btn" onClick={() => setRegen(true)}><Icon name="shield" /> Make new codes</button>
      </section>

      <TwoStep state={twoStep} />

      {cat.mcpEnabled && <AiAssistants />}

      <section className="panel">
        <div className="panel-head"><h2>Devices</h2></div>
        <p className="muted" style={{ marginBottom: 14 }}>Lost a phone? Sign out everywhere, then sign back in on the devices you still have.</p>
        <button className="btn danger" onClick={logoutAll}>Sign out everywhere</button>
      </section>

      {regen && (
        <Overlay title="New recovery codes" onClose={() => (setRegen(false), setNewCodes(null))}>
          {newCodes ? (
            <RecoveryCodes codes={newCodes} email={cat.user.email} vaultName={cat.vaultName} onDone={() => (setRegen(false), setNewCodes(null))} />
          ) : (
            <form className="stack" onSubmit={(e) => (e.preventDefault(), makeCodes())}>
              <p className="muted">Your old codes stop working once new ones are made.</p>
              <Field label="Confirm with your password"><input type="password" value={regenPassword} onChange={(e) => setRegenPassword(e.target.value)} autoComplete="current-password" autoFocus required /></Field>
              {twoStep.data?.enabled && (
                <Field label="6-digit code or a recovery code">
                  <input type="text" value={regenCode} onChange={(e) => setRegenCode(e.target.value)} autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required />
                </Field>
              )}
              <div className="row end"><button className="btn primary" disabled={making}>Make new codes</button></div>
            </form>
          )}
        </Overlay>
      )}
    </>
  );
}

// ---- Two-step sign-in -----------------------------------------------------------------------

function TwoStep({ state }: { state: { data?: { enabled: boolean } | null; reload: () => void } }) {
  const cat = useCatalog();
  const [mode, setMode] = useState<null | 'on' | 'off'>(null);
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const close = () => (setMode(null), setCode(''), setPassword(''));
  const start = () => (setSecret(newTotpSecret()), setMode('on'));
  const [turnOn, turningOn] = useAction(async () => {
    await api('/me/two-step', { method: 'POST', body: { secret, code, password: await loginProof(cat.user.email, password) } });
    close();
    state.reload();
    toast('Two-step sign-in is on. Other devices were signed out.');
  });
  const [turnOff, turningOff] = useAction(async () => {
    await api('/me/two-step/off', { method: 'POST', body: { code, password: await loginProof(cat.user.email, password) } });
    close();
    state.reload();
    toast('Two-step sign-in is off');
  });
  const on = !!state.data?.enabled;
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Two-step sign-in</h2>
        {state.data && <span className={`status ${on ? 'ok' : 'neutral'}`}>{on ? 'On' : 'Off'}</span>}
      </div>
      <p className="muted" style={{ marginBottom: 14 }}>
        {on
          ? 'Signing in needs your password and a 6-digit code from your authenticator app. Lost the phone? A recovery code works instead of the 6-digit code.'
          : 'Ask for a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 2FAS, Aegis, Ente Auth, 1Password…) as well as your password. Someone who learns your password still can’t get in.'}
      </p>
      {state.data && (
        <button className={`btn ${on ? '' : 'primary'}`} onClick={on ? () => setMode('off') : start}>
          <Icon name="shield" /> {on ? 'Turn off' : 'Turn on'}
        </button>
      )}
      {mode === 'on' && (
        <Overlay title="Turn on two-step sign-in" onClose={() => !turningOn && close()}>
          <form className="stack" onSubmit={(e) => (e.preventDefault(), turnOn())}>
            <p className="muted">1. Scan this with your authenticator app, or type the setup key into it.</p>
            <div className="row" style={{ justifyContent: 'center' }}>
              <QrCode text={totpUri(secret, cat.user.email, cat.vaultName || 'Kagaz')} label="QR code for your authenticator app" />
            </div>
            <div className="linkbox">{secret.match(/.{1,4}/g)!.join(' ')}</div>
            <p className="muted">2. Enter the 6-digit code it shows, and your password.</p>
            <Field label="6-digit code">
              <input type="text" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" required autoFocus />
            </Field>
            <Field label="Your password">
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </Field>
            <p className="fine">Keep your recovery codes: they get you in if you lose the phone. Other devices will be signed out.</p>
            <div className="row end"><button className="btn primary" disabled={turningOn}>Turn on</button></div>
          </form>
        </Overlay>
      )}
      {mode === 'off' && (
        <Overlay title="Turn off two-step sign-in" onClose={close}>
          <form className="stack" onSubmit={(e) => (e.preventDefault(), turnOff())}>
            <Field label="6-digit code or a recovery code">
              <input type="text" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required autoFocus />
            </Field>
            <Field label="Your password">
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </Field>
            <div className="row end"><button className="btn danger" disabled={turningOff}>Turn off</button></div>
          </form>
        </Overlay>
      )}
    </section>
  );
}

// ---- AI assistants (MCP) -------------------------------------------------------------------

type ApiKey = { id: string; name: string; access: 'read' | 'write'; created_at: number; last_used_at: number | null };
type NewKey = { key: string; endpoint: string; connectorUrl: string; name: string; access: 'read' | 'write' };

function AiAssistants() {
  const cat = useCatalog();
  const keys = useLoad(() => api<ApiKey[]>('/me/api-keys'));
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<{ name: string; access: 'read' | 'write' }>({ name: 'Claude', access: 'read' });
  const [created, setCreated] = useState<NewKey | null>(null);
  const canWrite = cat.user.role !== 'viewer';
  const [create, busy] = useAction(async () => {
    const res = await api('/me/api-keys', { method: 'POST', body: form });
    setCreated({ ...res, name: form.name, access: form.access });
    keys.reload();
  });
  const [revoke] = useAction(async (k: ApiKey) => {
    if (!confirm(`Revoke “${k.name}”? Assistants using it lose access right away.`)) return;
    await api(`/me/api-keys/${k.id}`, { method: 'DELETE' });
    toast('Key revoked');
    keys.reload();
  });
  const close = () => (setCreating(false), setCreated(null), setForm({ name: 'Claude', access: 'read' }));

  return (
    <section className="panel">
      <div className="panel-head"><h2>AI assistants</h2></div>
      <p className="muted" style={{ marginBottom: 14 }}>
        Let Claude or another assistant that supports MCP find your documents, check what’s expiring and{canWrite ? ' file new copies' : ' read files'}. Each key works as you, and everything it does shows in the activity log.
      </p>
      {keys.data && keys.data.length > 0 && (
        <div className="list" style={{ marginBottom: 14 }}>
          {keys.data.map((k) => (
            <div className="list-row" key={k.id}>
              <div className="who">
                <strong>{k.name}</strong>
                <span className="fine">{k.access === 'write' ? 'Read and add documents' : 'Read only'} · {k.last_used_at ? `last used ${formatTime(k.last_used_at)}` : 'never used'}</span>
              </div>
              <button className="btn" onClick={() => revoke(k)}>Revoke</button>
            </div>
          ))}
        </div>
      )}
      <button className="btn" onClick={() => setCreating(true)}><Icon name="key" /> Connect an assistant</button>

      {creating && (
        <Overlay title={created ? 'Connect your assistant' : 'Connect an assistant'} onClose={close} wide={!!created}>
          {created ? (
            <KeyInstructions k={created} onDone={close} />
          ) : (
            <form className="stack" onSubmit={(e) => (e.preventDefault(), create())}>
              <Field label="Name" hint="So you can tell your keys apart, e.g. “Claude on my laptop”.">
                <input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={60} required autoFocus />
              </Field>
              <div className="choice" role="radiogroup" aria-label="What the assistant may do">
                <label className={`choice-item ${form.access === 'read' ? 'on' : ''}`}>
                  <input type="radio" name="access" checked={form.access === 'read'} onChange={() => setForm({ ...form, access: 'read' })} />
                  <span><strong>Read only</strong><span className="fine">Search, see details and expiry dates, open files.</span></span>
                </label>
                {canWrite && (
                  <label className={`choice-item ${form.access === 'write' ? 'on' : ''}`}>
                    <input type="radio" name="access" checked={form.access === 'write'} onChange={() => setForm({ ...form, access: 'write' })} />
                    <span><strong>Read and add documents</strong><span className="fine">Also create documents and upload new copies, e.g. a bill from your email. It can’t delete anything.</span></span>
                  </label>
                )}
              </div>
              <div className="row end"><button className="btn primary" disabled={busy}>Create key</button></div>
            </form>
          )}
        </Overlay>
      )}
    </section>
  );
}

function KeyInstructions({ k, onDone }: { k: NewKey; onDone: () => void }) {
  const claudeCode = `claude mcp add --transport http kagaz ${k.endpoint} --header "Authorization: Bearer ${k.key}"`;
  const json = JSON.stringify({ mcpServers: { kagaz: { type: 'http', url: k.endpoint, headers: { Authorization: `Bearer ${k.key}` } } } }, null, 2);
  const Snippet = ({ label, text, hint }: { label: string; text: string; hint?: string }) => (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row between"><strong>{label}</strong><button type="button" className="btn" onClick={() => copyText(text)}><Icon name="copy" /> Copy</button></div>
      {hint && <p className="fine">{hint}</p>}
      <pre className="snippet">{text}</pre>
    </div>
  );
  return (
    <div className="stack">
      <div className="callout warn">
        <Icon name="key" size={22} />
        <div>
          <strong>Copy this now. It won’t be shown again.</strong>
          <p>Anyone with this key can {k.access === 'write' ? 'read and add' : 'read'} the documents in this vault. Keep it like a password; revoke it here if it leaks.</p>
        </div>
      </div>
      <Snippet label="Key" text={k.key} />
      <Snippet label="Claude Code" text={claudeCode} hint="Run this in a terminal." />
      <Snippet label="Claude Desktop, Cursor and other apps" text={json} hint="Add this to the app’s MCP settings (its mcp.json or config file)." />
      <Snippet
        label="Apps that only ask for a URL (e.g. a claude.ai custom connector)"
        text={k.connectorUrl}
        hint="The key is part of this address, so treat the whole URL as a secret."
      />
      <div className="row end"><button className="btn primary" onClick={onDone}>Done</button></div>
    </div>
  );
}

// ---- Vault, people & categories ---------------------------------------------------------------

function LibrarySettings() {
  const cat = useCatalog();
  const [vault, setVault] = useState({ vaultName: cat.vaultName, sharedLabel: cat.sharedLabel });
  const [editingPerson, setEditingPerson] = useState<Partial<Person> | null>(null);
  const [editingType, setEditingType] = useState<Partial<DocType> | null>(null);
  const [saveName, savingName] = useAction(async () => {
    await api('/settings', { method: 'PATCH', body: vault });
    toast('Saved');
    cat.reload();
  });
  const [delPerson] = useAction(async (p: Person) => {
    if (!confirm(`Remove ${p.name}?`)) return;
    await api(`/people/${p.id}`, { method: 'DELETE' });
    cat.reload();
  });
  const [delType] = useAction(async (t: DocType) => {
    if (!confirm(`Remove the “${t.name}” category?`)) return;
    await api(`/types/${t.id}`, { method: 'DELETE' });
    cat.reload();
  });
  const kindText = { identity: 'ID document, replaced when renewed', recurring: 'Recurring, a new copy each period', other: 'Other' };

  return (
    <>
      {cat.isAdmin && (
        <section className="panel">
          <form className="stack" onSubmit={(e) => (e.preventDefault(), saveName())}>
            <Field label="Vault name" hint="Shown at the top of every page, e.g. “The Sharma family” or “Sharma Traders”.">
              <input type="text" value={vault.vaultName} onChange={(e) => setVault({ ...vault, vaultName: e.target.value })} required maxLength={80} />
            </Field>
            <Field label="Name for shared documents" hint="Documents that don’t belong to one person, like utility bills or business registrations, are grouped under this name.">
              <input type="text" value={vault.sharedLabel} onChange={(e) => setVault({ ...vault, sharedLabel: e.target.value })} required maxLength={40} placeholder="Household, Business, Office…" />
            </Field>
            <div className="row end"><button className="btn" disabled={savingName || (vault.vaultName === cat.vaultName && vault.sharedLabel === cat.sharedLabel)}>Save</button></div>
          </form>
        </section>
      )}
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>People</h2>
            <p className="fine">Whose documents these are: family members, partners or staff. People don’t need an account.</p>
          </div>
          {cat.canEdit && <button className="btn small" onClick={() => setEditingPerson({})}><Icon name="plus" /> Add</button>}
        </div>
        <div className="list">
          {cat.people.map((p) => (
            <div className="list-row" key={p.id}>
              <div className="who"><strong>{p.name}</strong><span className="fine">{p.relation}</span></div>
              {cat.canEdit && (
                <div className="row" style={{ gap: 2 }}>
                  <button className="icon-btn" onClick={() => setEditingPerson(p)} aria-label={`Edit ${p.name}`}><Icon name="edit" /></button>
                  <button className="icon-btn" onClick={() => delPerson(p)} aria-label={`Remove ${p.name}`}><Icon name="trash" /></button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Categories</h2>
            <p className="fine">The print layout is the default in the print tray.</p>
          </div>
          {cat.canEdit && <button className="btn small" onClick={() => setEditingType({ kind: 'identity', print_layout: 'card' })}><Icon name="plus" /> Add</button>}
        </div>
        <div className="list">
          {cat.types.map((t) => (
            <div className="list-row" key={t.id}>
              <div className="who"><strong>{t.name}</strong><span className="fine">{kindText[t.kind]}, prints {t.print_layout === 'card' ? 'at ID card size' : 'full page'}</span></div>
              {cat.canEdit && (
                <div className="row" style={{ gap: 2 }}>
                  <button className="icon-btn" onClick={() => setEditingType(t)} aria-label={`Edit ${t.name}`}><Icon name="edit" /></button>
                  <button className="icon-btn" onClick={() => delType(t)} aria-label={`Remove ${t.name}`}><Icon name="trash" /></button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
      {editingPerson && <PersonForm person={editingPerson} onClose={() => setEditingPerson(null)} />}
      {editingType && <TypeForm type={editingType} onClose={() => setEditingType(null)} />}
    </>
  );
}

function PersonForm({ person, onClose }: { person: Partial<Person>; onClose: () => void }) {
  const cat = useCatalog();
  const [name, setName] = useState(person.name ?? '');
  const [relation, setRelation] = useState(person.relation ?? '');
  const [save, busy] = useAction(async () => {
    await api(person.id ? `/people/${person.id}` : '/people', { method: person.id ? 'PATCH' : 'POST', body: { name, relation } });
    cat.reload();
    onClose();
  });
  return (
    <Overlay title={person.id ? 'Edit person' : 'Add person'} onClose={onClose}>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), save())}>
        <Field label="Name"><input type="text" value={name} onChange={(e) => setName(e.target.value)} required autoFocus maxLength={80} /></Field>
        <Field label="Role or relation (optional)"><input type="text" value={relation} onChange={(e) => setRelation(e.target.value)} placeholder="Father, Partner, Accounts…" maxLength={40} /></Field>
        <div className="row end"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>Save</button></div>
      </form>
    </Overlay>
  );
}

function TypeForm({ type, onClose }: { type: Partial<DocType>; onClose: () => void }) {
  const cat = useCatalog();
  const [form, setForm] = useState({ name: type.name ?? '', kind: type.kind ?? 'identity', print_layout: type.print_layout ?? 'card' });
  const [save, busy] = useAction(async () => {
    await api(type.id ? `/types/${type.id}` : '/types', { method: type.id ? 'PATCH' : 'POST', body: form });
    cat.reload();
    onClose();
  });
  return (
    <Overlay title={type.id ? 'Edit category' : 'Add category'} onClose={onClose}>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), save())}>
        <Field label="Name"><input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus maxLength={60} /></Field>
        <Field label="Kind">
          <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as DocType['kind'] })}>
            <option value="identity">ID document (renewed, has expiry)</option>
            <option value="recurring">Recurring (monthly bills, statements)</option>
            <option value="other">Other</option>
          </select>
        </Field>
        <Field label="Default print layout">
          <select value={form.print_layout} onChange={(e) => setForm({ ...form, print_layout: e.target.value as DocType['print_layout'] })}>
            <option value="card">ID card size (front and back on one page)</option>
            <option value="page">Full page</option>
          </select>
        </Field>
        <div className="row end"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>Save</button></div>
      </form>
    </Overlay>
  );
}

// ---- Members ------------------------------------------------------------------------------

interface Member { id: string; email: string; name: string; role: Role; disabled: number; last_login: number | null; codes_left: number; two_step: number }

function Members() {
  const cat = useCatalog();
  const users = useLoad(() => api<Member[]>('/users'));
  const [inviteRole, setInviteRole] = useState<Role>('editor');
  const [link, setLink] = useState<{ title: string; url: string; note: string } | null>(null);
  const [invite, inviting] = useAction(async () => {
    const r = await api('/invites', { method: 'POST', body: { role: inviteRole } });
    setLink({ title: 'Invite link', url: r.url, note: 'Send this to one person (WhatsApp, SMS, email). It works once, for 3 days.' });
  });
  const [resetLink] = useAction(async (m: Member) => {
    const r = await api(`/users/${m.id}/reset-link`, { method: 'POST' });
    setLink({ title: `Reset link for ${m.name}`, url: r.url, note: 'Send this only to them. It lets them pick a new password, works once, for 24 hours.' });
  });
  const [update] = useAction(async (m: Member, patch: Partial<{ role: Role; disabled: boolean }>) => {
    await api(`/users/${m.id}`, { method: 'PATCH', body: patch });
    users.reload();
  });
  const [twoStepOff, setTwoStepOff] = useState<Member | null>(null);
  const [adminPassword, setAdminPassword] = useState('');
  const [turnOffTwoStep, turningOff] = useAction(async () => {
    await api(`/users/${twoStepOff!.id}/two-step/off`, { method: 'POST', body: { password: await loginProof(cat.user.email, adminPassword) } });
    toast(`Two-step sign-in is off for ${twoStepOff!.name}`);
    setTwoStepOff(null);
    setAdminPassword('');
    users.reload();
  });
  const [remove] = useAction(async (m: Member) => {
    if (!confirm(`Remove ${m.name}'s account? Their documents stay.`)) return;
    await api(`/users/${m.id}`, { method: 'DELETE' });
    users.reload();
  });

  return (
    <>
      <section className="panel">
        <div className="panel-head"><h2>Invite someone</h2></div>
        <div className="row">
          <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)} style={{ width: 'auto' }} aria-label="Role">
            <option value="editor">Editor: can add and update</option>
            <option value="viewer">Viewer: can view and print</option>
            <option value="admin">Admin: everything</option>
          </select>
          <button className="btn primary" onClick={invite} disabled={inviting}><Icon name="link" /> Create invite link</button>
        </div>
      </section>
      <section className="panel">
        <div className="panel-head"><h2>Members</h2></div>
        {!users.data ? <Loading /> : (
          <div className="list">
            {users.data.map((m) => (
              <div className="list-row" key={m.id}>
                <div className="who">
                  <strong>{m.name}{m.id === cat.user.id && <span className="fine"> (you)</span>}</strong>
                  <span className="fine">{m.email}{m.last_login ? `, last sign-in ${formatTime(m.last_login)}` : ''}</span>
                  {(!!m.disabled || !!m.two_step) && (
                    <div className="row" style={{ gap: 4 }}>
                      {!!m.disabled && <span className="status bad">Disabled</span>}
                      {!!m.two_step && <span className="status ok">Two-step on</span>}
                    </div>
                  )}
                </div>
                {m.id !== cat.user.id && (
                  <div className="row" style={{ gap: 4 }}>
                    <select value={m.role} onChange={(e) => update(m, { role: e.target.value as Role })} aria-label={`Role for ${m.name}`}>
                      <option value="admin">Admin</option>
                      <option value="editor">Editor</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <button className="btn small ghost" onClick={() => resetLink(m)}>Reset password</button>
                    {!!m.two_step && <button className="btn small ghost" onClick={() => setTwoStepOff(m)}>Turn off two-step</button>}
                    <button className="btn small ghost" onClick={() => update(m, { disabled: !m.disabled })}>{m.disabled ? 'Enable' : 'Disable'}</button>
                    <button className="icon-btn" onClick={() => remove(m)} aria-label={`Remove ${m.name}`}><Icon name="trash" /></button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      {twoStepOff && (
        <Overlay title={`Turn off two-step sign-in for ${twoStepOff.name}`} onClose={() => (setTwoStepOff(null), setAdminPassword(''))}>
          <form className="stack" onSubmit={(e) => (e.preventDefault(), turnOffTwoStep())}>
            <p className="muted">Only for someone who lost both their phone and their recovery codes. They’ll sign in with just their password until they turn it on again. This is recorded in the activity log.</p>
            <Field label="Your password"><input type="password" value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} autoComplete="current-password" required autoFocus /></Field>
            <div className="row end"><button className="btn danger" disabled={turningOff}>Turn off</button></div>
          </form>
        </Overlay>
      )}
      {link && (
        <Overlay title={link.title} onClose={() => setLink(null)}>
          <div className="stack">
            <p className="muted">{link.note}</p>
            <div className="linkbox">{link.url}</div>
            <div className="row end">
              {'share' in navigator && <button className="btn" onClick={() => navigator.share({ url: link.url }).catch(() => {})}>Share</button>}
              <button className="btn primary" onClick={() => copyText(link.url)}>Copy link</button>
            </div>
          </div>
        </Overlay>
      )}
    </>
  );
}

// ---- Backup ---------------------------------------------------------------------------------

function Backup() {
  const cat = useCatalog();
  const [password, setPassword] = useState('');
  const [includePrivate, setIncludePrivate] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [progress, setProgress] = useState('');
  const [run, busy] = useAction(async () => {
    if (passphrase.length < 12) throw new Error('Use a passphrase of at least 12 characters');
    if (passphrase !== confirmPass) throw new Error('The two passphrases don’t match');
    try {
      await downloadBackup(await loginProof(cat.user.email, password), passphrase, includePrivate, setProgress);
    } finally {
      setProgress('');
    }
    setPassword('');
    setIncludePrivate(false);
    setPassphrase('');
    setConfirmPass('');
    toast('Backup downloaded');
  });
  return (
    <>
      <section className="panel">
        <div className="panel-head"><h2>Download a backup</h2></div>
        <p className="muted" style={{ marginBottom: 16 }}>
          One encrypted file with every document, version, person and account. It’s put together and encrypted on this device. Keep it on a USB drive or in your own cloud storage. It can be restored onto any new Kagaz server, or opened without Kagaz using the passphrase.
        </p>
        <p className="muted" style={{ marginBottom: 16 }}>
          2FA backup codes shared with admins, and your own, are included. Other members’ private 2FA codes are left out
          {cat.backupPrivateTwofa ? ' unless you tick the box below' : ''}, so they should keep their own printed copy.
        </p>
        <form className="stack" onSubmit={(e) => (e.preventDefault(), run())}>
          <Field label="Your password">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </Field>
          <Field label="Backup passphrase" hint="At least 12 characters. Write it down: without it the backup can’t be opened.">
            <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="new-password" minLength={12} required />
          </Field>
          <Field label="Repeat passphrase"><input type="password" value={confirmPass} onChange={(e) => setConfirmPass(e.target.value)} autoComplete="new-password" required /></Field>
          {cat.backupPrivateTwofa && (
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={includePrivate} onChange={(e) => setIncludePrivate(e.target.checked)} style={{ width: 'auto' }} />
              <span>Include other members’ private 2FA codes (recorded in the activity log)</span>
            </label>
          )}
          <div className="row end"><button className="btn primary" disabled={busy}><Icon name="download" /> {busy ? progress || 'Preparing…' : 'Download backup'}</button></div>
        </form>
      </section>
      <section className="panel">
        <div className="panel-head"><h2>Restoring</h2></div>
        <p className="muted">Start a fresh Kagaz server and choose “Restore from a backup” on its first screen. Everyone keeps their password, recovery codes and two-step sign-in.</p>
      </section>
    </>
  );
}

// ---- Activity -------------------------------------------------------------------------------

const ACTIONS: Record<string, string> = {
  login: 'Signed in', login_failed: 'Failed sign-in', setup: 'Created the vault', print: 'Printed', file_downloaded: 'Downloaded a file',
  document_created: 'Added a document', document_updated: 'Edited a document', document_deleted: 'Deleted a document', version_uploaded: 'Uploaded a version',
  version_deleted: 'Deleted a version', files_added: 'Added files', file_deleted: 'Deleted a file', invite_created: 'Created an invite', invite_accepted: 'Joined',
  user_updated: 'Changed a member', user_removed: 'Removed a member', reset_link_created: 'Created a reset link', password_reset_by_link: 'Reset password by link',
  recovery_code_used: 'Used a recovery code', recovery_codes_regenerated: 'Made new recovery codes', password_changed: 'Changed password',
  backup_export: 'Downloaded a backup', backup_restore: 'Restored a backup', pdf_password_viewed: 'Viewed a PDF password', person_created: 'Added a person',
  person_deleted: 'Removed a person', logout_everywhere: 'Signed out everywhere', two_step_enabled: 'Turned on two-step sign-in',
  two_step_disabled: 'Turned off two-step sign-in', two_step_reset_by_admin: 'Turned off a member’s two-step sign-in',
};

function Activity() {
  const rows = useLoad(() => api<{ id: number; action: string; target: string | null; detail: string | null; ip: string; at: number; user_name: string | null }[]>('/audit'));
  if (!rows.data) return <Loading />;
  return (
    <section className="panel log">
      <div className="panel-head"><h2>Recent activity</h2><span className="fine">Last 300 events</span></div>
      <div className="list">
        {rows.data.map((r) => (
          <div className="list-row" key={r.id}>
            <span>
              <strong>{r.user_name ?? (r.action === 'login_failed' ? r.target : 'Someone')}</strong> {(ACTIONS[r.action] ?? r.action).toLowerCase()}
              {(r.action === 'print' || r.action === 'backup_export') && r.detail ? <span className="muted">: {r.detail}</span> : null}
            </span>
            <time dateTime={new Date(r.at).toISOString()}>{formatTime(r.at)}</time>
          </div>
        ))}
      </div>
    </section>
  );
}
