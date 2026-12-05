export type Role = 'admin' | 'editor' | 'viewer';
export interface User { id: string; email: string; name: string; role: Role }
export type VaultKind = 'household' | 'business' | 'personal';
export interface Status { setupRequired: boolean; vaultName: string; vaultKind: VaultKind; sharedLabel: string; user: User | null; mcpEnabled: boolean; backupPrivateTwofa: boolean }
export interface Person { id: string; name: string; relation: string | null }
export type Kind = 'identity' | 'recurring' | 'other';
export type Layout = 'card' | 'page';
export interface DocType { id: string; name: string; kind: Kind; print_layout: Layout }
export interface FileInfo { id: string; position: number; label: string | null; name: string | null; mime: string; size: number; locked: boolean }
export interface VersionSummary { id: string; issued_on: string | null; expires_on: string | null; period: string | null; created_at: number; files: FileInfo[] }
export interface DocSummary { id: string; person_id: string | null; type_id: string; title: string; archived: boolean; versionCount: number; current: VersionSummary | null }
export interface Version extends VersionSummary { notes: string | null; hasPdfPassword: boolean; created_by_name: string | null }
export interface DocDetail { id: string; person_id: string | null; type_id: string; title: string; number: string | null; notes: string | null; archived: boolean; versions: Version[] }
