// Pure helpers for turning a spreadsheet grid into expense rows. Client-safe.
import { Category, ColumnRole, Currency, ImportPreset, MerchantRule, PAYERS, Payer } from './types';
import { detectCurrency, parseAmount } from './money';
import { parseDate } from './dates';
import { guessCategory, matchMerchantRule } from './categorize';
import { detectPreset } from './presets';
import { importKey } from './importKey';

export type RowKind = 'expense' | 'refund' | 'income' | 'skip' | 'invalid';

export interface ParsedRow {
  idx: number;
  date: string | null;
  month: string;
  amount: number; // >0 expense, <0 refund / income
  currency: Currency;
  rawDescription: string;
  description: string;
  payer: Payer | '';
  coefficient: number;
  category: string;
  external_id: string | null;
  order_id: string | null;
  kind: RowKind;
  reason: string;
  key: string;
}

export function headerNames(row: string[]): string[] {
  const seen = new Map<string, number>();
  return row.map((h, i) => {
    let name = (h ?? '').trim() || `列${i + 1}`;
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    if (n > 0) name = `${name} (${n + 1})`;
    return name;
  });
}

/** Find the header row and (if any) a preset that recognizes it. */
export function detectLayout(
  grid: string[][],
  presets: ImportPreset[]
): { headerRow: number; preset: ImportPreset | null } {
  const limit = Math.min(grid.length, 40);
  for (let i = 0; i < limit; i++) {
    const p = detectPreset(grid[i], presets);
    if (p) return { headerRow: i, preset: p };
  }
  const maxCols = Math.max(0, ...grid.slice(0, 50).map((r) => r.filter((c) => c.trim()).length));
  for (let i = 0; i < limit; i++) {
    const filled = grid[i].filter((c) => c.trim());
    const numeric = filled.filter((c) => parseAmount(c) !== null).length;
    if (filled.length >= Math.max(2, Math.ceil(maxCols * 0.6)) && numeric <= filled.length / 3) {
      return { headerRow: i, preset: null };
    }
  }
  return { headerRow: 0, preset: null };
}

/** role -> column indexes, resolving preset header names against this file's headers. */
export function resolveColumns(
  headers: string[],
  preset: ImportPreset
): Partial<Record<ColumnRole, number[]>> {
  const out: Partial<Record<ColumnRole, number[]>> = {};
  for (const [role, names] of Object.entries(preset.columns) as [ColumnRole, string[]][]) {
    const idxs = names.map((n) => headers.indexOf(n)).filter((i) => i >= 0);
    if (!idxs.length) continue;
    out[role] = role === 'description' ? idxs : [idxs[0]];
  }
  return out;
}

export function roleOfColumn(header: string, preset: ImportPreset): ColumnRole | '' {
  for (const [role, names] of Object.entries(preset.columns) as [ColumnRole, string[]][]) {
    if (names.includes(header)) return role;
  }
  return '';
}

/** Set the role of one column, returning a new preset. */
export function setColumnRole(preset: ImportPreset, header: string, role: ColumnRole | ''): ImportPreset {
  const columns: ImportPreset['columns'] = {};
  for (const [r, names] of Object.entries(preset.columns) as [ColumnRole, string[]][]) {
    const kept = names.filter((n) => n !== header);
    if (kept.length) columns[r] = kept;
  }
  if (role) {
    if (role === 'description') columns.description = [...(columns.description ?? []), header];
    else columns[role] = [header, ...(columns[role] ?? [])];
  }
  return { ...preset, columns };
}

const INCOME_RE = /收入|退款|credit|refund|入账|return/i;
const EXPENSE_RE = /支出|消费|debit|sale|purchase|出账/i;

function matchPayer(v: string | undefined): Payer | '' {
  const s = (v ?? '').trim().toLowerCase();
  return PAYERS.find((p) => p.toLowerCase() === s) ?? '';
}

