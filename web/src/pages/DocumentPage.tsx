import { useState } from 'react';
import { api, apiBlob, fileUrl } from '../api';
import { emptyUpload, toFormData, UploadFields, type UploadValue } from '../components/UploadFields';
import { UnlockPdf, type UnlockResult } from '../components/UnlockPdf';
import { copyText, Empty, Field, Icon, Loading, Overlay, toast, useAction, useLoad } from '../components/ui';
import { useCatalog } from '../lib/catalog';
import { bytes, expiryState, formatDate, formatMonth, formatTime } from '../lib/format';
import { printDocuments } from '../lib/print';
import { tray, useTray } from '../lib/tray';
import { go } from '../router';
import type { DocDetail, FileInfo, Kind, Layout, Version } from '../types';

export function DocumentPage({ id }: { id: string }) {
  const cat = useCatalog();
  const doc = useLoad(() => api<DocDetail>(`/documents/${id}`), [id]);
  const [uploading, setUploading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showNumber, setShowNumber] = useState(false);
  useTray();

  const [printProgress, setPrintProgress] = useState('');
  const [printNow, printing] = useAction(async (v: Version) => {
    try {
      await printDocuments([{ versionId: v.id, layout: cat.type(doc.data!.type_id)?.print_layout }], setPrintProgress);
    } finally {
      setPrintProgress('');
    }
  });
  const [remove] = useAction(async () => {
    if (!confirm(`Delete “${doc.data!.title}” and all its versions? This can’t be undone.`)) return;
    await api(`/documents/${id}`, { method: 'DELETE' });
    toast('Document deleted');
    go('/');
  });

  if (doc.error) return <main className="main"><Empty title="Document not found"><a className="btn" href="#/">Back to documents</a></Empty></main>;
  if (!doc.data) return <main className="main"><Loading /></main>;
  const d = doc.data;
  const type = cat.type(d.type_id);
  const [current, ...older] = d.versions;
  const inTray = current ? tray.has(current.id) : false;
  const expiry = expiryState(current?.expires_on);
  const trayItem = (v: Version) => ({ versionId: v.id, documentId: d.id, title: d.title, subtitle: `${cat.personName(d.person_id)}${v !== current ? `, ${versionWhen(v)}` : ''}`, layout: type?.print_layout ?? 'page' });

  return (
    <main className="main">
      <a className="back" href="#/"><Icon name="back" /> Documents</a>
      <div className="doc-head">
        <div>
          <h1>{d.title}</h1>
          <div className="meta">
            <span>{cat.personName(d.person_id)}</span>
            <span aria-hidden="true">·</span>
            <span>{type?.name}</span>
            {expiry && <span className={`status ${expiry.tone}`}>{expiry.text}</span>}
          </div>
        </div>
        <div className="row">
          {cat.canEdit && <button className="btn ghost" onClick={() => setEditing(true)}><Icon name="edit" /> Edit</button>}
          {current && current.files.length > 0 && (
            <>
              <button className={`btn ${inTray ? 'on' : ''}`} onClick={() => tray.toggle(trayItem(current))}>
                <Icon name={inTray ? 'check' : 'plus'} /> {inTray ? 'In print tray' : 'Add to tray'}
              </button>
              <button className="btn primary" onClick={() => printNow(current)} disabled={printing}>
                <Icon name="print" /> {printing ? printProgress || 'Preparing…' : 'Print'}
              </button>
            </>
          )}
        </div>
      </div>

      {!current ? (
        <div className="panel">
          <Empty title="No file yet"><p>Upload a photo or PDF of this document to view and print it.</p></Empty>
          {cat.canEdit && <UploadPanel docId={d.id} kind={type?.kind ?? 'other'} layout={type?.print_layout ?? 'page'} typeName={type?.name ?? ''} onDone={doc.reload} isFirst />}
        </div>
      ) : (
        <>
          <section className="panel" aria-labelledby="current-h">
            <div className="panel-head">
              <h2 id="current-h">{type?.kind === 'recurring' ? 'Latest' : 'Current copy'}</h2>
              {cat.canEdit && !uploading && (
                <button className="btn small" onClick={() => setUploading(true)}>
                  <Icon name="upload" /> {type?.kind === 'recurring' ? 'Add new bill' : 'Upload new version'}
                </button>
              )}
            </div>
            <dl className="facts">
              {d.number && (
                <div className="fact">
                  <dt>Number</dt>
                  <dd>
                    <span className="mono">{showNumber ? d.number : maskNumber(d.number)}</span>
                    <button className="icon-btn" onClick={() => setShowNumber(!showNumber)} aria-label={showNumber ? 'Hide number' : 'Show number'}><Icon name="eye" size={16} /></button>
                    <button className="icon-btn" onClick={() => copyText(d.number!)} aria-label="Copy number"><Icon name="copy" size={16} /></button>
                  </dd>
                </div>
              )}
              {current.period && <Fact label="Bill month" value={formatMonth(current.period)} />}
              {current.issued_on && <Fact label="Issued" value={formatDate(current.issued_on)} />}
              {current.expires_on && <Fact label="Valid until" value={formatDate(current.expires_on)} />}
              <Fact label="Added" value={`${formatTime(current.created_at)}${current.created_by_name ? ` by ${current.created_by_name}` : ''}`} />
            </dl>
            {current.notes && <p className="muted" style={{ marginBottom: 16 }}>{current.notes}</p>}
            {d.notes && <p className="muted" style={{ marginBottom: 16 }}>{d.notes}</p>}
            <FileGrid version={current} typeName={type?.name ?? ''} onChange={doc.reload} />
            {uploading && (
              <div style={{ marginTop: 20 }}>
                <UploadPanel docId={d.id} kind={type?.kind ?? 'other'} layout={type?.print_layout ?? 'page'} typeName={type?.name ?? ''} onDone={() => (setUploading(false), doc.reload())} onCancel={() => setUploading(false)} />
              </div>
            )}
          </section>

          {older.length > 0 && (
            <section className="panel" aria-labelledby="history-h">
              <div className="panel-head">
                <h2 id="history-h">History</h2>
                <span className="fine">{older.length} older {older.length === 1 ? 'version' : 'versions'}</span>
              </div>
              <div className="history">
                {older.map((v) => <HistoryItem key={v.id} version={v} typeName={type?.name ?? ''} onTray={() => tray.toggle(trayItem(v))} onChange={doc.reload} />)}
              </div>
            </section>
          )}
        </>
      )}

      {cat.canEdit && (
        <div className="row" style={{ marginTop: 24 }}>
          <button className="btn ghost danger" onClick={remove}><Icon name="trash" /> Delete document</button>
        </div>
      )}
      {editing && <EditDocument doc={d} onClose={() => setEditing(false)} onSaved={() => (setEditing(false), doc.reload())} />}
    </main>
  );
}

