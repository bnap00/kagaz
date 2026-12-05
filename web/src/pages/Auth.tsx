import { useState } from 'react';
import { api } from '../api';
import { RecoveryCodes } from '../components/RecoveryCodes';
import { Field, Icon, Loading, useAction, useLoad } from '../components/ui';
import { go } from '../router';
import { restoreBackup } from '../lib/backup';
import { loginProof, passwordProblem } from '../../../shared/passwords';

function checkNew(password: string) {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
}

function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <main className="auth">
      <div className="auth-card">
        <div className="brand">
          <img src="/icon.svg" alt="" />
          <span>Kagaz</span>
        </div>
        {children}
      </div>
    </main>
  );
}

function PasswordInput({ value, onChange, autoComplete, autoFocus }: { value: string; onChange: (v: string) => void; autoComplete: string; autoFocus?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div className="input-with-btn">
      <input type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} autoFocus={autoFocus} required minLength={autoComplete === 'new-password' ? 10 : undefined} />
      <button type="button" className="icon-btn" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}>
        <Icon name="eye" />
      </button>
    </div>
  );
}

const NEW_PW_HINT = 'At least 10 characters. A short sentence you’ll remember works well.';

export function Setup({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({ familyName: '', name: '', email: '', password: '' });
  const [codes, setCodes] = useState<string[] | null>(null);
  const [restoring, setRestoring] = useState(false);
  const set = (k: keyof typeof form) => (v: string) => setForm({ ...form, [k]: v });
  const [submit, busy] = useAction(async () => {
    checkNew(form.password);
    const password = await loginProof(form.email, form.password);
    setCodes((await api('/setup', { method: 'POST', body: { ...form, password } })).recoveryCodes);
  });

  if (codes) {
    return (
      <AuthFrame>
        <h1>You’re all set</h1>
        <p className="sub">One last thing before you start adding documents.</p>
        <RecoveryCodes codes={codes} email={form.email} familyName={form.familyName} onDone={() => (go('/'), onDone())} />
      </AuthFrame>
    );
  }
  if (restoring) return <Restore onCancel={() => setRestoring(false)} onDone={onDone} />;

  return (
    <AuthFrame>
      <h1>Set up your family vault</h1>
      <p className="sub">You’ll be the admin. Invite the rest of the family afterwards.</p>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), submit())}>
        <Field label="Family name" hint="Shown at the top of every page.">
          <input type="text" value={form.familyName} onChange={(e) => set('familyName')(e.target.value)} placeholder="The Sharma family" required autoFocus />
        </Field>
        <Field label="Your name">
          <input type="text" value={form.name} onChange={(e) => set('name')(e.target.value)} autoComplete="name" required />
        </Field>
        <Field label="Email">
          <input type="email" value={form.email} onChange={(e) => set('email')(e.target.value)} autoComplete="email" required />
        </Field>
        <Field label="Password" hint={NEW_PW_HINT}>
          <PasswordInput value={form.password} onChange={set('password')} autoComplete="new-password" />
        </Field>
        <button className="btn primary large block" disabled={busy}>{busy ? 'Creating…' : 'Create vault'}</button>
      </form>
      <div className="divider">Moving from another server?</div>
      <button className="btn block" onClick={() => setRestoring(true)}><Icon name="upload" /> Restore from a backup</button>
    </AuthFrame>
  );
}

function Restore({ onCancel, onDone }: { onCancel: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [result, setResult] = useState<{ users: number; documents: number; files: number } | null>(null);
  const [progress, setProgress] = useState('');
  const [submit, busy] = useAction(async () => {
    try {
      setResult(await restoreBackup(file!, passphrase, setProgress));
    } finally {
      setProgress('');
    }
  });
  if (result) {
    return (
      <AuthFrame>
        <h1>Backup restored</h1>
        <p className="sub">
          {result.documents} documents, {result.files} files and {result.users} family accounts are back. Everyone signs in with their usual password.
        </p>
        <button className="btn primary large block" onClick={onDone}>Go to sign in</button>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame>
      <h1>Restore from a backup</h1>
      <p className="sub">Choose a <code>.kagaz</code> backup file and enter the passphrase it was made with. It’s opened on this device; the passphrase isn’t sent anywhere.</p>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), submit())}>
        <Field label="Backup file">
          <input type="file" accept=".kagaz,application/octet-stream" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
        </Field>
        <Field label="Backup passphrase">
          <PasswordInput value={passphrase} onChange={setPassphrase} autoComplete="off" />
        </Field>
        <button className="btn primary large block" disabled={busy || !file}>{busy ? progress || 'Restoring…' : 'Restore'}</button>
        <button type="button" className="btn ghost block" onClick={onCancel}>Back</button>
      </form>
    </AuthFrame>
  );
}

