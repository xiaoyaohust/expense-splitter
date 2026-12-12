import { NextRequest, NextResponse } from 'next/server';
import { EXPENSE_SELECT, getDb } from '@/lib/db';
import { prepareExpense } from '@/lib/expenses';
import { apiError, assertOpen, LedgerError, recordOperation } from '@/lib/operations';
import { Expense } from '@/lib/types';
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    recordOperation(db, 'delete', '删除账单', {}, () => {
      const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(id)) as Expense | undefined;
      if (!row) throw new LedgerError('记录不存在', 404);
      assertOpen(db, row.expense_month);
      if (row.is_split || row.split_parent_id) throw new LedgerError('请先撤销拆分，再删除原单');
      if (
        db
          .prepare(
            "SELECT 1 FROM pending_orders p, json_each(p.payload,'$.matches') m WHERE json_extract(m.value,'$.id') = ? LIMIT 1"
          )
          .get(Number(id))
      )
        throw new LedgerError('这笔扣款已关联订单，请先撤销补充描述');
      if (db.prepare('SELECT 1 FROM expenses WHERE refund_of = ?').get(Number(id)))
        throw new LedgerError('请先删除或撤销关联退款');
      db.prepare('DELETE FROM import_claims WHERE expense_id = ?').run(Number(id));
      db.prepare('DELETE FROM expenses WHERE id = ?').run(Number(id));
    });
    return NextResponse.json({ success: true });
  } catch (e) {
    return apiError(e);
  }
}
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const db = getDb();
    const body = await req.json();
    recordOperation(db, 'edit', '编辑账单', {}, () => {
      const v = prepareExpense(db, body, Number(id));
      const old = db.prepare('SELECT split_parent_id,amount FROM expenses WHERE id = ?').get(Number(id)) as {
        split_parent_id: number | null;
        amount: number;
      };
      if (old.split_parent_id && old.amount !== v.amount)
        throw new LedgerError('调整拆分金额请先撤销拆分，再重新拆分');
      db.prepare(
        `UPDATE expenses SET payer=@payer,amount=@amount,description=@description,coefficient=@coefficient,
        expense_month=@expense_month,expense_date=@expense_date,currency=@currency,source=@source,category=@category,note=@note,
        account_id=@account_id,platform=@platform,kind=@kind,refund_of=@refund_of WHERE id=@id`
      ).run({ ...v, id: Number(id) });
    });
    return NextResponse.json(db.prepare(`${EXPENSE_SELECT} WHERE id = ?`).get(Number(id)));
  } catch (e) {
    return apiError(e);
  }
}