export function buildRows(
  grid: string[][],
  headerRow: number,
  preset: ImportPreset,
  fallbackMonth: string,
  categories: Category[],
  rules: MerchantRule[] = []
): ParsedRow[] {
  const headers = headerNames(grid[headerRow] ?? []);
  const cols = resolveColumns(headers, preset);
  const one = (row: string[], role: ColumnRole) => {
    const i = cols[role]?.[0];
    return i === undefined ? undefined : (row[i] ?? '').trim();
  };
  const catDefault = new Map(categories.map((c) => [c.name, c.default_coefficient]));
  const skipKw = preset.skipKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  const out: ParsedRow[] = [];
  const occurrences = new Map<string, number>();

  grid.slice(headerRow + 1).forEach((row, idx) => {
    if (!row.some((c) => c.trim())) return;

    const rawDescription = (cols.description ?? [])
      .map((i) => (row[i] ?? '').trim())
      .filter((s) => s && s !== '/')
      .join(' · ');

    // ----- amount & direction -----
    let amount: number | null = null;
    let reason = '';
    let neutral = false;
    const amountCell = one(row, 'amount');
    if (cols.debit || cols.credit) {
      const d = parseAmount(one(row, 'debit'));
      const c = parseAmount(one(row, 'credit'));
      if (d) amount = Math.abs(d);
      else if (c) amount = -Math.abs(c);
    } else if (amountCell !== undefined) {
      const v = parseAmount(amountCell);
      if (v !== null) {
        const dir = one(row, 'direction');
        if (dir !== undefined) {
          if (INCOME_RE.test(dir)) amount = -Math.abs(v);
          else if (EXPENSE_RE.test(dir)) amount = Math.abs(v);
          else {
            amount = Math.abs(v);
            neutral = true; // WeChat "/" (不计收支) — transfers between own accounts etc.
          }
        } else {
          amount = preset.amountSign === 'expense_negative' ? -v : v;
        }
      }
    }

    // ----- date / month -----
    const date = parseDate(one(row, 'date'), preset.dateFormat);
    const monthCell = one(row, 'month');
    let month = date?.slice(0, 7) ?? fallbackMonth;
    if (monthCell) {
      const m = monthCell.match(/^(\d{4})[-/.年](\d{1,2})/);
      if (m) month = `${m[1]}-${m[2].padStart(2, '0')}`;
    }

    // ----- currency -----
    const curCell = (one(row, 'currency') ?? '').toUpperCase();
    const currency: Currency =
      curCell === 'USD' || curCell === 'CNY'
        ? curCell
        : curCell === 'RMB'
          ? 'CNY'
          : (detectCurrency(amountCell) ?? preset.defaults.currency);

    // ----- payer / category / coefficient (with custom merchant rules) -----
    const rule = rules.length ? matchMerchantRule(rawDescription, rules) : null;
    const payer = matchPayer(one(row, 'payer')) || (preset.defaults.payer ?? '');
    const category =
      one(row, 'category') || rule?.category || preset.defaults.category || guessCategory(rawDescription);
    const coefCell = parseAmount(one(row, 'coefficient'));
    const catCoef = catDefault.get(category);
    const ruleCoef = rule?.coefficient;
    const coefficient =
      coefCell ??
      (ruleCoef !== null && ruleCoef !== undefined
        ? ruleCoef
        : catCoef !== null && catCoef !== undefined
          ? catCoef
          : (preset.defaults.coefficient ?? 1));
    const description = rule?.rename_to?.trim() ? rule.rename_to.trim() : rawDescription;

    const external_id = one(row, 'external_id') || null;
    const order_id = one(row, 'order_id') || null;

    let kind: RowKind;
    if (amount === null || amount === 0) {
      kind = 'invalid';
      reason = '金额无法识别';
    } else if (rule?.auto_skip) {
      kind = 'skip';
      reason = `匹配商户规则「${rule.keyword}」自动跳过`;
    } else if (skipKw.length && skipKw.some((k) => row.join(' ').toLowerCase().includes(k))) {
      kind = 'skip';
      reason = '匹配跳过关键词';
    } else if (neutral) {
      kind = 'skip';
      reason = '不计收支';
    } else if (amount < 0) {
      kind = /退款|退货|refund|return/i.test(row.join(' ')) ? 'refund' : 'income';
      reason = kind === 'refund' ? '退款（请选择原消费）' : '收入（不影响消费与分摊）';
    } else {
      kind = 'expense';
    }
    if (kind !== 'invalid' && !rawDescription) {
      kind = 'invalid';
      reason = '缺少款项';
    }
    if (one(row, 'date') && !date) {
      kind = 'invalid';
      reason = '日期无法识别，请返回调整日期格式';
    }

    const rowData = {
      idx,
      date,
      month,
      amount: amount ?? 0,
      currency,
      rawDescription,
      description,
      payer,
      coefficient,
      category,
      external_id,
      order_id,
      kind,
      reason,
    };
    const keyInput = {
      source: preset.defaults.source,
      external_id,
      date,
      month,
      amount: rowData.amount,
      currency,
      rawDescription,
    };
    const baseKey = importKey(keyInput);
    const occurrence = (occurrences.get(baseKey) ?? 0) + 1;
    occurrences.set(baseKey, occurrence);
    out.push({
      ...rowData,
      key: importKey({ ...keyInput, occurrence: external_id ? 1 : occurrence }),
    });
  });
  return out;
}

export interface EnrichGroup {
  key: string;
  date: string | null;
  month: string;
  amount: number;
  itemAmounts: number[];
  items?: { name: string; amount: number }[];
  currency: Currency;
  description: string;
}

/** Group item rows (e.g. Amazon order lines) into orders. */
export function buildEnrichGroups(rows: ParsedRow[]): EnrichGroup[] {
  const map = new Map<string, ParsedRow[]>();
  for (const r of rows) {
    if (r.kind !== 'expense') continue;
    // Row numbers restart in every file. Without an order ID, use the stable
    // date/amount/description identity so separate exports cannot collide.
    const k = r.order_id || r.key;
    map.set(k, [...(map.get(k) ?? []), r]);
  }
  return [...map.entries()].map(([key, items]) => {
    const names = [...new Set(items.map((i) => i.rawDescription))];
    const dates = items.map((i) => i.date).filter(Boolean) as string[];
    return {
      key,
      date: dates.sort()[0] ?? null,
      month: items[0].month,
      amount: Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100,
      itemAmounts: items.map((i) => i.amount),
      items: items.map((i) => ({ name: i.rawDescription, amount: i.amount })),
      currency: items[0].currency,
      description: names.join('; '),
    };
  });
}
