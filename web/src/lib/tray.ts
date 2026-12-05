import { useSyncExternalStore } from 'react';
import type { Layout } from '../types';

/** The print tray: what you've picked to print, kept on this device only. */
export interface TrayItem { versionId: string; documentId: string; title: string; subtitle: string; layout: Layout; copies: number }

const KEY = 'kagaz.tray.v1';
let items: TrayItem[] = load();
const listeners = new Set<() => void>();

function load(): TrayItem[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]');
  } catch {
    return [];
  }
}
function save(next: TrayItem[]) {
  items = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {}
  listeners.forEach((l) => l());
}

export const tray = {
  get: () => items,
  has: (versionId: string) => items.some((i) => i.versionId === versionId),
  add: (item: Omit<TrayItem, 'copies'> & { copies?: number }) => {
    if (!tray.has(item.versionId)) save([...items, { copies: 1, ...item }]);
  },
  toggle: (item: Omit<TrayItem, 'copies'>) => (tray.has(item.versionId) ? tray.remove(item.versionId) : tray.add(item)),
  update: (versionId: string, patch: Partial<TrayItem>) => save(items.map((i) => (i.versionId === versionId ? { ...i, ...patch } : i))),
  remove: (versionId: string) => save(items.filter((i) => i.versionId !== versionId)),
  clear: () => save([]),
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

export const useTray = () => useSyncExternalStore(tray.subscribe, tray.get);
