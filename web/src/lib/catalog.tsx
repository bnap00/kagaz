import { createContext, useContext, type ReactNode } from 'react';
import { api } from '../api';
import { useLoad } from '../components/ui';
import type { DocType, Person, Status, User } from '../types';

interface Catalog {
  user: User;
  vaultName: string;
  sharedLabel: string;
  vaultKind: Status['vaultKind'];
  people: Person[];
  types: DocType[];
  reload: () => void;
  canEdit: boolean;
  isAdmin: boolean;
  /** Server switches: AI-assistant access, and whether backups may include other members' private 2FA codes. */
  mcpEnabled: boolean;
  backupPrivateTwofa: boolean;
  personName: (id: string | null) => string;
  type: (id: string) => DocType | undefined;
}

const Ctx = createContext<Catalog | null>(null);

/** People and categories are small and used on every screen, so they load once here. */
export function CatalogProvider({ status, children, onReloadStatus }: { status: Status & { user: User }; children: ReactNode; onReloadStatus: () => void }) {
  const people = useLoad(() => api<Person[]>('/people'));
  const types = useLoad(() => api<DocType[]>('/types'));
  if (!people.data || !types.data) return null;
  const value: Catalog = {
    user: status.user,
    vaultName: status.vaultName,
    sharedLabel: status.sharedLabel,
    vaultKind: status.vaultKind,
    people: people.data,
    types: types.data,
    reload: () => {
      people.reload();
      types.reload();
      onReloadStatus();
    },
    canEdit: status.user.role !== 'viewer',
    isAdmin: status.user.role === 'admin',
    mcpEnabled: status.mcpEnabled !== false,
    backupPrivateTwofa: !!status.backupPrivateTwofa,
    personName: (id) => people.data!.find((p) => p.id === id)?.name ?? status.sharedLabel,
    type: (id) => types.data!.find((t) => t.id === id),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useCatalog = () => useContext(Ctx)!;
