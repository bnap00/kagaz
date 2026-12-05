import { useMemo, useState } from 'react';
import { api } from '../api';
import { DocThumb } from '../components/DocThumb';
import { Empty, Icon, Loading, useLoad } from '../components/ui';
import { useCatalog } from '../lib/catalog';
import { expiryState, formatDate, formatMonth } from '../lib/format';
import { tray, useTray } from '../lib/tray';
import type { DocSummary } from '../types';

export function Library() {
  const cat = useCatalog();
  const docs = useLoad(() => api<DocSummary[]>('/documents'));
  const [query, setQuery] = useState('');
  const [person, setPerson] = useState<string | null>(null);
  useTray();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (docs.data ?? []).filter((d) => {
      if (d.archived) return false;
      if (person && (d.person_id ?? 'household') !== person) return false;
      if (!q) return true;
      const hay = `${d.title} ${cat.type(d.type_id)?.name ?? ''} ${cat.personName(d.person_id)}`.toLowerCase();
      return q.split(/\s+/).every((w) => hay.includes(w));
    });
  }, [docs.data, query, person, cat]);

  if (!docs.data) return <main className="main"><Loading /></main>;

  const attention = docs.data
    .filter((d) => !d.archived && d.current?.expires_on)
    .map((d) => ({ d, state: expiryState(d.current!.expires_on)! }))
    .filter((x) => x.state.tone !== 'ok')
    .sort((a, b) => (a.d.current!.expires_on! < b.d.current!.expires_on! ? -1 : 1));

  const groups = [
    ...cat.people.map((p) => ({ id: p.id, name: p.name, relation: p.relation })),
    { id: 'household', name: 'Household', relation: 'Bills, property and shared papers' },
  ]
    .map((g) => ({ ...g, docs: filtered.filter((d) => (d.person_id ?? 'household') === g.id) }))
    .filter((g) => g.docs.length > 0);

  const hasPeopleWithDocs = new Set(docs.data.map((d) => d.person_id ?? 'household'));

  return (
    <main className="main">
      <div className="page-head">
        <div>
          <h1>Documents</h1>
          <p className="sub">{docs.data.length === 0 ? 'Nothing here yet.' : `${docs.data.length} document${docs.data.length === 1 ? '' : 's'} across ${hasPeopleWithDocs.size} ${hasPeopleWithDocs.size === 1 ? 'person' : 'people'}`}</p>
        </div>
        {cat.canEdit && (
          <a className="btn primary" href={`#/new${person && person !== 'household' ? `/${person}` : ''}`}>
            <Icon name="plus" weight="bold" /> Add document
          </a>
        )}
      </div>

      {docs.data.length === 0 ? (
        <Empty title="Add your family’s first document">
          <p>Start with something you print often, like an Aadhaar card or this month’s electricity bill. Take a photo or pick a PDF.</p>
          {cat.canEdit && <a className="btn primary" href="#/new"><Icon name="plus" weight="bold" /> Add document</a>}
        </Empty>
      ) : (
        <>
          <div className="searchbar">
            <Icon name="search" size={20} />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search: dad passport, electricity, PAN…" aria-label="Search documents" />
          </div>
          <div className="chips" role="group" aria-label="Filter by person">
            <button className="chip" aria-pressed={person === null} onClick={() => setPerson(null)}>Everyone</button>
            {cat.people.filter((p) => hasPeopleWithDocs.has(p.id)).map((p) => (
              <button key={p.id} className="chip" aria-pressed={person === p.id} onClick={() => setPerson(person === p.id ? null : p.id)}>{p.name}</button>
            ))}
            {hasPeopleWithDocs.has('household') && (
              <button className="chip" aria-pressed={person === 'household'} onClick={() => setPerson(person === 'household' ? null : 'household')}>Household</button>
            )}
          </div>

          {attention.length > 0 && !query && !person && (
            <section className="attention" aria-labelledby="attention-h">
              <div className="group-head"><h2 id="attention-h">Needs attention</h2></div>
              <div className="attention-list">
                {attention.slice(0, 5).map(({ d, state }) => (
                  <a key={d.id} className="attention-item" href={`#/doc/${d.id}`}>
                    <span>
                      <strong>{d.title}</strong>
                      <span className="fine"> {cat.personName(d.person_id)}</span>
                    </span>
                    <span className={`status ${state.tone}`}>{state.text}</span>
                  </a>
                ))}
              </div>
            </section>
          )}

          {groups.length === 0 && <Empty title="No matches"><p>Try a different word, or clear the person filter.</p></Empty>}
          {groups.map((g) => (
            <section className="group" key={g.id} aria-label={g.name}>
              <div className="group-head">
                <h2>{g.name}</h2>
                <span className="fine">{g.docs.length}</span>
              </div>
              <div className="tiles">
                {g.docs.map((d) => <Tile key={d.id} doc={d} />)}
              </div>
            </section>
          ))}
        </>
      )}
    </main>
  );
}

function Tile({ doc }: { doc: DocSummary }) {
  const cat = useCatalog();
  const type = cat.type(doc.type_id);
  const cur = doc.current;
  const inTray = cur ? tray.has(cur.id) : false;
  const expiry = expiryState(cur?.expires_on);
  const meta = !cur
    ? 'No file yet'
    : cur.period
      ? formatMonth(cur.period)
      : expiry && expiry.tone === 'ok'
        ? `Valid till ${formatDate(cur.expires_on)}`
        : type?.name ?? '';

  return (
    <a className="tile" href={`#/doc/${doc.id}`}>
      <DocThumb files={cur?.files ?? []} layout={type?.print_layout} />
      <div className="tile-body">
        <span className="tile-title">{doc.title}</span>
        <span className="tile-meta">{meta}</span>
        {expiry && expiry.tone !== 'ok' && <span className={`status ${expiry.tone}`}>{expiry.text}</span>}
      </div>
      {cur && cur.files.length > 0 && (
        <button
          className="tile-print"
          aria-pressed={inTray}
          aria-label={inTray ? `Remove ${doc.title} from print tray` : `Add ${doc.title} to print tray`}
          title={inTray ? 'In print tray' : 'Add to print tray'}
          onClick={(e) => {
            e.preventDefault();
            tray.toggle({ versionId: cur.id, documentId: doc.id, title: doc.title, subtitle: cat.personName(doc.person_id), layout: type?.print_layout ?? 'page' });
          }}
        >
          <Icon name={inTray ? 'check' : 'print'} weight={inTray ? 'bold' : 'regular'} />
        </button>
      )}
    </a>
  );
}
