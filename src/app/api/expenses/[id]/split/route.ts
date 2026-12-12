import { NextRequest, NextResponse } from 'next/server';
import { EXPENSE_SELECT, getDb } from '@/lib/db';
import { Expense } from '@/lib/types';
import { apiError, assertOpen, LedgerError, recordOperation } from '@/lib/operations';
import { INSERT_EXPENSE_SQL } from '@/lib/validate';
import { prepareExpense } from '@/lib/expenses';
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { parts } = await req.json();
    const db = getDb();
    const op = recordOperation(db, 'split', '拆分账单', { originalId: Number(id) }, () => {
      const original = db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(id)) as
        Expense | undefined;
      if (!original) throw new LedgerError('原单不存在', 404);
      assertOpen(db, original.expense_month);
      if (original.is_split || original.split_parent_id || original.kind !== 'expense')
        throw new LedgerError('只能拆分尚未拆分的消费');
      if (db.prepare('SELECT 1 FROM expenses WHERE refund_of = ?').get(original.id))
        throw new LedgerError('这笔消费已有退款，请先撤销退款');
      if (!Array.isArray(parts) || parts.length < 2) throw new LedgerError('至少拆成两笔', 400);
      const values = parts.map((p) => {
        if (p.payer && p.payer !== original.payer)
          throw new LedgerError('拆分保留实际付款人，通过承担比例区分个人和共同消费', 400);
        return prepareExpense(db, {
          ...original,
          ...p,
          payer: original.payer,
          account_id: original.account_id,
          amount: Number(p.amount),
          coefficient: Number(p.coefficient),
          refund_of: null,
          import_hash: null,
          external_id: null,
        });
      });
      const sum = values.reduce((s, p) => s + Math.round(p.amount * 100), 0);
      if (sum !== Math.round(original.amount * 100)) throw new LedgerError('拆分合计必须等于原金额', 400);
      db.prepare('UPDATE expenses SET is_split = 1 WHERE id = ?').run(original.id);
      const insert = db.prepare(INSERT_EXPENSE_SQL);
      for (const v of values) {
        const r = insert.run(v);
        db.prepare('UPDATE expenses SET split_parent_id = ? WHERE id = ?').run(
          original.id,
          r.lastInsertRowid
        );
      }
      return values.length;
    });
    return NextResponse.json({ success: true, count: op.value, operationId: op.operationId });
  } catch (e) {
    return apiError(e);
  }
}
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(id)) as Expense | undefined;
  if (!row) return NextResponse.json({ error: '记录不存在' }, { status: 404 });
  const parent = row.split_parent_id ?? row.id;
  return NextResponse.json({
    operationId:
      (
        db
          .prepare(
            "SELECT id FROM operations WHERE kind = 'split' AND json_extract(summary,'$.originalId') = ? AND undone_at IS NULL ORDER BY id DESC LIMIT 1"
          )
          .get(parent) as { id: number } | undefined
      )?.id ?? null,
    original: db.prepare(`${EXPENSE_SELECT} WHERE id = ?`).get(parent),
    parts: db.prepare('SELECT * FROM expenses WHERE split_parent_id = ?').all(parent),
  });
}
