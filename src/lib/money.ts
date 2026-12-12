import { Currency, CURRENCY_SYMBOL } from './types';

export function fmtNum(n: number): string {
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtMoney(n: number, currency: Currency): string {
  const sign = n < 0 ? '-' : '';
  return `${sign}${CURRENCY_SYMBOL[currency]}${fmtNum(Math.abs(n))}`;
}

/** Convert between CNY and USD using a USD→CNY rate. Returns null if a rate is needed but missing. */
export function convert(amount: number, from: Currency, to: Currency, usdCny: number | null): number | null {
  if (from === to || amount === 0) return amount;
  if (!usdCny || usdCny <= 0) return null;
  return from === 'USD' ? amount * usdCny : amount / usdCny;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Clean an amount string from bank / WeChat exports:
 * "$1,234.56", "¥12.00", "(45.00)", "-1 234,00"? (only "." decimal supported), "USD 3.5"
 */
export function parseAmount(raw: string | number | undefined | null): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  let s = raw.trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[¥￥$€£,\s]|USD|CNY|RMB|元/gi, '');
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (s.endsWith('-')) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const n = parseFloat(s);
  return negative ? -n : n;
}

/** Guess a currency from an amount cell like "$12" or "¥12". */
export function detectCurrency(raw: string | undefined): Currency | null {
  if (!raw) return null;
  if (/[¥￥]|CNY|RMB|元/i.test(raw)) return 'CNY';
  if (/\$|USD/i.test(raw)) return 'USD';
  return null;
}
