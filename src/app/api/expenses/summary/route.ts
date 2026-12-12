import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { computeLedger, getSettings } from '@/lib/ledger';

// GET /api/expenses/summary?year=YYYY  -> per-month ledger in the settlement currency
export async function GET(req: NextRequest) {
  const year = req.nextUrl.searchParams.get('year') || new Date().getFullYear().toString();
  const db = getDb();
  const settings = getSettings(db);
  const ledger = computeLedger(db, settings.settlement_currency, `${year}-`);
  const months = [...ledger.values()].sort((a, b) => a.month.localeCompare(b.month));
  return NextResponse.json({ currency: settings.settlement_currency, months });
}
