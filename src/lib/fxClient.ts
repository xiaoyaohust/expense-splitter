'use client';
import { fmtMoney } from './money';
import type { Currency } from './types';

interface RateImpact {
  currency: Currency;
  changes: { month: string; before: number; after: number; wasMissing: boolean; willBeMissing: boolean }[];
}
function describeImpact(data: RateImpact) {
  return data.changes
    .map(
      (x) =>
        `${x.month}：${x.wasMissing ? '原金额不完整' : fmtMoney(x.before, data.currency)} → ${x.willBeMissing ? '缺少汇率，金额将不完整' : fmtMoney(x.after, data.currency)}`
    )
    .join('\n');
}
/** Preview all balances affected by a carried-forward rate before the user applies it. */
export async function updateMonthlyRate(month: string, rate: number, online = false) {
  let proposed = rate;
  let source = 'manual';
  if (online) {
    const r = await fetch('/api/fx-rates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ month, preview: true }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    proposed = d.usd_cny;
    source = `ECB ${d.date}`;
  }
  const r = await fetch(`/api/fx-rates?month=${encodeURIComponent(month)}&rate=${proposed}`);
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  const currency = d.currency as Currency;
  const details = describeImpact(d);
  if (
    !confirm(
      `设置 ${month} 汇率：1 USD = ${proposed} CNY。${details ? `\n受影响月份的未结余额（${currency}）：\n${details}` : '\n未结余额没有变化。'}\n已关账月份保持固定。确认应用？`
    )
  )
    return false;
  const res = await fetch('/api/fx-rates', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ month, usd_cny: proposed, source }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return true;
}

export async function removeMonthlyRate(month: string) {
  const preview = await fetch(`/api/fx-rates?month=${encodeURIComponent(month)}&remove=1`);
  const data = await preview.json();
  if (!preview.ok) throw new Error(data.error);
  if (!confirm(`删除 ${month} 汇率？\n${describeImpact(data) || '未结余额没有变化。'}\n已关账月份保持固定。`))
    return false;
  const response = await fetch(`/api/fx-rates?month=${encodeURIComponent(month)}`, { method: 'DELETE' });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return true;
}
