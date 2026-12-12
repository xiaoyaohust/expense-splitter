import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { CURRENCIES, PAYERS } from '@/lib/types';
import { apiError, LedgerError } from '@/lib/operations';
export async function GET() {
  return NextResponse.json(getDb().prepare('SELECT * FROM accounts ORDER BY active DESC,id').all());
}
export async function POST(req: NextRequest) {
  try {
    const b = await req.json();
    if (!String(b.name ?? '').trim() || !PAYERS.includes(b.payer) || !CURRENCIES.includes(b.currency))
      throw new LedgerError('请填写账户名称、所属人和币种', 400);
    const result = getDb()
      .prepare('INSERT INTO accounts (name,payer,currency,channel) VALUES (?,?,?,?)')
      .run(String(b.name).trim(), b.payer, b.currency, String(b.channel || 'bank'));
    return NextResponse.json({ id: Number(result.lastInsertRowid) }, { status: 201 });
  } catch (e) {
    return apiError(e);
  }
}
export async function PUT(req: NextRequest) {
  try {
    const b = await req.json();
    const db = getDb();
    if (b.name !== undefined) {
      if (!String(b.name).trim()) throw new LedgerError('账户名不能为空', 400);
      db.prepare('UPDATE accounts SET name = ? WHERE id = ?').run(String(b.name).trim(), Number(b.id));
    }
    if (b.active !== undefined)
      db.prepare('UPDATE accounts SET active = ? WHERE id = ?').run(b.active ? 1 : 0, Number(b.id));
    return NextResponse.json({ success: true });
  } catch (e) {
    return apiError(e);
  }
}
