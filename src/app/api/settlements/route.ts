import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { CURRENCIES, PAYERS } from '@/lib/types';
import { isValidDate, isValidMonth, todayStr } from '@/lib/dates';
import { apiError, assertOpen, LedgerError, recordOperation } from '@/lib/operations';
import { computeLedger, getSettings, monthRate } from '@/lib/ledger';
import { convert, round2 } from '@/lib/money';
export async function POST(req: NextRequest) {
  try {
    const b = await req.json();
    const amount = round2(Number(b.amount));
    const db = getDb();
    if (
      !isValidMonth(b.month) ||
      !PAYERS.includes(b.from_payer) ||
      !PAYERS.includes(b.to_payer) ||
      b.from_payer === b.to_payer ||
      !CURRENCIES.includes(b.currency) ||
      !Number.isFinite(amount) ||
      amount <= 0
    )
      throw new LedgerError('请检查年月、转账双方、金额和币种', 400);
    const op = recordOperation(db, 'settlement', '记录还款', {}, () => {
      assertOpen(db, b.month);
      const base = getSettings(db).accounting_currency;
      if (convert(amount, b.currency, base, monthRate(db, b.month).rate) === null)
        throw new LedgerError('请先设置本月汇率，再记录跨币种还款');
      if (b.clearMonth) {
        const balance = computeLedger(db, base, b.month).get(b.month);
        if (balance?.missingRate) throw new LedgerError('本月缺少汇率，不能把不完整的汇总标记为结清');
        const paid =
          convert(amount, b.currency, base, monthRate(db, b.month).rate)! *
          (b.from_payer === 'Yiqing' ? 1 : -1);
        if (!balance || Math.abs(round2(paid) - balance.remaining) > 0.005)
          throw new LedgerError('账单余额已变化或换算存在尾差，请刷新后重试，或记录实际还款金额');
      }
      return db
        .prepare(
          'INSERT INTO settlements (month,from_payer,to_payer,amount,currency,settle_date,note) VALUES (?,?,?,?,?,?,?)'
        )
        .run(
          b.month,
          b.from_payer,
          b.to_payer,
          amount,
          b.currency,
          b.settle_date && isValidDate(b.settle_date) ? b.settle_date : todayStr(),
          String(b.note ?? '')
        );
    });
    return NextResponse.json({ success: true, operationId: op.operationId }, { status: 201 });
  } catch (e) {
    return apiError(e);
  }
}
export async function DELETE(req: NextRequest) {
  try {
    const id = Number(req.nextUrl.searchParams.get('id'));
    const db = getDb();
    recordOperation(db, 'settlement-delete', '删除还款记录', {}, () => {
      const row = db.prepare('SELECT month FROM settlements WHERE id = ?').get(id) as
        { month: string } | undefined;
      if (!row) throw new LedgerError('还款记录不存在', 404);
      assertOpen(db, row.month);
      db.prepare('DELETE FROM settlements WHERE id = ?').run(id);
    });
    return NextResponse.json({ success: true });
  } catch (e) {
    return apiError(e);
  }
}
