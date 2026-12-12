import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { prepareExpense } from '@/lib/expenses';
import { apiError, assertOpen, LedgerError, recordOperation } from '@/lib/operations';
import type { Expense } from '@/lib/types';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const ids: number[] = Array.isArray(body.ids)
      ? [...new Set<number>(body.ids.map((x: unknown) => Number(x)).filter((n: number) => Number.isInteger(n) && n > 0))]
      : [];
    if (!ids.length) throw new LedgerError('请至少选择一条记录', 400);
    const db = getDb();

    if (body.action === 'update') {
      const hasCategory = body.category !== undefined;
      const hasCoef = body.coefficient !== undefined;
      if (!hasCategory && !hasCoef) throw new LedgerError('请指定要修改的类别或对方承担比例', 400);
      let newCoef: number | undefined;
      if (hasCoef) {
        newCoef = Number(body.coefficient);
        if (!Number.isFinite(newCoef) || newCoef < 0)
          throw new LedgerError('对方承担比例须为不小于 0 的数字', 400);
      }
      const newCategory = hasCategory ? String(body.category ?? '').trim() : undefined;

      const op = recordOperation(
        db,
        'batch_update',
        `批量修改 ${ids.length} 条账单`,
        { count: ids.length, category: newCategory, coefficient: newCoef },
        () => {
          const updateStmt = db.prepare(
            `UPDATE expenses SET payer=@payer,amount=@amount,description=@description,coefficient=@coefficient,
            expense_month=@expense_month,expense_date=@expense_date,currency=@currency,source=@source,category=@category,note=@note,
            account_id=@account_id,platform=@platform,kind=@kind,refund_of=@refund_of WHERE id=@id`
          );
          for (const id of ids) {
            const old = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as Expense | undefined;
            if (!old) throw new LedgerError(`记录 #${id} 不存在`, 404);
            const merged = {
              payer: old.payer,
              amount: old.amount,
              description: old.description,
              coefficient: hasCoef ? newCoef : old.coefficient,
              expense_month: old.expense_month,
              expense_date: old.expense_date,
              currency: old.currency,
              source: old.source,
              category: hasCategory ? newCategory : old.category,
              note: old.note,
              account_id: old.account_id,
              platform: old.platform,
              kind: old.kind,
              refund_of: old.refund_of,
            };
            const v = prepareExpense(db, merged, id);
            updateStmt.run({ ...v, id });
          }
          return ids.length;
        }
      );
      return NextResponse.json({ success: true, count: op.value, operationId: op.operationId });
    }

    if (body.action === 'delete') {
      const idSet = new Set(ids);
      const op = recordOperation(
        db,
        'batch_delete',
        `批量删除 ${ids.length} 条账单`,
        { count: ids.length },
        () => {
          // Delete refunds first if both refund and original are in the same batch.
          const rows = ids.map((id) => {
            const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as Expense | undefined;
            if (!row) throw new LedgerError(`记录 #${id} 不存在`, 404);
            return row;
          });
          rows.sort((a, b) => (b.refund_of ? 1 : 0) - (a.refund_of ? 1 : 0));
          for (const row of rows) {
            assertOpen(db, row.expense_month);
            if (row.is_split || row.split_parent_id)
              throw new LedgerError(`「${row.description}」已拆分，请先撤销拆分再删除`);
            if (
              db
                .prepare(
                  "SELECT 1 FROM pending_orders p, json_each(p.payload,'$.matches') m WHERE json_extract(m.value,'$.id') = ? LIMIT 1"
                )
                .get(row.id)
            )
              throw new LedgerError(`「${row.description}」已关联订单，请先撤销补充描述`);
            const linkedRefunds = db
              .prepare('SELECT id FROM expenses WHERE refund_of = ?')
              .all(row.id) as { id: number }[];
            if (linkedRefunds.some((r) => !idSet.has(r.id)))
              throw new LedgerError(`「${row.description}」有关联退款，请先删除或一并选中退款`);
          }
          for (const row of rows) {
            db.prepare('DELETE FROM import_claims WHERE expense_id = ?').run(row.id);
            db.prepare('DELETE FROM expenses WHERE id = ?').run(row.id);
          }
          return rows.length;
        }
      );
      return NextResponse.json({ success: true, count: op.value, operationId: op.operationId });
    }

    throw new LedgerError('操作无效', 400);
  } catch (e) {
    return apiError(e);
  }
}