const versionWhen = (v: Version) => (v.period ? formatMonth(v.period) : v.issued_on ? `issued ${formatDate(v.issued_on)}` : `added ${formatTime(v.created_at)}`);
const maskNumber = (n: string) => n.replace(/[A-Za-z0-9](?=(?:[^A-Za-z0-9]*[A-Za-z0-9]){4})/g, '•');

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function UploadPanel({ docId, kind, layout, typeName, onDone, onCancel, isFirst }: { docId: string; kind: Kind; layout: Layout; typeName: string; onDone: () => void; onCancel?: () => void; isFirst?: boolean }) {
  const [value, setValue] = useState<UploadValue>(() => emptyUpload(kind));
  const [save, busy] = useAction(async () => {
    await api(`/documents/${docId}/versions`, { method: 'POST', body: toFormData(value) });
    toast(isFirst ? 'Saved' : kind === 'recurring' ? 'Bill added' : 'New version saved. The previous one is in History.');
    onDone();
  });
  return (
    <form className="stack" onSubmit={(e) => (e.preventDefault(), save())}>
      {!isFirst && kind !== 'recurring' && <div className="hint">The new upload becomes the current copy. The old one stays in History, so nothing is lost.</div>}
      <UploadFields value={value} onChange={setValue} kind={kind} layout={layout} typeName={typeName} />
      <div className="row end">
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
        <button className="btn primary" disabled={busy || value.files.length === 0}>{busy ? 'Uploading…' : 'Save'}</button>
      </div>
    </form>
  );
}

