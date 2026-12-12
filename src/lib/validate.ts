import { CURRENCIES, Currency, ExpenseInput, PAYERS, Payer } from './types';
import { isValidDate, isValidMonth } from './dates';

export type Valid<T> = { ok: true; value: T } | { ok: false; error: string };

/** Validate + normalize an expense payload coming from the client. */
export function validateExpense(body: unknown): Valid<Required<ExpenseInput>> {
  if (!body || typeof body !== 'object') return { ok: false, error: '数据格式错误' };
  const b = body as Record<string, unknown>;

  const payer = b.payer as Payer;
  if (!PAYERS.includes(payer)) return { ok: false, error: '付款人必须是 Yao 或 Yiqing' };

  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount === 0)
    return { ok: false, error: '金额无效（不能为 0；退款可填负数）' };

  const description = String(b.description ?? '').trim();
  if (!description) return { ok: false, error: '请填写款项' };

  const coefficient = b.coefficient === undefined || b.coefficient === '' ? 1 : Number(b.coefficient);
  if (!Number.isFinite(coefficient) || coefficient < 0) return { ok: false, error: '系数无效' };

  const expense_date = b.expense_date ? String(b.expense_date) : null;
  if (expense_date && !isValidDate(expense_date)) return { ok: false, error: `日期无效: ${expense_date}` };

  const expense_month = b.expense_month ? String(b.expense_month) : expense_date?.slice(0, 7);
  if (!isValidMonth(expense_month)) return { ok: false, error: `年月无效: ${expense_month}` };

  const currency = (b.currency ?? 'CNY') as Currency;
  if (!CURRENCIES.includes(currency)) return { ok: false, error: `币种无效: ${currency}` };
  const kind = (b.kind ?? (amount < 0 ? 'refund' : 'expense')) as NonNullable<ExpenseInput['kind']>;
  if (!['expense', 'refund', 'income', 'transfer'].includes(kind!))
    return { ok: false, error: '交易类型无效' };
  if ((kind === 'expense' && amount < 0) || (kind === 'refund' && amount > 0))
    return { ok: false, error: '消费金额为正数，退款金额为负数' };
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 0.00001)
    return { ok: false, error: '金额最多保留两位小数' };
  const account_id = b.account_id ? Number(b.account_id) : null;
  const refund_of = b.refund_of ? Number(b.refund_of) : null;
  if (
    (account_id !== null && (!Number.isSafeInteger(account_id) || account_id <= 0)) ||
    (refund_of !== null && (!Number.isSafeInteger(refund_of) || refund_of <= 0))
  )
    return { ok: false, error: '账户或原消费无效' };

  return {
    ok: true,
    value: {
      payer,
      amount,
      description,
      coefficient: kind === 'income' || kind === 'transfer' ? 0 : coefficient,
      expense_month,
      expense_date,
      currency,
      source: String(b.source ?? 'manual') || 'manual',
      category: String(b.category ?? ''),
      note: String(b.note ?? ''),
      import_hash: b.import_hash ? String(b.import_hash) : null,
      external_id: b.external_id ? String(b.external_id) : null,
      account_id,
      platform: String(b.platform ?? ''),
      original_description: String(b.original_description ?? description),
      kind,
      refund_of,
    },
  };
}

export const INSERT_EXPENSE_SQL = `INSERT INTO expenses
  (payer, amount, description, coefficient, expense_month, expense_date, currency, source, category, note, import_hash, external_id, account_id,platform,original_description,kind,refund_of)
  VALUES (@payer, @amount, @description, @coefficient, @expense_month, @expense_date, @currency, @source, @category, @note, @import_hash, @external_id,@account_id,@platform,@original_description,@kind,@refund_of)`;
