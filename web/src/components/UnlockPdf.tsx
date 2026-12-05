import { useState } from 'react';
import { Field, Icon, Overlay } from './ui';
import { PASSWORD_HINTS, unlockPdf, WrongPasswordError } from '../lib/prepare';

export interface UnlockResult {
  pages: File[];
  password: string;
  keepOriginal: boolean;
  rememberPassword: boolean;
}

/**
 * Unlock a password-protected PDF in the browser. The password and the PDF are
 * processed locally with pdf.js; only the resulting page images are uploaded.
 */
export function UnlockPdf({ file, onCancel, onUnlocked, context = '' }: { file: File; onCancel: () => void; onUnlocked: (r: UnlockResult) => void | Promise<void>; context?: string }) {
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [keepOriginal, setKeepOriginal] = useState(true);
  const [rememberPassword, setRememberPassword] = useState(true);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hints = PASSWORD_HINTS.filter((h) => h.match.test(`${file.name} ${context}`));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setProgress('Opening…');
      const pages = await unlockPdf(file, password, (n, total) => setProgress(`Preparing page ${n} of ${total}…`));
      await onUnlocked({ pages, password, keepOriginal, rememberPassword });
    } catch (err) {
      setError(err instanceof WrongPasswordError ? err.message : `Could not unlock: ${(err as Error).message}`);
    } finally {
      setProgress(null);
    }
  };

  return (
    <Overlay title="Unlock PDF" onClose={onCancel}>
      <form onSubmit={submit} className="stack">
        <p className="muted">
          <Icon name="lock" size={15} /> <strong>{file.name}</strong> is password protected. Unlock it once and Kagaz saves a printable copy, so nobody has to remember the password again.
        </p>
        {(hints.length ? hints : PASSWORD_HINTS.slice(0, 2)).map((h) => (
          <div className="hint" key={h.hint}>{h.hint}</div>
        ))}
        <Field label="PDF password">
          <div className="input-with-btn">
            <input type={show ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} required />
            <button type="button" className="icon-btn" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}><Icon name="eye" /></button>
          </div>
        </Field>
        {error && <div className="error">{error}</div>}
        <label className="check"><input type="checkbox" checked={keepOriginal} onChange={(e) => setKeepOriginal(e.target.checked)} /> Also keep the original locked PDF (for official/digital submissions)</label>
        <label className="check"><input type="checkbox" checked={rememberPassword} onChange={(e) => setRememberPassword(e.target.checked)} /> Remember the password in Kagaz (stored encrypted)</label>
        <p className="fine">The password is used only in this browser to open the file. It is sent to the server only if you choose to remember it.</p>
        <div className="row end">
          <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
          <button className="btn primary" disabled={!!progress || !password}>{progress ?? 'Unlock'}</button>
        </div>
      </form>
    </Overlay>
  );
}