function FileGrid({ version, typeName, onChange }: { version: Version; typeName: string; onChange: () => void }) {
  const cat = useCatalog();
  const [unlocking, setUnlocking] = useState<{ file: File; info: FileInfo } | null>(null);
  const [startUnlock, loading] = useAction(async (info: FileInfo) => {
    const blob = await apiBlob(`/files/${info.id}`);
    setUnlocking({ file: new File([blob], info.name ?? 'document.pdf', { type: 'application/pdf' }), info });
  });
  const [revealPassword] = useAction(async () => {
    const { password } = await api(`/versions/${version.id}/pdf-password`);
    if (password) {
      copyText(password);
      toast(`PDF password: ${password} (copied)`);
    }
  });
  const [deleteFile] = useAction(async (f: FileInfo) => {
    if (!confirm(`Delete “${f.label || f.name}” from this version?`)) return;
    await api(`/files/${f.id}`, { method: 'DELETE' });
    onChange();
  });
  const savePassword = (password: string) =>
    api(`/versions/${version.id}`, { method: 'PATCH', body: { issued_on: version.issued_on, expires_on: version.expires_on, period: version.period, notes: version.notes, pdf_password: password } });
  const finishUnlock = async (r: UnlockResult) => {
    if (r.mode === 'remember') {
      await savePassword(r.password);
      setUnlocking(null);
      toast('Password saved. This PDF now prints automatically.');
      onChange();
      return;
    }
    const fd = new FormData();
    fd.append('labels', JSON.stringify(r.pages.map((_, i) => `Page ${i + 1}`)));
    r.pages.forEach((p) => fd.append('files', p, p.name));
    await api(`/versions/${version.id}/files`, { method: 'POST', body: fd });
    if (!r.keepOriginal) await api(`/files/${unlocking!.info.id}`, { method: 'DELETE' });
    if (r.rememberPassword) await savePassword(r.password);
    setUnlocking(null);
    toast('Unlocked. A printable copy is saved.');
    onChange();
  };

  return (
    <>
      <div className="files">
        {version.files.map((f) => (
          <div className="file" key={f.id}>
            {f.locked ? (
              <div className="thumb">
                <div className="locked-box">
                  <Icon name="lock" size={26} />
                  <span>Password protected</span>
                  {version.files.some((o) => !o.locked) ? (
                    <span className="fine">Kept as the original. Printing uses the unlocked copy.</span>
                  ) : version.hasPdfPassword ? (
                    <span className="fine">Password saved. Prints automatically.</span>
                  ) : cat.canEdit && <button className="btn small" onClick={() => startUnlock(f)} disabled={loading}><Icon name="unlock" /> Unlock to print</button>}
                </div>
              </div>
            ) : f.mime.startsWith('image/') ? (
              <a className="thumb" href={fileUrl(f.id)} target="_blank" rel="noopener"><img src={fileUrl(f.id)} alt={f.label ?? ''} loading="lazy" /></a>
            ) : (
              <a className="thumb" href={fileUrl(f.id)} target="_blank" rel="noopener"><Icon name="page" size={30} /></a>
            )}
            <div className="file-foot">
              <span className="name" title={f.name ?? ''}>{f.label || f.name} <span className="fine">{bytes(f.size)}</span></span>
              <span className="row" style={{ gap: 0, flexWrap: 'nowrap' }}>
                <a className="icon-btn" href={fileUrl(f.id, true)} aria-label={`Download ${f.label || f.name}`}><Icon name="download" /></a>
                {cat.canEdit && <button className="icon-btn" onClick={() => deleteFile(f)} aria-label={`Delete ${f.label || f.name}`}><Icon name="trash" /></button>}
              </span>
            </div>
          </div>
        ))}
      </div>
      {version.hasPdfPassword && (
        <button className="btn small ghost" style={{ marginTop: 12 }} onClick={revealPassword}><Icon name="lock" /> Show PDF password</button>
      )}
      {unlocking && <UnlockPdf file={unlocking.file} context={typeName} onCancel={() => setUnlocking(null)} onUnlocked={finishUnlock} />}
    </>
  );
}

