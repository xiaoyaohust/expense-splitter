import { NextRequest, NextResponse } from 'next/server';
import { EXPENSE_SELECT, getDb } from '@/lib/db';
import { computeLedger, countExpired, getSettings, monthRate, getClose, emptyMonth } from '@/lib/ledger';
import { convert, round2 } from '@/lib/money';
import { isValidMonth } from '@/lib/dates';
import { Category, Expense, MerchantRule, MonthBundle, Settlement } from '@/lib/types';

// GET /api/month?month=YYYY-MM  -> everything the main page needs for one month
export async function GET(req: NextRequest) {
  const month = req.nextUrl.searchParams.get('month');
  if (!isValidMonth(month)) return NextResponse.json({ error: 'invalid month' }, { status: 400 });

  const db = getDb();
  const settings = getSettings(db);
  const expenses = db
    .prepare(
      `${EXPENSE_SELECT} WHERE expense_month = ? AND is_split = 0 ORDER BY COALESCE(expense_date, '') DESC, created_at DESC`
    )
    .all(month) as Expense[];
  const settlements = db
    .prepare('SELECT * FROM settlements WHERE month = ? ORDER BY settle_date, id')
    .all(month) as Settlement[];

  const ledgerAll = computeLedger(db, settings.settlement_currency);
  const empty = emptyMonth(month);
  const baseLedger = computeLedger(db, settings.accounting_currency);
  let outstanding = 0;
  let outstandingMissingRate = false;
  for (const l of baseLedger.values()) {
    if (l.month > month) continue; // carry-over up to (and including) the viewed month
    outstanding += l.remaining;
    if (l.missingRate) outstandingMissingRate = true;
  }
  const outstandingBase = round2(outstanding);
  const displayed = convert(
    outstandingBase,
    settings.accounting_currency,
    settings.settlement_currency,
    monthRate(db, month).rate
  );
  if (displayed === null && outstandingBase !== 0) outstandingMissingRate = true;
  outstanding = displayed === null ? 0 : round2(displayed);

  const pendingRecurring = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM recurring r WHERE r.active = 1 AND NOT EXISTS
           (SELECT 1 FROM expenses e WHERE e.recurring_id = r.id AND e.expense_month = ?)`
      )
      .get(month) as { c: number }
  ).c;

  const pendingOrdersCount = (
    db.prepare("SELECT COUNT(*) AS c FROM pending_orders WHERE status != 'matched'").get() as { c: number }
  ).c;

  const uncategorizedCount = expenses.filter((e) => e.kind === 'expense' && !e.category).length;

  const bundle: MonthBundle = {
    month,
    expenses,
    settlements,
    settings,
    fx: monthRate(db, month),
    ledger: ledgerAll.get(month) ?? empty,
    ledgerBase: baseLedger.get(month) ?? empty,
    outstanding,
    outstandingMissingRate,
    pendingRecurring,
    pendingOrdersCount,
    uncategorizedCount,
    expiredCount: countExpired(db, settings.retention_months),
    categories: db.prepare('SELECT * FROM categories ORDER BY sort, name').all() as Category[],
    accounts: db.prepare('SELECT * FROM accounts ORDER BY active DESC,id').all() as MonthBundle['accounts'],
    rules: db
      .prepare('SELECT id, keyword, category, coefficient, rename_to, auto_skip FROM merchant_rules ORDER BY id DESC')
      .all() as MerchantRule[],
    close: getClose(db, month) ?? null,
    outstandingBase,
  };
  return NextResponse.json(bundle);
}
