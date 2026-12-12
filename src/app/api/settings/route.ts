import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getSettings, archiveExpired } from '@/lib/ledger';
import { apiError, LedgerError } from '@/lib/operations';
import { saveBackup } from '@/lib/backup';
export const dynamic = 'force-dynamic';
export async function GET() {
  const db = getDb();
  return NextResponse.json({
    settings: getSettings(db),
    categories: db.prepare('SELECT * FROM categories ORDER BY sort,name').all(),
  });
}
export async function PUT(req: NextRequest) {
  try {
    const b = await req.json();
    const db = getDb();
    if (b.settlement_currency !== undefined && !['CNY', 'USD'].includes(b.settlement_currency))
      throw new LedgerError('币种无效', 400);
    if (
      b.retention_months !== undefined &&
      (!Number.isInteger(Number(b.retention_months)) || Number(b.retention_months) < 0)
    )
      throw new LedgerError('保留月数无效', 400);
    db.transaction(() => {
      const stmt = db.prepare(
        'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
      );
      if (b.settlement_currency !== undefined) stmt.run('settlement_currency', b.settlement_currency);
      if (b.retention_months !== undefined) stmt.run('retention_months', String(b.retention_months));
    })();
    return NextResponse.json({ success: true, settings: getSettings(db) });
  } catch (e) {
    return apiError(e);
  }
}
// Backward-compatible endpoint: old "delete expired" clients now archive safely.
export async function DELETE() {
  try {
    const db = getDb();
    const backup = saveBackup(db, 'before-archive');
    return NextResponse.json({ success: true, count: archiveExpired(db), backup });
  } catch (e) {
    return apiError(e);
  }
}
