import type Database from 'better-sqlite3';
import { convert, round2 } from './money';
import { Currency, FxRate, LedgerMonth, MonthClose, Settings } from './types';
import { currentMonth, shiftMonth, isValidMonth } from './dates';
import { assertOpen, LedgerError } from './operations';

export function getSettings(db: Database.Database): Settings {
  const rows = db.prepare('SELECT key,value FROM settings').all() as { key: string; value: string }[];
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    settlement_currency: map.settlement_currency === 'USD' ? 'USD' : 'CNY',
    accounting_currency: map.accounting_currency === 'USD' ? 'USD' : 'CNY',
    retention_months: Number(map.retention_months ?? 0) || 0,
  };
}
export function getAllRates(db: Database.Database): FxRate[] {
  return db.prepare('SELECT month,usd_cny,source FROM fx_rates ORDER BY month').all() as FxRate[];
}
/** Only past rates can be carried forward. A future rate must not silently price older debt. */
export function resolveRate(
  rates: FxRate[],
  month: string
): { rate: number | null; fromMonth: string | null } {
  const best = rates.filter((r) => r.month <= month).sort((a, b) => b.month.localeCompare(a.month))[0];
  return { rate: best?.usd_cny ?? null, fromMonth: best?.month ?? null };
}
export function getClose(db: Database.Database, month: string) {
  return db.prepare('SELECT * FROM month_closes WHERE month = ?').get(month) as MonthClose | undefined;
}
export function monthRate(db: Database.Database, month: string) {
  const c = getClose(db, month);
  return c ? { rate: c.rate, fromMonth: c.rate_from_month } : resolveRate(getAllRates(db), month);
}
export function emptyMonth(month: string): LedgerMonth {
  return {
    month,
    yao: 0,
    yiqing: 0,
    net: 0,
    settled: 0,
    remaining: 0,
    count: 0,
    missingRate: false,
    byCategory: {},
    rawYao: 0,
    rawYiqing: 0,
    byCurrency: {
      Yao: { CNY: 0, USD: 0 },
      Yiqing: { CNY: 0, USD: 0 },
    },
  };
}
/** A permanent accounting currency prevents changing the display currency from changing debt. */
export function computeLedger(
  db: Database.Database,
  target: Currency,
  monthPrefix?: string
): Map<string, LedgerMonth> {
  const base = getSettings(db).accounting_currency;
  const like = monthPrefix ? `${monthPrefix}%` : '%';
  const ledger = new Map<string, LedgerMonth>();
  const get = (m: string) => {
    if (!ledger.has(m)) ledger.set(m, emptyMonth(m));
    return ledger.get(m)!;
  };
  const expRows = db
    .prepare(
      `SELECT expense_month AS month,payer,currency,category,
    SUM(CASE WHEN kind IN ('income','transfer') THEN 0 ELSE amount * coefficient END) AS final_total,
    SUM(CASE WHEN kind IN ('income','transfer') THEN 0 ELSE amount END) AS raw_total, COUNT(*) AS n
    FROM expenses WHERE is_split = 0 AND expense_month LIKE ? AND expense_month NOT IN (SELECT month FROM month_closes)
    GROUP BY expense_month,payer,currency,category`
    )
    .all(like) as {
    month: string;
    payer: string;
    currency: Currency;
    category: string;
    final_total: number;
    raw_total: number;
    n: number;
  }[];
  for (const r of expRows) {
    const l = get(r.month);
    const payerKey = r.payer === 'Yao' ? 'Yao' : 'Yiqing';
    if (l.byCurrency) {
      l.byCurrency[payerKey][r.currency] = round2((l.byCurrency[payerKey][r.currency] ?? 0) + r.raw_total);
    }
    const { rate } = monthRate(db, r.month);
    const fin = convert(r.final_total, r.currency, base, rate);
    const raw = convert(r.raw_total, r.currency, base, rate);
    l.count += r.n;
    if (fin === null || raw === null) {
      l.missingRate = true;
      continue;
    }
    if (r.payer === 'Yao') {
      l.yao += fin;
      l.rawYao += raw;
    } else {
      l.yiqing += fin;
      l.rawYiqing += raw;
    }
    if (raw) {
      const cat = r.category || '未分类';
      l.byCategory[cat] = (l.byCategory[cat] ?? 0) + raw;
    }
  }
  const settlements = db
    .prepare(
      `SELECT month,from_payer,currency,SUM(amount) AS total FROM settlements
    WHERE month LIKE ? AND month NOT IN (SELECT month FROM month_closes) GROUP BY month,from_payer,currency`
    )
    .all(like) as { month: string; from_payer: string; currency: Currency; total: number }[];
  for (const r of settlements) {
    const l = get(r.month);
    const amt = convert(r.total, r.currency, base, monthRate(db, r.month).rate);
    if (amt === null) l.missingRate = true;
    else l.settled += r.from_payer === 'Yiqing' ? amt : -amt;
  }
  for (const l of ledger.values()) {
    l.yao = round2(l.yao);
    l.yiqing = round2(l.yiqing);
    l.settled = round2(l.settled);
    l.rawYao = round2(l.rawYao);
    l.rawYiqing = round2(l.rawYiqing);
    l.net = round2(l.yao - l.yiqing);
    l.remaining = round2(l.net - l.settled);
  }
  const closes = db.prepare('SELECT * FROM month_closes WHERE month LIKE ?').all(like) as MonthClose[];
  for (const c of closes) ledger.set(c.month, JSON.parse(c.snapshot) as LedgerMonth);
  if (target !== base)
    for (const l of ledger.values()) {
      const rate = monthRate(db, l.month).rate;
      for (const key of ['yao', 'yiqing', 'net', 'settled', 'remaining', 'rawYao', 'rawYiqing'] as const) {
        const amount = convert(l[key], base, target, rate);
        if (amount === null && Math.abs(l[key]) > 0.00001) l.missingRate = true;
        l[key] = amount === null ? 0 : round2(amount);
      }
      for (const [cat, v] of Object.entries(l.byCategory)) {
        const amount = convert(v, base, target, rate);
        if (amount === null && v) l.missingRate = true;
        l.byCategory[cat] = amount === null ? 0 : round2(amount);
      }
    }
  return ledger;
}
export function closeMonth(db: Database.Database, month: string, acceptRate = false, archived = false) {
  if (!isValidMonth(month)) throw new LedgerError('年月无效', 400);
  return db.transaction(() => {
    assertOpen(db, month);
    const base = getSettings(db).accounting_currency;
    const snapshot = computeLedger(db, base, month).get(month) ?? emptyMonth(month);
    const fx = monthRate(db, month);
    if (snapshot.missingRate) throw new LedgerError('有金额缺少汇率，补全后才能关账');
    const foreign = db
      .prepare(
        `SELECT 1 FROM expenses WHERE expense_month = ? AND currency != ? AND kind NOT IN ('income','transfer')
      UNION SELECT 1 FROM settlements WHERE month = ? AND currency != ? LIMIT 1`
      )
      .get(month, base, month, base);
    if (foreign && fx.fromMonth !== month && !acceptRate)
      throw new LedgerError(`本月沿用 ${fx.fromMonth} 汇率，请确认后再关账`);
    db.prepare(
      'INSERT INTO month_closes (month,rate,rate_from_month,currency,snapshot,archived) VALUES (?,?,?,?,?,?)'
    ).run(month, fx.rate, fx.fromMonth, base, JSON.stringify(snapshot), archived ? 1 : 0);
    return snapshot;
  })();
}
export function retentionCutoff(months: number): string | null {
  return months > 0 ? shiftMonth(currentMonth(), -months) : null;
}
export function countExpired(db: Database.Database, months: number): number {
  const cutoff = retentionCutoff(months);
  return cutoff
    ? (
        db
          .prepare(
            'SELECT COUNT(*) AS c FROM expenses WHERE expense_month < ? AND archived = 0 AND is_split = 0'
          )
          .get(cutoff) as { c: number }
      ).c
    : 0;
}
/** Archive, never discard: frozen monthly snapshots carry debt while source rows remain inspectable. */
export function archiveExpired(db: Database.Database) {
  const cutoff = retentionCutoff(getSettings(db).retention_months);
  if (!cutoff) return 0;
  return db.transaction(() => {
    const months = db
      .prepare(
        `SELECT DISTINCT expense_month AS month FROM expenses WHERE expense_month < ? AND archived = 0
      UNION SELECT DISTINCT month FROM settlements WHERE month < ? AND month NOT IN (SELECT month FROM month_closes WHERE archived = 1)`
      )
      .all(cutoff, cutoff) as { month: string }[];
    const n = countExpired(db, getSettings(db).retention_months);
    for (const { month } of months) {
      if (!getClose(db, month)) {
        try {
          closeMonth(db, month, true, true);
        } catch (e) {
          // Name the month so the user knows which rate / balance to fix before archiving.
          if (e instanceof LedgerError) throw new LedgerError(`${month} 无法归档：${e.message}`, e.status);
          throw e;
        }
      }
      db.prepare('UPDATE month_closes SET archived = 1 WHERE month = ?').run(month);
      db.prepare('UPDATE expenses SET archived = 1 WHERE expense_month = ?').run(month);
    }
    return n;
  })();
}
