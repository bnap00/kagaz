import { useMemo, useState } from 'react';
import { api } from '../api';
import { emptyUpload, toFormData, UploadFields, type UploadValue } from '../components/UploadFields';
import { Field, Icon, toast, useAction } from '../components/ui';
import { useCatalog } from '../lib/catalog';
import { go } from '../router';

export function NewDocument({ presetPerson }: { presetPerson?: string }) {
  const cat = useCatalog();
  const [personId, setPersonId] = useState(presetPerson ?? cat.people[0]?.id ?? '');
  const [typeId, setTypeId] = useState(cat.types[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [number, setNumber] = useState('');
  const type = cat.type(typeId);
  const [upload, setUpload] = useState<UploadValue>(() => emptyUpload(type?.kind ?? 'other'));

  const suggested = useMemo(() => {
    if (!type) return '';
    if (type.kind === 'recurring' || !personId) return type.name;
    return `${cat.personName(personId)}’s ${type.name}`;
  }, [type, personId, cat]);
  const effectiveTitle = titleTouched ? title : suggested;

  const changeType = (id: string) => {
    setTypeId(id);
    const t = cat.type(id);
    if (t?.kind === 'recurring' && personId) setPersonId('');
    setUpload((u) => ({ ...emptyUpload(t?.kind ?? 'other'), files: u.files, notes: u.notes }));
  };

  const [save, busy] = useAction(async () => {
    const { id } = await api('/documents', { method: 'POST', body: { person_id: personId || null, type_id: typeId, title: effectiveTitle, number } });
    if (upload.files.length) await api(`/documents/${id}/versions`, { method: 'POST', body: toFormData(upload) });
    toast('Document saved');
    go(`/doc/${id}`);
  });

  return (
    <main className="main narrow">
      <a className="back" href="#/"><Icon name="back" /> Documents</a>
      <div className="page-head"><h1>Add a document</h1></div>
      <form className="stack" onSubmit={(e) => (e.preventDefault(), save())}>
        <div className="panel stack">
          <div className="grid-2">
            <Field label="Whose is it?">
              <select value={personId} onChange={(e) => setPersonId(e.target.value)}>
                {cat.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                <option value="">{cat.sharedLabel} (shared)</option>
              </select>
            </Field>
            <Field label="Category">
              <select value={typeId} onChange={(e) => changeType(e.target.value)}>
                {cat.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Title">
            <input type="text" value={effectiveTitle} onChange={(e) => (setTitle(e.target.value), setTitleTouched(true))} required maxLength={120} />
          </Field>
          <Field label={type?.kind === 'recurring' ? 'Consumer / account number (optional)' : 'Document number (optional)'} hint="Stored encrypted. Handy when filling forms.">
            <input type="text" value={number} onChange={(e) => setNumber(e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
        </div>
        <div className="panel">
          <div className="panel-head"><h2>Files</h2></div>
          <UploadFields value={upload} onChange={setUpload} kind={type?.kind ?? 'other'} layout={type?.print_layout ?? 'page'} typeName={type?.name ?? ''} />
        </div>
        <div className="row end">
          <a className="btn ghost" href="#/">Cancel</a>
          <button className="btn primary" disabled={busy || !typeId}>{busy ? 'Saving…' : 'Save document'}</button>
        </div>
      </form>
    </main>
  );
}
