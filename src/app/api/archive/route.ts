import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { archiveExpired } from '@/lib/ledger';
import { saveBackup } from '@/lib/backup';
import { apiError, LedgerError } from '@/lib/operations';
import { isValidMonth } from '@/lib/dates';
export async function GET() {
  return NextResponse.json(
    getDb().prepare('SELECT month,closed_at FROM month_closes WHERE archived = 1 ORDER BY month').all()
  );
}
export async function POST() {
  try {
    const db = getDb();
    const backup = saveBackup(db, 'before-archive');
    return NextResponse.json({ success: true, count: archiveExpired(db), backup });
  } catch (e) {
    return apiError(e);
  }
}
export async function DELETE(req: NextRequest) {
  try {
    const month = req.nextUrl.searchParams.get('month');
    if (!isValidMonth(month)) throw new LedgerError('年月无效', 400);
    const db = getDb();
    db.transaction(() => {
      db.prepare('UPDATE month_closes SET archived = 0 WHERE month = ?').run(month);
      db.prepare('UPDATE expenses SET archived = 0 WHERE expense_month = ?').run(month);
    })();
    return NextResponse.json({ success: true });
  } catch (e) {
    return apiError(e);
  }
}
