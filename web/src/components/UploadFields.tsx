import { useRef, useState } from 'react';
import { prepare, preparedFromImage, type Prepared } from '../lib/prepare';
import type { Kind, Layout } from '../types';
import { Field, Icon, toastError } from './ui';
import { UnlockPdf } from './UnlockPdf';

export interface UploadValue {
  files: Prepared[];
  issued_on: string;
  expires_on: string;
  period: string;
  notes: string;
  pdf_password: string;
}

export const emptyUpload = (kind: Kind): UploadValue => ({
  files: [],
  issued_on: '',
  expires_on: '',
  period: kind === 'recurring' ? new Date().toISOString().slice(0, 7) : '',
  notes: '',
  pdf_password: '',
});

export function toFormData(v: UploadValue): FormData {
  const fd = new FormData();
  for (const k of ['issued_on', 'expires_on', 'period', 'notes', 'pdf_password'] as const) if (v[k]) fd.append(k, v[k]);
  fd.append('labels', JSON.stringify(v.files.map((f) => f.label || null)));
  v.files.forEach((f) => fd.append('files', f.file, f.file.name));
  return fd;
}

function defaultLabel(index: number, layout: Layout) {
  if (layout === 'card') return index === 0 ? 'Front' : index === 1 ? 'Back' : `Side ${index + 1}`;
  return `Page ${index + 1}`;
}

/** Pick or photograph files, unlock protected PDFs, and fill in the dates that matter for this kind of document. */
export function UploadFields({ value, onChange, kind, layout, typeName }: { value: UploadValue; onChange: (v: UploadValue) => void; kind: Kind; layout: Layout; typeName: string }) {
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [unlocking, setUnlocking] = useState<Prepared | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const latest = useRef(value);
  latest.current = value;
  const update = (patch: Partial<UploadValue>) => onChange({ ...latest.current, ...patch });

  const add = async (list: FileList | File[] | null) => {
    if (!list?.length) return;
    setBusy(true);
    const before = latest.current.files.length;
    const next = [...latest.current.files];
    for (const f of Array.from(list)) {
      try {
        const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
        next.push(await prepare(f, isPdf ? 'PDF' : defaultLabel(next.length, layout)));
      } catch (e) {
        toastError(e);
      }
    }
    setBusy(false);
    update({ files: next });
    const locked = next.slice(before).find((f) => f.kind === 'locked-pdf');
    if (locked) setUnlocking(locked);
  };

  const remove = (key: string) => update({ files: latest.current.files.filter((f) => f.key !== key) });
  const relabel = (key: string, label: string) => update({ files: latest.current.files.map((f) => (f.key === key ? { ...f, label } : f)) });
  const moveUp = (i: number) => {
    const files = [...latest.current.files];
    [files[i - 1], files[i]] = [files[i], files[i - 1]];
    update({ files });
  };

  const lockedLeft = value.files.filter((f) => f.kind === 'locked-pdf').length;

  return (
    <div className="stack">
      <div
        className={`dropzone ${over ? 'over' : ''}`}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => (e.preventDefault(), setOver(false), add(e.dataTransfer.files))}
      >
        <span>{layout === 'card' ? 'Add the front and back of the card.' : 'Add photos or PDF pages.'} JPEG, PNG or PDF.</span>
        <div className="row" style={{ justifyContent: 'center' }}>
          <button type="button" className="btn" onClick={() => cameraRef.current?.click()} disabled={busy}><Icon name="camera" /> Take photo</button>
          <button type="button" className="btn" onClick={() => pickRef.current?.click()} disabled={busy}><Icon name="upload" /> Choose files</button>
        </div>
        {busy && <span className="fine">Preparing…</span>}
        <input ref={cameraRef} className="visually-hidden" type="file" accept="image/*" capture="environment" onChange={(e) => (add(e.target.files), (e.target.value = ''))} tabIndex={-1} />
        <input ref={pickRef} className="visually-hidden" type="file" accept="image/*,application/pdf,.pdf" multiple onChange={(e) => (add(e.target.files), (e.target.value = ''))} tabIndex={-1} />
      </div>

      {value.files.length > 0 && (
        <div className="picked">
          {value.files.map((f, i) => (
            <div className="picked-item" key={f.key}>
              <div className="mini">
                {f.previewUrl ? <img src={f.previewUrl} alt="" /> : <Icon name={f.kind === 'locked-pdf' || f.kind === 'remembered-pdf' ? 'lock' : 'page'} size={20} />}
              </div>
              <div className="grow">
                <input type="text" value={f.label} onChange={(e) => relabel(f.key, e.target.value)} aria-label="Label" maxLength={40} />
                <span className="fname">
                  {f.kind === 'locked-pdf' ? 'Password protected, can’t be printed until unlocked' : f.kind === 'remembered-pdf' ? 'Locked, password saved: prints automatically' : f.file.name}
                </span>
              </div>
              {f.kind === 'locked-pdf' && (
                <button type="button" className="btn small" onClick={() => setUnlocking(f)}><Icon name="unlock" /> Unlock</button>
              )}
              {i > 0 && <button type="button" className="icon-btn" onClick={() => moveUp(i)} aria-label="Move up" title="Move up"><Icon name="back" size={16} /></button>}
              <button type="button" className="icon-btn" onClick={() => remove(f.key)} aria-label={`Remove ${f.label}`}><Icon name="x" /></button>
            </div>
          ))}
        </div>
      )}
      {lockedLeft > 0 && <div className="hint">Locked PDFs are kept safely, but they’re left out of print jobs until you unlock them.</div>}

      {kind === 'recurring' ? (
        <Field label="Bill month">
          <input type="month" value={value.period} onChange={(e) => update({ period: e.target.value })} />
        </Field>
      ) : (
        <div className="grid-2">
          <Field label="Issued on"><input type="date" value={value.issued_on} onChange={(e) => update({ issued_on: e.target.value })} /></Field>
          <Field label="Valid until" hint={kind === 'identity' ? 'Kagaz reminds you before it expires.' : undefined}>
            <input type="date" value={value.expires_on} onChange={(e) => update({ expires_on: e.target.value })} />
          </Field>
        </div>
      )}
      <Field label="Notes (optional)">
        <textarea value={value.notes} onChange={(e) => update({ notes: e.target.value })} placeholder={kind === 'recurring' ? 'Amount, paid on…' : 'Where the original is kept…'} rows={2} />
      </Field>

      {unlocking && (
        <UnlockPdf
          file={unlocking.file}
          context={typeName}
          onCancel={() => setUnlocking(null)}
          onUnlocked={({ mode, pages, password, keepOriginal, rememberPassword }) => {
            const files = latest.current.files;
            const at = files.findIndex((f) => f.key === unlocking.key);
            if (mode === 'remember') {
              update({
                files: files.map((f) => (f.key === unlocking.key ? { ...f, kind: 'remembered-pdf' as const } : f)),
                pdf_password: password,
              });
              setUnlocking(null);
              return;
            }
            const base = unlocking.label && !/^(page|side|front|back)\b/i.test(unlocking.label) ? unlocking.label : '';
            const unlocked = pages.map((p, n) => preparedFromImage(p, base ? `${base} p${n + 1}` : `Page ${n + 1}`));
            const original = keepOriginal ? [{ ...unlocking, label: 'Original (locked PDF)' }] : [];
            update({
              files: [...files.slice(0, at), ...unlocked, ...original, ...files.slice(at + 1)],
              pdf_password: rememberPassword ? password : latest.current.pdf_password,
            });
            setUnlocking(null);
          }}
        />
      )}
    </div>
  );
}
