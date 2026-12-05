import { useState } from 'react';
import { Empty, Icon, useAction } from '../components/ui';
import { downloadPrintPdf, printDocuments } from '../lib/print';
import { tray, useTray } from '../lib/tray';

export function PrintTray() {
  const items = useTray();
  const request = () => items.map((i) => ({ versionId: i.versionId, layout: i.layout, copies: i.copies }));
  const [progress, setProgress] = useState('');
  const withProgress = (fn: typeof printDocuments) => async () => {
    try {
      await fn(request(), setProgress);
    } finally {
      setProgress('');
    }
  };
  const [print, printing] = useAction(withProgress(printDocuments));
  const [download, downloading] = useAction(withProgress(downloadPrintPdf));
  const sheets = items.reduce((n, i) => n + i.copies, 0);

  return (
    <main className="main narrow">
      <div className="page-head">
        <div>
          <h1>Print tray</h1>
          <p className="sub">Everything here prints together as one job.</p>
        </div>
        {items.length > 0 && <button className="btn ghost" onClick={() => tray.clear()}>Clear</button>}
      </div>

      {items.length === 0 ? (
        <div className="panel">
          <Empty title="Nothing to print yet">
            <p>Tap the printer button on any document to add it here. Mix and match, for example Dad’s Aadhaar and PAN plus the latest electricity bill.</p>
            <a className="btn" href="#/">Browse documents</a>
          </Empty>
        </div>
      ) : (
        <>
          <section className="panel" aria-label="Documents to print">
            {items.map((i) => (
              <div className="tray-item" key={i.versionId}>
                <div>
                  <a href={`#/doc/${i.documentId}`} style={{ color: 'inherit', textDecoration: 'none' }}><strong>{i.title}</strong></a>
                  <div className="fine">{i.subtitle}</div>
                </div>
                <button className="icon-btn" onClick={() => tray.remove(i.versionId)} aria-label={`Remove ${i.title}`}><Icon name="x" /></button>
                <div className="tray-controls">
                  <div className="segmented" role="group" aria-label="Layout">
                    <button aria-pressed={i.layout === 'card'} onClick={() => tray.update(i.versionId, { layout: 'card' })}><Icon name="card" /> ID card size</button>
                    <button aria-pressed={i.layout === 'page'} onClick={() => tray.update(i.versionId, { layout: 'page' })}><Icon name="page" /> Full page</button>
                  </div>
                  <div className="stepper" role="group" aria-label="Copies">
                    <button onClick={() => tray.update(i.versionId, { copies: Math.max(1, i.copies - 1) })} aria-label="Fewer copies" disabled={i.copies <= 1}><Icon name="minus" /></button>
                    <span aria-live="polite">{i.copies} {i.copies === 1 ? 'copy' : 'copies'}</span>
                    <button onClick={() => tray.update(i.versionId, { copies: Math.min(20, i.copies + 1) })} aria-label="More copies"><Icon name="plus" /></button>
                  </div>
                </div>
              </div>
            ))}
          </section>

          <div className="print-bar">
            <span className="muted num">{items.length} document{items.length === 1 ? '' : 's'}, {sheets} {sheets === 1 ? 'copy' : 'copies'}</span>
            <div className="row">
              <button className="btn" onClick={download} disabled={downloading}><Icon name="download" /> {downloading ? progress || 'Preparing…' : 'Save PDF'}</button>
              <button className="btn primary" onClick={print} disabled={printing}><Icon name="print" /> {printing ? progress || 'Preparing…' : 'Print'}</button>
            </div>
          </div>

          <section className="panel" style={{ marginTop: 24 }} aria-labelledby="tips-h">
            <h2 id="tips-h" style={{ marginBottom: 14 }}>Printing tips</h2>
            <div className="tips">
              <div className="tip">
                <h3><Icon name="card" /> ID cards at real size</h3>
                <p>“ID card size” puts front and back on one page, exactly as big as the card, like a photocopy. In the print dialog choose <strong>Actual size</strong> or <strong>100%</strong>, not “Fit to page”.</p>
              </div>
              <div className="tip">
                <h3><Icon name="print" /> From a phone</h3>
                <p>The PDF opens in your phone’s viewer. On iPhone tap Share, then Print (AirPrint). On Android tap ⋮, then Print. Any Wi‑Fi printer on your network shows up.</p>
              </div>
              <div className="tip">
                <h3><Icon name="page" /> From a PC or Mac</h3>
                <p>The system print dialog opens directly, with your USB and network printers. Or use Save PDF and take it to a print shop.</p>
              </div>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
