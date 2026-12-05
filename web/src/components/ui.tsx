import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Camera, CaretLeft, Check, Copy, ClockCounterClockwise, DownloadSimple, Eye, File, FileText, FolderSimple, GearSix,
  IdentificationCard, Key, LinkSimple, LockSimple, LockSimpleOpen, MagnifyingGlass, Minus, PencilSimple, Plus, Printer,
  Robot, ShieldCheck, Trash, UploadSimple, User, WarningCircle, X,
} from '@phosphor-icons/react';

// ---- Toasts -------------------------------------------------------------------------
type Toast = { id: number; text: string; tone: 'ok' | 'bad' };
let toastId = 0;
export const toast = (text: string, tone: 'ok' | 'bad' = 'ok') =>
  window.dispatchEvent(new CustomEvent('kagaz:toast', { detail: { id: ++toastId, text, tone } }));
export const toastError = (e: unknown) => toast((e as Error)?.message ?? 'Something went wrong', 'bad');

export function Toasts() {
  const [list, setList] = useState<Toast[]>([]);
  useEffect(() => {
    const on = (e: Event) => {
      const t = (e as CustomEvent<Toast>).detail;
      setList((l) => [...l, t]);
      setTimeout(() => setList((l) => l.filter((x) => x.id !== t.id)), 4500);
    };
    window.addEventListener('kagaz:toast', on);
    return () => window.removeEventListener('kagaz:toast', on);
  }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`}>{t.text}</div>
      ))}
    </div>
  );
}

// ---- Data loading ---------------------------------------------------------------------
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<Error | null>(null);
  const reload = useCallback(() => {
    fn().then(
      (d) => (setData(d), setError(null)),
      (e) => setError(e),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(reload, [reload]);
  return { data, error, reload, setData };
}

/** Wraps an async action with a busy flag and error toast. */
export function useAction<A extends unknown[]>(fn: (...args: A) => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const run = async (...args: A) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn(...args);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return [run, busy] as const;
}

// ---- Small building blocks ---------------------------------------------------------------
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Overlay({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', on);
    document.body.classList.add('no-scroll');
    return () => {
      window.removeEventListener('keydown', on);
      document.body.classList.remove('no-scroll');
    };
  }, [onClose]);
  // Portal to <body> so the sheet sits above everything; stop submit/key events so a form inside the
  // sheet never triggers a form on the page behind it (React events bubble through portals).
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()} onSubmit={(e) => e.stopPropagation()}>
      <div className={`sheet ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Loading() {
  return <div className="loading" aria-label="Loading"><span /><span /><span /></div>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name="folder" size={36} weight="regular" />
      <h3>{title}</h3>
      {children}
    </div>
  );
}

const ICONS = {
  doc: FileText,
  plus: Plus,
  x: X,
  print: Printer,
  lock: LockSimple,
  unlock: LockSimpleOpen,
  search: MagnifyingGlass,
  settings: GearSix,
  camera: Camera,
  upload: UploadSimple,
  download: DownloadSimple,
  trash: Trash,
  check: Check,
  back: CaretLeft,
  eye: Eye,
  edit: PencilSimple,
  card: IdentificationCard,
  page: File,
  user: User,
  history: ClockCounterClockwise,
  alert: WarningCircle,
  link: LinkSimple,
  shield: ShieldCheck,
  folder: FolderSimple,
  minus: Minus,
  copy: Copy,
  key: Key,
  robot: Robot,
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 18, weight = 'regular' }: { name: IconName; size?: number; weight?: 'regular' | 'bold' | 'fill' }) {
  const C = ICONS[name];
  return <C size={size} weight={weight} aria-hidden="true" />;
}

export function copyText(text: string) {
  navigator.clipboard?.writeText(text).then(
    () => toast('Copied'),
    () => toast('Copy failed: select and copy the text instead', 'bad'),
  );
}
