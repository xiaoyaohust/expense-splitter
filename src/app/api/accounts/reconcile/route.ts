import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { isValidDate, monthBounds } from '@/lib/dates';
import { round2 } from '@/lib/money';
import { Account } from '@/lib/types';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const accountId = Number(sp.get('account_id'));
  const from = sp.get('from');
  const to = sp.get('to');
  if (!Number.isSafeInteger(accountId) || accountId <= 0 || !isValidDate(from) || !isValidDate(to) || from > to)
    return NextResponse.json({ error: '请提供账户和有效的起止日期' }, { status: 400 });
  const db = getDb();
  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId) as Account | undefined;
  if (!account) return NextResponse.json({ error: '账户不存在' }, { status: 404 });
  const rows = db
    .prepare(
      `SELECT kind, amount, expense_date, expense_month FROM expenses
       WHERE account_id = ? AND is_split = 0 AND expense_month >= ? AND expense_month <= ?`
    )
    .all(accountId, from.slice(0, 7), to.slice(0, 7)) as {
    kind: string;
    amount: number;
    expense_date: string | null;
    expense_month: string;
  }[];
  const picked = rows.filter((r) => {
    if (r.expense_date) return r.expense_date >= from && r.expense_date <= to;
    const bounds = monthBounds(r.expense_month);
    return bounds.from >= from && bounds.to <= to;
  });
  let expenseCount = 0;
  let expenseTotal = 0;
  let refundCount = 0;
  let refundTotal = 0;
  let otherCount = 0;
  for (const r of picked) {
    if (r.kind === 'expense') {
      expenseCount++;
      expenseTotal += r.amount;
    } else if (r.kind === 'refund') {
      refundCount++;
      refundTotal += r.amount;
    } else otherCount++;
  }
  return NextResponse.json({
    account,
    from,
    to,
    expenseCount,
    expenseTotal: round2(expenseTotal),
    refundCount,
    refundTotal: round2(refundTotal),
    otherCount,
  });
}
