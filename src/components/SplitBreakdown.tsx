'use client';

import { Expense, Currency } from '@/lib/types';
import { fmtMoney } from '@/lib/money';
import { splitTotals } from '@/lib/splitView';

interface Props {
  expenses: Expense[];
  currency: Currency;
  usdCny: number | null;
}

export default function SplitBreakdown({ expenses, currency, usdCny }: Props) {
  const totals = splitTotals(expenses, currency, usdCny);
  const spend = Math.abs(totals.personal) + Math.abs(totals.shared);
  if (spend < 0.005 && totals.paid.Yao === 0 && totals.paid.Yiqing === 0) return null;
  const max = Math.max(Math.abs(totals.personal), Math.abs(totals.shared), 1);
  const bars = [
    ['个人（自己承担）', totals.personal],
    ['共同（对方有承担）', totals.shared],
  ] as const;
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 mb-6">
      <div className="flex items-baseline justify-between mb-3 gap-3">
        <h3 className="font-semibold text-gray-700 text-sm">本月分摊</h3>
        <span className="text-xs text-gray-400">消费减退款，按显示币种</span>
      </div>
      <div className="flex flex-col gap-1.5 mb-4">
        {bars.map(([label, v]) => (
          <div key={label} className="grid grid-cols-[7.5rem_1fr_auto] items-center gap-3">
            <span className="text-xs text-gray-600 truncate">{label}</span>
            <div className="h-3">
              <div
                className={`h-3 rounded-r-[4px] ${v < 0 ? 'bg-green-500' : 'bg-indigo-500'}`}
                style={{ width: `${Math.max((Math.abs(v) / max) * 100, v ? 1 : 0)}%` }}
              />
            </div>
            <span className="text-xs font-mono text-gray-700">{fmtMoney(v, currency)}</span>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3 text-xs">
        {(['Yao', 'Yiqing'] as const).map((p) => (
          <div key={p} className="rounded-lg bg-gray-50 px-3 py-2">
            <div className="font-medium text-gray-700 mb-1">{p}</div>
            <div className="text-gray-500">实际垫付 {fmtMoney(totals.paid[p], currency)}</div>
            <div className="text-gray-500">应当承担 {fmtMoney(totals.share[p], currency)}</div>
          </div>
        ))}
      </div>
      {totals.missingRate && <p className="text-xs text-amber-700 mt-2">有外币缺少汇率，分摊合计不完整。</p>}
    </div>
  );
}
