import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { apiError, LedgerError } from '@/lib/operations';

export async function GET() {
  return NextResponse.json(
    getDb().prepare('SELECT id, keyword, category, coefficient, rename_to, auto_skip FROM merchant_rules ORDER BY id DESC').all()
  );
}

export async function POST(req: NextRequest) {
  try {
    const b = await req.json();
    const keyword = String(b.keyword ?? '').trim();
    if (!keyword) throw new LedgerError('请填写商户关键词', 400);
    const category = String(b.category ?? '').trim();
    const rename_to = String(b.rename_to ?? '').trim();
    const auto_skip = b.auto_skip ? 1 : 0;
    let coefficient: number | null = null;
    if (b.coefficient !== '' && b.coefficient !== null && b.coefficient !== undefined) {
      const c = Number(b.coefficient);
      if (!Number.isFinite(c) || c < 0) throw new LedgerError('对方承担比例须为不小于 0 的数字', 400);
      coefficient = c;
    }
    const db = getDb();
    db.prepare(
      `INSERT INTO merchant_rules (keyword, category, coefficient, rename_to, auto_skip)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(keyword) DO UPDATE SET
         category = excluded.category,
         coefficient = excluded.coefficient,
         rename_to = excluded.rename_to,
         auto_skip = excluded.auto_skip`
    ).run(keyword, category, coefficient, rename_to, auto_skip);
    const saved = db
      .prepare('SELECT id, keyword, category, coefficient, rename_to, auto_skip FROM merchant_rules WHERE keyword = ?')
      .get(keyword);
    return NextResponse.json(saved, { status: 201 });
  } catch (e) {
    return apiError(e);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const id = Number(req.nextUrl.searchParams.get('id'));
    if (!id) throw new LedgerError('缺少规则 ID', 400);
    getDb().prepare('DELETE FROM merchant_rules WHERE id = ?').run(id);
    return NextResponse.json({ success: true });
  } catch (e) {
    return apiError(e);
  }
}
