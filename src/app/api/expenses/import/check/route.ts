import { NextRequest, NextResponse } from 'next/server';
import { EXPENSE_SELECT, getDb } from '@/lib/db';
import { addDays } from '@/lib/dates';
import { apiError, LedgerError } from '@/lib/operations';
import { Account, Expense } from '@/lib/types';

type Candidate = Expense & { claimed_here: number };

export async function POST(req: NextRequest) {
  try {
    const { rows, account_id } = await req.json();
    const db = getDb();
    const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(Number(account_id)) as
      Account | undefined;
    if (!Array.isArray(rows) || !account) throw new LedgerError('请选择导入账户', 400);
    const claim = db.prepare(
      'SELECT expense_id FROM import_claims WHERE account_id = ? AND transaction_key = ?'
    );
    // claimed_here: this expense already represents another transaction from the same account's
    // statement. It can still be shown as a possible duplicate (banks often rename a charge between
    // pending and posted), but it must never be offered as a link target — linking would merge two
    // real purchases into one.
    const select = `SELECT e.*, (SELECT COUNT(*) FROM import_claims c WHERE c.expense_id = e.id AND c.account_id = ?) AS claimed_here
      FROM (${EXPENSE_SELECT}) e WHERE e.is_split = 0 AND e.payer = ? AND e.currency = ? AND ABS(e.amount - ?) < 0.005`;
    const byDate = db.prepare(`${select} AND e.expense_date BETWEEN ? AND ? ORDER BY (e.account_id = ?) DESC, e.id DESC LIMIT 10`);
    const byMonth = db.prepare(`${select} AND e.expense_month = ? ORDER BY e.id DESC LIMIT 10`);
    return NextResponse.json(
      rows.map((r) => {
        const exact = claim.get(account.id, r.key);
        const args = [account.id, account.payer, r.currency, r.amount];
        const all = (
          r.date
            ? byDate.all(...args, addDays(r.date, -3), addDays(r.date, 3), account.id)
            : byMonth.all(...args, r.month)
        ) as Candidate[];
        const linkable = all.filter((c) => !c.claimed_here);
        const similar = linkable[0] ?? all[0] ?? null;
        return {
          exact: !!exact,
          candidates: linkable,
          similar,
          similarImported: !!similar?.claimed_here,
        };
      })
    );
  } catch (e) {
    return apiError(e);
  }
}
