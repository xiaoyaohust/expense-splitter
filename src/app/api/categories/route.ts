import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';

// POST { name, default_coefficient | null } — add or update a category
export async function POST(req: NextRequest) {
  const b = await req.json();
  const name = String(b.name ?? '').trim();
  if (!name) return NextResponse.json({ error: '请填写类别名' }, { status: 400 });
  const coef = b.default_coefficient === null || b.default_coefficient === '' || b.default_coefficient === undefined ? null : Number(b.default_coefficient);
  if (coef !== null && (!Number.isFinite(coef) || coef < 0)) return NextResponse.json({ error: '系数无效' }, { status: 400 });
  const db = getDb();
  const maxSort = (db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM categories').get() as { m: number }).m;
  db.prepare(
    `INSERT INTO categories (name, default_coefficient, sort) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET default_coefficient = excluded.default_coefficient`
  ).run(name, coef, maxSort + 1);
  return NextResponse.json({ success: true });
}

export async function DELETE(req: NextRequest) {
  const name = req.nextUrl.searchParams.get('name');
  getDb().prepare('DELETE FROM categories WHERE name = ?').run(name);
  return NextResponse.json({ success: true });
}
