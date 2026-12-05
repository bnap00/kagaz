import { useEffect } from 'react';
import { api } from './api';
import { Icon, Loading, Toasts, useLoad } from './components/ui';
import { CatalogProvider } from './lib/catalog';
import { useTray } from './lib/tray';
import { useRoute } from './router';
import type { Status } from './types';
import { Login, Setup, TokenPage } from './pages/Auth';
import { Library } from './pages/Library';
import { DocumentPage } from './pages/DocumentPage';
import { NewDocument } from './pages/NewDocument';
import { PrintTray } from './pages/PrintTray';
import { Settings } from './pages/Settings';
import { TwoFactor } from './pages/TwoFactor';

export function App() {
  const route = useRoute();
  const status = useLoad(() => api<Status>('/status'));

  useEffect(() => {
    const on = () => status.reload();
    window.addEventListener('kagaz:signed-out', on);
    return () => window.removeEventListener('kagaz:signed-out', on);
  }, [status.reload]);

  useEffect(() => {
    document.title = status.data?.vaultName ? `${status.data.vaultName} · Kagaz` : 'Kagaz';
  }, [status.data?.vaultName]);

  if (status.error) {
    return (
      <div className="auth">
        <div className="auth-card empty">
          <h3>Can’t reach the Kagaz server</h3>
          <p>{status.error.message}</p>
          <button className="btn" onClick={status.reload}>Try again</button>
        </div>
      </div>
    );
  }
  if (!status.data) return <Loading />;
  const s = status.data;

  let screen;
  if ((route[0] === 'invite' || route[0] === 'reset') && route[1]) {
    screen = <TokenPage token={route[1]} onDone={status.reload} />;
  } else if (s.setupRequired) {
    screen = <Setup onDone={status.reload} />;
  } else if (!s.user) {
    screen = <Login vaultName={s.vaultName} onDone={status.reload} />;
  } else {
    screen = (
      <CatalogProvider status={{ ...s, user: s.user }} onReloadStatus={status.reload}>
        <Shell route={route} vaultName={s.vaultName} />
      </CatalogProvider>
    );
  }
  return (
    <>
      {screen}
      <Toasts />
    </>
  );
}

function Shell({ route, vaultName }: { route: string[]; vaultName: string }) {
  const tray = useTray();
  const section = route[0] ?? '';
  const current = (name: string) => (section === name || (name === '' && (section === 'doc' || section === 'new')) ? 'page' : undefined);
  const links = [
    { href: '#/', name: '', label: 'Documents', icon: 'folder' as const },
    { href: '#/2fa', name: '2fa', label: '2FA codes', icon: 'shield' as const },
    { href: '#/print', name: 'print', label: 'Print', icon: 'print' as const, count: tray.length },
    { href: '#/settings', name: 'settings', label: 'Settings', icon: 'settings' as const },
  ];

  let page;
  if (section === 'doc' && route[1]) page = <DocumentPage id={route[1]} key={route[1]} />;
  else if (section === 'new') page = <NewDocument presetPerson={route[1]} />;
  else if (section === 'print') page = <PrintTray />;
  else if (section === '2fa') page = <TwoFactor />;
  else if (section === 'settings') page = <Settings tab={route[1] ?? 'account'} />;
  else page = <Library />;

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#/">
          <img src="/icon.svg" alt="" />
          <span>{vaultName}</span>
        </a>
        <nav className="nav" aria-label="Main">
          {links.map((l) => (
            <a key={l.name} href={l.href} aria-current={current(l.name)}>
              <Icon name={l.icon} /> {l.label}
              {!!l.count && <span className="badge-count">{l.count}</span>}
            </a>
          ))}
        </nav>
      </header>
      {page}
      <nav className="tabbar" aria-label="Main">
        {links.map((l) => (
          <a key={l.name} href={l.href} aria-current={current(l.name)}>
            <Icon name={l.icon} size={22} weight={current(l.name) ? 'fill' : 'regular'} />
            {l.label}
            {!!l.count && <span className="badge-count">{l.count}</span>}
          </a>
        ))}
      </nav>
    </>
  );
}
