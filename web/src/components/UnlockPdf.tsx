import { useState } from 'react';
import { Field, Icon, Overlay } from './ui';
import { PASSWORD_HINTS, unlockPdf, WrongPasswordError } from '../lib/prepare';

export type UnlockMode = 'copy' | 'remember';

export interface UnlockResult {
  mode: UnlockMode;
  /** Printable page images (mode "copy" only). */
  pages: File[];
  password: string;
  keepOriginal: boolean;
  rememberPassword: boolean;
}

/**
 * Unlock a password-protected PDF in the browser (pdf.js). Two ways to make it print quickly:
 *  - copy: save printable pages now (optionally keep the locked original and the password)
 *  - remember: keep the PDF locked, store its password encrypted; printing opens it automatically
 * The password is checked here first, so a typo is caught before anything is saved.
 */
export function UnlockPdf({ file, onCancel, onUnlocked, context = '' }: { file: File; onCancel: () => void; onUnlocked: (r: UnlockResult) => void | Promise<void>; context?: string }) {
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [mode, setMode] = useState<UnlockMode>('copy');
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
      const pages = await unlockPdf(file, password, (n, total) => setProgress(mode === 'copy' ? `Preparing page ${n} of ${total}…` : 'Checking…'), mode === 'remember' ? 1 : undefined);
      setProgress('Saving…');
      await onUnlocked(mode === 'copy' ? { mode, pages, password, keepOriginal, rememberPassword } : { mode, pages: [], password, keepOriginal: true, rememberPassword: true });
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
          <Icon name="lock" size={15} /> <strong>{file.name}</strong> is password protected. Enter it once and Kagaz takes care of it from then on.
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

        <div className="choice" role="radiogroup" aria-label="How to keep it">
          <label className={`choice-item ${mode === 'copy' ? 'on' : ''}`}>
            <input type="radio" name="unlock-mode" checked={mode === 'copy'} onChange={() => setMode('copy')} />
            <span>
              <strong>Save an unlocked copy</strong>
              <span className="fine">Printable pages are saved now. Fastest to print and view.</span>
            </span>
          </label>
          <label className={`choice-item ${mode === 'remember' ? 'on' : ''}`}>
            <input type="radio" name="unlock-mode" checked={mode === 'remember'} onChange={() => setMode('remember')} />
            <span>
              <strong>Keep it locked, remember the password</strong>
              <span className="fine">The original file stays as it is. Kagaz opens it with the saved password whenever you print.</span>
            </span>
          </label>
        </div>

        {mode === 'copy' && (
          <>
            <label className="check"><input type="checkbox" checked={keepOriginal} onChange={(e) => setKeepOriginal(e.target.checked)} /> Also keep the original locked PDF (for official/digital submissions)</label>
            <label className="check"><input type="checkbox" checked={rememberPassword} onChange={(e) => setRememberPassword(e.target.checked)} /> Remember the password (stored encrypted)</label>
          </>
        )}
        <p className="fine">The PDF is opened only in this browser. A remembered password is stored encrypted, and every time someone views it is logged.</p>
        <div className="row end">
          <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
          <button className="btn primary" disabled={!!progress || !password}>{progress ?? (mode === 'copy' ? 'Unlock and save' : 'Check and remember')}</button>
        </div>
      </form>
    </Overlay>
  );
}
