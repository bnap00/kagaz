export function formatDate(d: string | null | undefined): string {
  if (!d) return '';
  if (/^\d{4}-\d{2}$/.test(d)) return formatMonth(d);
  return new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatMonth(p: string): string {
  return new Date(`${p}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function daysUntil(d: string | null | undefined): number | null {
  if (!d) return null;
  const target = new Date(/^\d{4}-\d{2}$/.test(d) ? `${d}-01T00:00:00` : `${d}T00:00:00`).getTime();
  return Math.ceil((target - Date.now()) / 86400000);
}

export type ExpiryState = { tone: 'bad' | 'warn' | 'ok'; text: string } | null;
export function expiryState(d: string | null | undefined): ExpiryState {
  const days = daysUntil(d);
  if (days == null) return null;
  if (days < 0) return { tone: 'bad', text: `Expired ${formatDate(d)}` };
  if (days <= 90) return { tone: 'warn', text: days === 0 ? 'Expires today' : `Expires in ${days} day${days === 1 ? '' : 's'}` };
  return { tone: 'ok', text: `Valid till ${formatDate(d)}` };
}

export const bytes = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
