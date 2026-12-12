import type Database from 'better-sqlite3';
import { Expense, ExpenseInput, Account } from './types';
import { assertOpen, LedgerError } from './operations';
import { validateExpense } from './validate';

export function prepareExpense(
  db: Database.Database,
  body: unknown,
  editingId?: number
): Required<ExpenseInput> {
  const v = validateExpense(body);
  if (!v.ok) throw new LedgerError(v.error, 400);
  const data = v.value;
  assertOpen(db, data.expense_month);
  if (data.account_id) {
    const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(data.account_id) as
      Account | undefined;
    if (!account || account.payer !== data.payer || account.currency !== data.currency)
      throw new LedgerError('账户所属人或币种与账单不符', 400);
  }
  if (data.refund_of) {
    const original = db
      .prepare('SELECT * FROM expenses WHERE id = ? AND is_split = 0 AND kind = ?')
      .get(data.refund_of, 'expense') as Expense | undefined;
    if (data.kind !== 'refund' || !original || original.id === editingId)
      throw new LedgerError('请选择有效的原消费', 400);
    if (original.currency !== data.currency) throw new LedgerError('退款需使用原消费币种', 400);
    if (original.payer !== data.payer) throw new LedgerError('退款应记在原付款人名下', 400);
    const refunded = (
      db
        .prepare(
          'SELECT COALESCE(SUM(-amount),0) AS n FROM expenses WHERE refund_of = ? AND is_split = 0 AND id != ?'
        )
        .get(original.id, editingId ?? -1) as { n: number }
    ).n;
    if (refunded + Math.abs(data.amount) > original.amount + 0.005)
      throw new LedgerError('累计退款超过原消费金额', 400);
    data.coefficient = original.coefficient;
    data.category = original.category;
  }
  if (editingId) {
    const old = db.prepare('SELECT * FROM expenses WHERE id = ?').get(editingId) as Expense | undefined;
    if (!old) throw new LedgerError('记录不存在', 404);
    assertOpen(db, old.expense_month);
    if (old.is_split) throw new LedgerError('请编辑拆分明细，或先撤销拆分');
    if (
      old.split_parent_id &&
      (old.amount !== data.amount ||
        old.payer !== data.payer ||
        old.currency !== data.currency ||
        old.account_id !== data.account_id ||
        old.expense_month !== data.expense_month ||
        old.expense_date !== data.expense_date ||
        data.kind !== 'expense')
    )
      throw new LedgerError('拆分明细保留原单付款信息；调整金额或账户请先撤销拆分');
    const orderReference = db
      .prepare(
        "SELECT 1 FROM pending_orders p, json_each(p.payload,'$.matches') m WHERE json_extract(m.value,'$.id') = ? LIMIT 1"
      )
      .get(editingId);
    if (
      orderReference &&
      (old.amount !== data.amount ||
        old.currency !== data.currency ||
        old.payer !== data.payer ||
        old.account_id !== data.account_id ||
        data.kind !== 'expense')
    )
      throw new LedgerError('这笔扣款已关联订单，请先撤销补充描述再修改付款信息');
    const hasRefund = db.prepare('SELECT 1 FROM expenses WHERE refund_of = ? LIMIT 1').get(editingId);
    if (
      hasRefund &&
      (old.amount !== data.amount ||
        old.currency !== data.currency ||
        old.payer !== data.payer ||
        old.coefficient !== data.coefficient ||
        data.kind !== 'expense')
    )
      throw new LedgerError('已有退款，请先撤销退款后再改金额或分摊规则');
    data.original_description = old.original_description || old.description;
  }
  return data;
}