function HistoryItem({ version, typeName, onTray, onChange }: { version: Version; typeName: string; onTray: () => void; onChange: () => void }) {
  const cat = useCatalog();
  const [open, setOpen] = useState(false);
  const inTray = tray.has(version.id);
  const [del] = useAction(async () => {
    if (!confirm('Delete this old version and its files?')) return;
    await api(`/versions/${version.id}`, { method: 'DELETE' });
    onChange();
  });
  const exp = version.expires_on ? `, valid until ${formatDate(version.expires_on)}` : '';
  return (
    <div>
      <div className="history-item">
        <div>
          <div className="when">{version.period ? formatMonth(version.period) : version.issued_on ? `Issued ${formatDate(version.issued_on)}` : `Added ${formatTime(version.created_at)}`}</div>
          <div className="fine">{version.files.length} file{version.files.length === 1 ? '' : 's'}{exp}</div>
        </div>
        <div className="row" style={{ gap: 4 }}>
          <button className="btn small ghost" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide' : 'View'}</button>
          <button className={`btn small ${inTray ? 'on' : 'ghost'}`} onClick={onTray} aria-label={inTray ? 'Remove from print tray' : 'Add to print tray'}><Icon name={inTray ? 'check' : 'print'} /></button>
          {cat.canEdit && <button className="btn small ghost danger" onClick={del} aria-label="Delete version"><Icon name="trash" /></button>}
        </div>
      </div>
      {open && <div style={{ paddingBottom: 16 }}><FileGrid version={version} typeName={typeName} onChange={onChange} /></div>}
    </div>
  );
}

function EditDocument({ doc, onClose, onSaved }: { doc: DocDetail; onClose: () => void; onSaved: () => void }) {
  const cat = useCatalog();
  const current = doc.versions[0];
  const [form, setForm] = useState({ title: doc.title, person_id: doc.person_id ?? '', type_id: doc.type_id, number: doc.number ?? '', notes: doc.notes ?? '' });
  const [dates, setDates] = useState({ issued_on: current?.issued_on ?? '', expires_on: current?.expires_on ?? '', period: current?.period ?? '' });
  const kind = cat.type(form.type_id)?.kind;
  const [save, busy] = useAction(async () => {
    await api(`/documents/${doc.id}`, { method: 'PATCH', body: { ...form, person_id: form.person_id || null } });
    if (current) await api(`/versions/${current.id}`, { method: 'PATCH', body: { ...dates, notes: current.notes } });
    toast('Saved');
    onSaved();
  });
  return (
    <Overlay title="Edit document" onClose={onClose}>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), save())}>
        <Field label="Title"><input type="text" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required /></Field>
        <div className="grid-2">
          <Field label="Whose is it?">
            <select value={form.person_id} onChange={(e) => setForm({ ...form, person_id: e.target.value })}>
              {cat.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              <option value="">{cat.sharedLabel} (shared)</option>
            </select>
          </Field>
          <Field label="Category">
            <select value={form.type_id} onChange={(e) => setForm({ ...form, type_id: e.target.value })}>
              {cat.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Number"><input type="text" value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} autoComplete="off" /></Field>
        {current && (kind === 'recurring' ? (
          <Field label="Bill month (current copy)"><input type="month" value={dates.period} onChange={(e) => setDates({ ...dates, period: e.target.value })} /></Field>
        ) : (
          <div className="grid-2">
            <Field label="Issued on (current copy)"><input type="date" value={dates.issued_on} onChange={(e) => setDates({ ...dates, issued_on: e.target.value })} /></Field>
            <Field label="Valid until"><input type="date" value={dates.expires_on} onChange={(e) => setDates({ ...dates, expires_on: e.target.value })} /></Field>
          </div>
        ))}
        <Field label="Notes"><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={3} placeholder="Where the original is kept, renewal steps…" /></Field>
        <div className="row end">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Overlay>
  );
}
