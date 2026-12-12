import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { closeMonth, getClose, computeLedger, getSettings } from '@/lib/ledger';
import { apiError, LedgerError } from '@/lib/operations';
import { isValidMonth } from '@/lib/dates';
export async function POST(req: NextRequest) {
  try {
    const b = await req.json();
    return NextResponse.json({ success: true, ledger: closeMonth(getDb(), b.month, b.acceptRate) });
  } catch (e) {
    return apiError(e);
  }
}
export async function DELETE(req: NextRequest) {
  try {
    const month = req.nextUrl.searchParams.get('month');
    if (!isValidMonth(month)) throw new LedgerError('年月无效', 400);
    const db = getDb();
    const c = getClose(db, month);
    if (c?.archived) throw new LedgerError('请先在设置中取消这个月份的归档');
    db.prepare('DELETE FROM month_closes WHERE month = ?').run(month);
    return NextResponse.json({ success: true });
  } catch (e) {
    return apiError(e);
  }
}
// Preview reopening: compare the fixed balance with recalculation using the current monthly rate.
export async function GET(req: NextRequest) {
  const month = req.nextUrl.searchParams.get('month');
  if (!isValidMonth(month)) return NextResponse.json({ error: '年月无效' }, { status: 400 });
  const db = getDb();
  const c = getClose(db, month);
  if (!c) return NextResponse.json({ error: '月份未关账' }, { status: 400 });
  // A rollback-only transaction makes this a read-only preview.
  let preview: unknown;
  const rollback = new Error('preview');
  try {
    db.transaction(() => {
      db.prepare('DELETE FROM month_closes WHERE month = ?').run(month);
      preview = computeLedger(db, getSettings(db).accounting_currency, month).get(month);
      throw rollback;
    })();
  } catch (e) {
    if (e !== rollback) return apiError(e);
  }
  return NextResponse.json({ fixed: JSON.parse(c.snapshot), preview, currency: c.currency });
}
