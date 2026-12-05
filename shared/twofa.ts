/**
 * Turns pasted text, or a downloaded backup-codes .txt file, into a clean list of codes.
 * Handles one code per line, numbered lists ("1. 1234 5678") and several codes on one line
 * separated by tabs, commas or two or more spaces. A single space can be part of a code,
 * as in Google's "1234 5678". Lines of prose, emails and headings are skipped.
 */
export function parseBackupCodes(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const raw of line.split(/\t|,|;|\s{2,}/)) {
      const piece = raw
        .trim()
        .replace(/^(?:\d{1,2}[.)]|[-*•☐□])\s*/, '')
        .trim();
      if (!piece || !/\d/.test(piece)) continue;
      const groups = piece.split(/\s+/);
      if (groups.length > 3 || groups.some((g) => g.length > 12)) continue;
      const compact = piece.replace(/[\s-]/g, '');
      if (compact.length < 4 || compact.length > 64 || !/^[A-Za-z0-9]+$/.test(compact)) continue;
      out.push(piece.replace(/\s+/g, ' '));
    }
  }
  return [...new Set(out)];
}

/** Authenticator setup keys are base32. Accepts spaces, dashes, lower case, or a whole otpauth:// link. */
export function normalizeSetupKey(input: string): string {
  const t = input.trim();
  if (/^otpauth:\/\//i.test(t)) {
    try {
      return (new URL(t).searchParams.get('secret') ?? '').toUpperCase().replace(/[\s=-]/g, '');
    } catch {
      return '';
    }
  }
  return t.toUpperCase().replace(/[\s=-]/g, '');
}

/** "JBSWY3DPEHPK3PXP" -> "JBSW Y3DP EHPK 3PXP", easier to read off paper. */
export const groupKey = (key: string) => key.replace(/(.{4})(?=.)/g, '$1 ');

export const UNLOCK_MINUTES = 5;
