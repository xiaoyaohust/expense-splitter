import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { computeLedger, getSettings, getAllRates } from '@/lib/ledger';
import { apiError, assertOpen } from '@/lib/operations';
import { currentMonth, isValidMonth, todayStr } from '@/lib/dates';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const month = req.nextUrl.searchParams.get('month'),
    rate = Number(req.nextUrl.searchParams.get('rate'));
  const remove = req.nextUrl.searchParams.get('remove') === '1';
  if (month) {
    if (!isValidMonth(month) || (!remove && (!Number.isFinite(rate) || rate <= 0)))
      return NextResponse.json({ error: '年月或汇率无效' }, { status: 400 });
    const db = getDb();
    const currency = getSettings(db).accounting_currency;
    const before = computeLedger(db, currency);
    let after = before;
    const rollback = new Error('preview');
    try {
      assertOpen(db, month);
      db.transaction(() => {
        if (remove) db.prepare('DELETE FROM fx_rates WHERE month = ?').run(month);
        else
          db.prepare(
            'INSERT INTO fx_rates (month,usd_cny) VALUES (?,?) ON CONFLICT(month) DO UPDATE SET usd_cny=excluded.usd_cny'
          ).run(month, rate);
        after = computeLedger(db, currency);
        throw rollback;
      })();
    } catch (e) {
      if (e !== rollback) return apiError(e);
    }
    const changes = [...after.values()]
      .filter(
        (x) =>
          Math.abs(x.remaining - (before.get(x.month)?.remaining ?? 0)) >= 0.005 ||
          x.missingRate !== before.get(x.month)?.missingRate
      )
      .map((x) => ({
        month: x.month,
        before: before.get(x.month)?.remaining ?? 0,
        after: x.remaining,
        wasMissing: before.get(x.month)?.missingRate ?? false,
        willBeMissing: x.missingRate,
      }));
    return NextResponse.json({ currency, changes });
  }
  return NextResponse.json(getAllRates(getDb()));
}

// PUT { month, usd_cny }  — set a month's USD→CNY rate by hand
export async function PUT(req: NextRequest) {
  try {
    const { month, usd_cny, source } = await req.json();
    const rate = Number(usd_cny);
    if (!isValidMonth(month)) return NextResponse.json({ error: '年月无效' }, { status: 400 });
    if (!Number.isFinite(rate) || rate <= 0) return NextResponse.json({ error: '汇率无效' }, { status: 400 });
    assertOpen(getDb(), month);
    getDb()
      .prepare(
        `INSERT INTO fx_rates (month, usd_cny, source, updated_at) VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(month) DO UPDATE SET usd_cny = excluded.usd_cny, source = excluded.source, updated_at = datetime('now')`
      )
      .run(month, rate, String(source ?? 'manual'));
    return NextResponse.json({ success: true });
  } catch (e) {
    return apiError(e);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const month = req.nextUrl.searchParams.get('month');
    if (month) assertOpen(getDb(), month);
    getDb().prepare('DELETE FROM fx_rates WHERE month = ?').run(month);
    return NextResponse.json({ success: true });
  } catch (e) {
    return apiError(e);
  }
}

// POST { month }  — fetch the ECB reference rate (via frankfurter.dev) for the month's last day
// (or today for the current month). Only a date is sent; no personal data leaves the machine.
export async function POST(req: NextRequest) {
  const { month, preview } = await req.json();
  if (!isValidMonth(month)) return NextResponse.json({ error: '年月无效' }, { status: 400 });

  try {
    assertOpen(getDb(), month);
  } catch (e) {
    return apiError(e);
  }
  let date: string;
  if (month >= currentMonth()) {
    date = todayStr();
  } else {
    const [y, m] = month.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    date = `${month}-${String(last).padStart(2, '0')}`;
  }

  try {
    const res = await fetch(`https://api.frankfurter.dev/v1/${date}?base=USD&symbols=CNY`, {
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { rates?: { CNY?: number }; date?: string };
    const rate = Number(data.rates?.CNY);
    if (!Number.isFinite(rate) || rate <= 0) throw new Error('响应中没有有效的 CNY 汇率');
    if (preview) return NextResponse.json({ usd_cny: rate, date: data.date ?? date });
    getDb()
      .prepare(
        `INSERT INTO fx_rates (month, usd_cny, source, updated_at) VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(month) DO UPDATE SET usd_cny = excluded.usd_cny, source = excluded.source, updated_at = datetime('now')`
      )
      .run(month, rate, `ECB ${data.date ?? date}`);
    return NextResponse.json({ success: true, usd_cny: rate, date: data.date ?? date });
  } catch (e) {
    if ((e as Error).message.includes('MONTH_CLOSED')) return apiError(e);
    return NextResponse.json({ error: `获取汇率失败: ${(e as Error).message}，请手动填写` }, { status: 502 });
  }
}
