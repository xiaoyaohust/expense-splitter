import { Currency } from './types';

/**
 * Stable de-duplication key for an imported row.
 * Prefers the provider's transaction id when there is one.
 */
export function importKey(r: {
  source: string;
  external_id?: string | null;
  date?: string | null;
  month: string;
  amount: number;
  currency: Currency;
  rawDescription: string;
  occurrence?: number;
}): string {
  if (r.external_id) return `ext:${r.source}:${r.external_id.trim()}`;
  const desc = r.rawDescription.toLowerCase().replace(/\s+/g, ' ').trim();
  return `row:${r.date ?? r.month}|${r.amount.toFixed(2)}|${r.currency}|${desc}${(r.occurrence ?? 1) > 1 ? `|occ:${r.occurrence}` : ''}`;
}
