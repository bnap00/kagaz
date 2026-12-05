import { createContext, useContext, type ReactNode } from 'react';
import { api } from '../api';
import { useLoad } from '../components/ui';
import type { DocType, Person, User } from '../types';

interface Catalog {
  user: User;
  familyName: string;
  people: Person[];
  types: DocType[];
  reload: () => void;
  canEdit: boolean;
  isAdmin: boolean;
  personName: (id: string | null) => string;
  type: (id: string) => DocType | undefined;
}

const Ctx = createContext<Catalog | null>(null);

/** People and categories are small and used on every screen, so they load once here. */
export function CatalogProvider({ user, familyName, children, onReloadStatus }: { user: User; familyName: string; children: ReactNode; onReloadStatus: () => void }) {
  const people = useLoad(() => api<Person[]>('/people'));
  const types = useLoad(() => api<DocType[]>('/types'));
  if (!people.data || !types.data) return null;
  const value: Catalog = {
    user,
    familyName,
    people: people.data,
    types: types.data,
    reload: () => {
      people.reload();
      types.reload();
      onReloadStatus();
    },
    canEdit: user.role !== 'viewer',
    isAdmin: user.role === 'admin',
    personName: (id) => people.data!.find((p) => p.id === id)?.name ?? 'Household',
    type: (id) => types.data!.find((t) => t.id === id),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useCatalog = () => useContext(Ctx)!;
