import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { CURRENCIES, PAYERS, Recurring } from '@/lib/types';
import { apiError, assertOpen, recordOperation } from '@/lib/operations';
import { isValidMonth, pad2 } from '@/lib/dates';
import { round2 } from '@/lib/money';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM recurring ORDER BY id').all() as Recurring[];
  const month = req.nextUrl.searchParams.get('month');
  if (!isValidMonth(month)) return NextResponse.json(rows);
  return NextResponse.json(
    rows.map((r) => {
      const generated = db
        .prepare('SELECT 1 FROM expenses WHERE recurring_id = ? AND expense_month = ?')
        .get(r.id, month);
      const last = db
        .prepare(
          'SELECT amount FROM expenses WHERE recurring_id = ? AND expense_month < ? ORDER BY expense_month DESC, id DESC LIMIT 1'
        )
        .get(r.id, month) as { amount: number } | undefined;
      return { ...r, generated: generated ? 1 : 0, last_amount: last?.amount ?? null };
    })
  );
}

function validate(b: Record<string, unknown>) {
  if (!PAYERS.includes(b.payer as never)) return '付款人无效';
  if (!Number.isFinite(Number(b.amount)) || Number(b.amount) === 0) return '金额无效';
  if (!String(b.description ?? '').trim()) return '请填写款项';
  if (!CURRENCIES.includes(b.currency as never)) return '币种无效';
  if (!Number.isFinite(Number(b.coefficient ?? 1)) || Number(b.coefficient ?? 1) < 0) return '承担比例无效';
  const day = Number(b.day_of_month ?? 1);
  if (!Number.isInteger(day) || day < 1 || day > 31) return '日期需在 1–31';
  return null;
}

// POST: create template, or { action: 'generate', month } to create this month's records
export async function POST(req: NextRequest) {
  const b = await req.json();
  const db = getDb();

  try {
    if (b.action === 'generate') {
      assertOpen(db, b.month);
      if (!isValidMonth(b.month)) return NextResponse.json({ error: '年月无效' }, { status: 400 });
      const month = b.month as string;
      const pending = db
        .prepare(
          `SELECT * FROM recurring r WHERE r.active = 1 AND NOT EXISTS
           (SELECT 1 FROM expenses e WHERE e.recurring_id = r.id AND e.expense_month = ?)`
        )
        .all(month) as Recurring[];
      const overrides = new Map<number, number>();
      if (Array.isArray(b.items)) {
        for (const item of b.items as { id?: unknown; amount?: unknown }[]) {
          const id = Number(item.id);
          const amount = round2(Number(item.amount));
          if (!Number.isSafeInteger(id) || !Number.isFinite(amount) || amount === 0)
            return NextResponse.json({ error: '确认金额无效' }, { status: 400 });
          overrides.set(id, amount);
        }
      }
      const selected = overrides.size ? pending.filter((r) => overrides.has(r.id)) : pending;
      if (overrides.size && selected.length !== overrides.size)
        return NextResponse.json({ error: '有周期账单本月已生成或不存在' }, { status: 400 });
      const [y, m] = month.split('-').map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      const ins = db.prepare(
        `INSERT INTO expenses (payer, amount, description, coefficient, expense_month, expense_date, currency, source, category, recurring_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      recordOperation(db, 'recurring', '生成周期账单', { month }, () => {
        for (const r of selected) {
          const date = `${month}-${pad2(Math.min(r.day_of_month, lastDay))}`;
          ins.run(
            r.payer,
            overrides.get(r.id) ?? r.amount,
            r.description,
            r.coefficient,
            month,
            date,
            r.currency,
            r.source,
            r.category,
            r.id
          );
        }
      });
      return NextResponse.json({ success: true, count: selected.length });
    }

    const err = validate(b);
    if (err) return NextResponse.json({ error: err }, { status: 400 });
    db.prepare(
      `INSERT INTO recurring (payer, amount, currency, description, category, coefficient, source, day_of_month, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(
      b.payer,
      Number(b.amount),
      b.currency,
      String(b.description).trim(),
      String(b.category ?? ''),
      Number(b.coefficient ?? 1),
      String(b.source || 'recurring'),
      Number(b.day_of_month ?? 1)
    );
    return NextResponse.json({ success: true }, { status: 201 });
  } catch (e) {
    return apiError(e);
  }
}

// PUT { id, active }
export async function PUT(req: NextRequest) {
  const b = await req.json();
  getDb()
    .prepare('UPDATE recurring SET active = ? WHERE id = ?')
    .run(b.active ? 1 : 0, Number(b.id));
  return NextResponse.json({ success: true });
}

export async function DELETE(req: NextRequest) {
  const id = Number(req.nextUrl.searchParams.get('id'));
  getDb().prepare('DELETE FROM recurring WHERE id = ?').run(id);
  return NextResponse.json({ success: true });
}
