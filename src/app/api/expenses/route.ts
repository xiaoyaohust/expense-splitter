import { NextRequest, NextResponse } from 'next/server';
import { EXPENSE_SELECT, getDb } from '@/lib/db';
import { INSERT_EXPENSE_SQL } from '@/lib/validate';
import { prepareExpense } from '@/lib/expenses';
import { apiError, recordOperation } from '@/lib/operations';
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const where = ['is_split = 0'];
  const args: (string | number)[] = [];
  if (sp.get('archived') !== '1' && !sp.get('month')) where.push('archived = 0');
  const month = sp.get('month');
  if (month) {
    where.push('expense_month = ?');
    args.push(month);
  }
  const id = sp.get('id');
  if (id) {
    where.push('id = ?');
    args.push(Number(id));
  }
  const q = sp.get('q')?.trim();
  if (q) {
    const compact = q.replace(/[$¥￥,\s]/g, '');
    const asNum = Number(compact);
    const text = '(description LIKE ? OR note LIKE ? OR original_description LIKE ? OR category LIKE ? OR external_id LIKE ? OR platform LIKE ?)';
    const likes = Array(6).fill(`%${q}%`);
    if (Number.isFinite(asNum) && asNum !== 0 && compact.length < 8 && !q.includes('-')) {
      where.push(`${text} OR ABS(ABS(amount) - ?) < 0.01`);
      args.push(...likes, Math.abs(asNum));
    } else {
      where.push(text);
      args.push(...likes);
    }
  }
  for (const key of ['payer', 'category', 'source', 'currency', 'account_id', 'kind'] as const) {
    const v = sp.get(key);
    if (v) {
      where.push(`${key} = ?`);
      args.push(v);
    }
  }
  const limitParam = Number(sp.get('limit'));
  const limit = Number.isInteger(limitParam) && limitParam > 0 ? Math.min(limitParam, 2000) : 2000;
  return NextResponse.json(
    getDb()
      .prepare(
        `${EXPENSE_SELECT} WHERE ${where.join(' AND ')} ORDER BY expense_month DESC,expense_date DESC,id DESC LIMIT ?`
      )
      .all(...args, limit)
  );
}
export async function POST(req: NextRequest) {
  try {
    const db = getDb();
    const b = await req.json();
    const op = recordOperation(db, 'add', '手动录入', {}, () => {
      const v = prepareExpense(db, b);
      const r = db.prepare(INSERT_EXPENSE_SQL).run(v);
      return db.prepare(`${EXPENSE_SELECT} WHERE id = ?`).get(r.lastInsertRowid);
    });
    return NextResponse.json({ ...(op.value as object), operationId: op.operationId }, { status: 201 });
  } catch (e) {
    return apiError(e);
  }
}
