// Client-safe shared types and constants (no server imports here).

export const PAYERS = ['Yao', 'Yiqing'] as const;
export type Payer = (typeof PAYERS)[number];

export const CURRENCIES = ['CNY', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const CURRENCY_SYMBOL: Record<Currency, string> = { CNY: '¥', USD: '$' };

export const SOURCES: { value: string; label: string }[] = [
  { value: 'manual', label: '手动' },
  { value: 'wechat', label: '微信' },
  { value: 'alipay', label: '支付宝' },
  { value: 'cash', label: '现金' },
  { value: 'amazon', label: 'Amazon' },
  { value: 'doordash', label: 'DoorDash' },
  { value: 'bank', label: '银行卡' },
  { value: 'recurring', label: '周期' },
];

export function sourceLabel(source: string): string {
  if (source.startsWith('bank:')) return source.slice(5);
  return SOURCES.find((s) => s.value === source)?.label ?? source;
}

export interface Expense {
  id: number;
  payer: Payer;
  amount: number;
  description: string;
  coefficient: number;
  expense_month: string;
  expense_date: string | null;
  currency: Currency;
  source: string;
  category: string;
  note: string;
  import_hash: string | null;
  external_id: string | null;
  recurring_id: number | null;
  created_at: string;
  final_amount: number; // amount * coefficient, in original currency
  account_id: number | null;
  platform: string;
  original_description: string;
  kind: 'expense' | 'refund' | 'income' | 'transfer';
  refund_of: number | null;
  split_parent_id: number | null;
  is_split: number;
  archived: number;
  month_closed?: number;
}

export interface ExpenseInput {
  payer: Payer;
  amount: number;
  description: string;
  coefficient?: number;
  expense_month: string;
  expense_date?: string | null;
  currency?: Currency;
  source?: string;
  category?: string;
  note?: string;
  import_hash?: string | null;
  external_id?: string | null;
  account_id?: number | null;
  platform?: string;
  original_description?: string;
  kind?: Expense['kind'];
  refund_of?: number | null;
}

export interface Settlement {
  id: number;
  month: string;
  from_payer: Payer;
  to_payer: Payer;
  amount: number;
  currency: Currency;
  settle_date: string;
  note: string;
}

export interface Category {
  name: string;
  default_coefficient: number | null;
  sort: number;
}

export interface MerchantRule {
  id: number;
  keyword: string;
  category: string;
  coefficient: number | null;
  rename_to: string;
  auto_skip: number;
}

export interface Recurring {
  id: number;
  payer: Payer;
  amount: number;
  currency: Currency;
  description: string;
  category: string;
  coefficient: number;
  source: string;
  day_of_month: number;
  active: number;
}

export interface FxRate {
  month: string;
  usd_cny: number;
  source: string;
}

export interface Settings {
  settlement_currency: Currency;
  retention_months: number; // 0 = keep forever
  accounting_currency: Currency;
}

export interface Account {
  id: number;
  name: string;
  payer: Payer;
  currency: Currency;
  channel: string;
  active: number;
}

export interface MonthClose {
  month: string;
  rate: number | null;
  rate_from_month: string | null;
  currency: Currency;
  snapshot: string;
  closed_at: string;
  archived: number;
}

export interface Operation {
  id: number;
  kind: string;
  label: string;
  created_at: string;
  undone_at: string | null;
  summary: string;
}

/** Per-month ledger line, all money in the settlement currency. */
export interface LedgerMonth {
  month: string;
  yao: number;
  yiqing: number;
  net: number; // >0: Yiqing owes Yao
  settled: number; // signed the same way as net
  remaining: number;
  count: number;
  missingRate: boolean;
  byCategory: Record<string, number>;
  rawYao: number;
  rawYiqing: number;
  byCurrency?: {
    Yao: Record<Currency, number>;
    Yiqing: Record<Currency, number>;
  };
}

export interface MonthBundle {
  month: string;
  expenses: Expense[];
  settlements: Settlement[];
  settings: Settings;
  fx: { rate: number | null; fromMonth: string | null };
  ledger: LedgerMonth;
  ledgerBase: LedgerMonth;
  outstanding: number; // all-time remaining, settlement currency
  outstandingMissingRate: boolean;
  pendingRecurring: number;
  pendingOrdersCount: number;
  uncategorizedCount: number;
  expiredCount: number;
  categories: Category[];
  accounts: Account[];
  rules: MerchantRule[];
  close: MonthClose | null;
  outstandingBase: number;
}

// ----- Import presets -----

export type ColumnRole =
  | 'date'
  | 'amount'
  | 'debit'
  | 'credit'
  | 'direction'
  | 'description'
  | 'payer'
  | 'coefficient'
  | 'month'
  | 'currency'
  | 'category'
  | 'external_id'
  | 'order_id';

export const ROLE_LABELS: Record<ColumnRole | '', string> = {
  '': '—忽略—',
  date: '日期',
  amount: '金额',
  debit: '支出列(借)',
  credit: '收入列(贷)',
  direction: '收/支',
  description: '款项(可多列)',
  payer: '付款人',
  coefficient: '系数',
  month: '年月',
  currency: '币种',
  category: '类别',
  external_id: '交易单号',
  order_id: '订单号(合并)',
};

export interface ImportPreset {
  id?: number;
  name: string;
  builtin?: boolean;
  mode: 'import' | 'enrich';
  match?: string[]; // header cells that identify this format
  columns: Partial<Record<ColumnRole, string[]>>; // role -> header names
  dateFormat: 'auto' | 'YMD' | 'MDY' | 'DMY';
  amountSign: 'expense_positive' | 'expense_negative';
  skipKeywords: string[];
  defaults: {
    payer?: Payer | '';
    currency: Currency;
    source: string;
    category?: string;
    coefficient?: number;
    account_id?: number | null;
  };
  enrichPrefix?: string;
}