export function Login({ familyName, onDone }: { familyName: string; onDone: () => void }) {
  const [mode, setMode] = useState<'login' | 'recover'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [login, busy] = useAction(async () => {
    setError(null);
    try {
      await api('/auth/login', { method: 'POST', body: { email, password: await loginProof(email, password) } });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  });
  const [recover, recovering] = useAction(async () => {
    setError(null);
    try {
      checkNew(password);
      await api('/auth/recover', { method: 'POST', body: { email, code, newPassword: await loginProof(email, password) } });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  });

  if (mode === 'recover') {
    return (
      <AuthFrame>
        <h1>Forgot your password?</h1>
        <p className="sub">Use one of the recovery codes you saved when you joined, then choose a new password.</p>
        <form className="stack" onSubmit={(e) => (e.preventDefault(), recover())}>
          <Field label="Email">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
          </Field>
          <Field label="Recovery code">
            <input type="text" value={code} onChange={(e) => setCode(e.target.value)} placeholder="abcd-efgh-jkmn" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required />
          </Field>
          <Field label="New password" hint={NEW_PW_HINT}>
            <PasswordInput value={password} onChange={setPassword} autoComplete="new-password" />
          </Field>
          {error && <div className="error">{error}</div>}
          <button className="btn primary large block" disabled={recovering}>{recovering ? 'Checking…' : 'Set new password'}</button>
        </form>
        <div className="hint" style={{ marginTop: 16 }}>Lost your codes too? Ask a family admin to send you a reset link from Settings › Members.</div>
        <p className="auth-switch"><button className="linklike" onClick={() => (setMode('login'), setError(null))}>Back to sign in</button></p>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <h1>Sign in</h1>
      <p className="sub">{familyName}</p>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), login())}>
        <Field label="Email">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required autoFocus />
        </Field>
        <Field label="Password">
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
        </Field>
        {error && <div className="error">{error}</div>}
        <button className="btn primary large block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <p className="auth-switch"><button className="linklike" onClick={() => (setMode('recover'), setError(null), setPassword(''))}>Forgot password?</button></p>
    </AuthFrame>
  );
}

/** Invite links and admin-issued reset links. */
export function TokenPage({ token, onDone }: { token: string; onDone: () => void }) {
  const info = useLoad(() => api<{ valid: boolean; kind?: 'invite' | 'reset'; role?: string; email?: string; name?: string; familyName?: string }>(`/auth/token/${encodeURIComponent(token)}`), [token]);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [codes, setCodes] = useState<string[] | null>(null);
  const [submit, busy] = useAction(async () => {
    checkNew(form.password);
    const res = info.data?.kind === 'invite'
      ? await api('/auth/accept-invite', { method: 'POST', body: { token, ...form, password: await loginProof(form.email, form.password) } })
      : await api('/auth/reset', { method: 'POST', body: { token, password: await loginProof(info.data!.email!, form.password) } });
    setCodes(res.recoveryCodes);
  });
  const finish = () => {
    go('/');
    onDone();
  };

  if (!info.data) return <AuthFrame><Loading /></AuthFrame>;
  const d = info.data;
  if (codes) {
    return (
      <AuthFrame>
        <h1>{d.kind === 'invite' ? `Welcome to ${d.familyName}` : 'Password updated'}</h1>
        <p className="sub">Save these codes. They let you back in if you ever forget your password.</p>
        <RecoveryCodes codes={codes} email={form.email || d.email} familyName={d.familyName ?? 'Kagaz'} onDone={finish} />
      </AuthFrame>
    );
  }
  if (!d.valid) {
    return (
      <AuthFrame>
        <h1>This link has expired</h1>
        <p className="sub">Invite links work for 3 days and reset links for 24 hours, once each. Ask a family admin for a new one.</p>
        <a className="btn block" href="#/">Go to sign in</a>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame>
      {d.kind === 'invite' ? (
        <>
          <h1>Join {d.familyName}</h1>
          <p className="sub">You’ve been invited as {d.role === 'admin' ? 'an admin' : d.role === 'editor' ? 'an editor' : 'a viewer'}.</p>
        </>
      ) : (
        <>
          <h1>Choose a new password</h1>
          <p className="sub">For {d.name} ({d.email})</p>
        </>
      )}
      <form className="stack" onSubmit={(e) => (e.preventDefault(), submit())}>
        {d.kind === 'invite' && (
          <>
            <Field label="Your name">
              <input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" required autoFocus />
            </Field>
            <Field label="Email">
              <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" required />
            </Field>
          </>
        )}
        <Field label="Password" hint={NEW_PW_HINT}>
          <PasswordInput value={form.password} onChange={(v) => setForm({ ...form, password: v })} autoComplete="new-password" autoFocus={d.kind === 'reset'} />
        </Field>
        <button className="btn primary large block" disabled={busy}>{busy ? 'Saving…' : d.kind === 'invite' ? 'Join' : 'Save password'}</button>
      </form>
    </AuthFrame>
  );
}
