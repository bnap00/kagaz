import { useState } from 'react';
import { copyText, Icon } from './ui';

/** Shown once after signup / reset. Codes are the self-service way back in if a password is forgotten. */
export function RecoveryCodes({ codes, email, familyName, onDone }: { codes: string[]; email?: string; familyName: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <div className="recovery">
      <div className="callout">
        <Icon name="shield" size={22} />
        <div>
          <strong>Save your recovery codes</strong>
          <p>If you ever forget your password, any one of these codes lets you set a new one. Each code works once. Print this page and keep it with your physical documents, or save it in a password manager.</p>
        </div>
      </div>
      <div className="print-sheet">
        <h3 className="print-only">Kagaz recovery codes: {familyName}</h3>
        {email && <p className="print-only">Account: {email}</p>}
        <ol className="codes">
          {codes.map((c) => (
            <li key={c}><code>{c}</code></li>
          ))}
        </ol>
        <p className="print-only">Generated {new Date().toLocaleDateString()}. Each code can be used once.</p>
      </div>
      <div className="row no-print">
        <button className="btn" onClick={() => window.print()}><Icon name="print" /> Print</button>
        <button className="btn" onClick={() => copyText(codes.join('\n'))}>Copy</button>
      </div>
      <label className="check no-print">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I have saved these codes somewhere safe
      </label>
      <button className="btn primary block no-print" disabled={!saved} onClick={onDone}>Continue</button>
    </div>
  );
}
