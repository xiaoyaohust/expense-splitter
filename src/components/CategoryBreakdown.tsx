'use client';

import { Currency } from '@/lib/types';
import { fmtMoney } from '@/lib/money';

interface Props {
  byCategory: Record<string, number>;
  currency: Currency;
}

/** Spending by category (raw amounts, before coefficient), one hue, sorted by size. */
export default function CategoryBreakdown({ byCategory, currency }: Props) {
  const entries = Object.entries(byCategory)
    .filter(([, v]) => Math.abs(v) > 0.005)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  if (entries.length === 0) return null;
  const max = Math.abs(entries[0][1]);
  const total = entries.reduce((s, [, v]) => s + v, 0);

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 mb-6">
      <div className="flex items-baseline justify-between mb-3">
        <h3 className="font-semibold text-gray-700 text-sm">本月类别支出</h3>
        <span className="text-xs text-gray-400">
          消费减退款，净额 {fmtMoney(total, currency)}；绿色为退款净额
        </span>
      </div>
      <div className="flex flex-col gap-1.5" role="list">
        {entries.map(([cat, v]) => {
          return (
            <div
              key={cat}
              role="listitem"
              className="group grid grid-cols-[4.5rem_1fr_auto] items-center gap-3 rounded px-1 -mx-1 hover:bg-gray-50"
              title={`${cat}: ${fmtMoney(v, currency)}${v < 0 ? '（退款多于消费）' : ''}`}
            >
              <span className="text-xs text-gray-600 truncate">{cat}</span>
              <div className="h-3 relative">
                <div
                  className={`h-3 rounded-r-[4px] transition-colors ${v < 0 ? 'bg-green-500' : 'bg-blue-500 group-hover:bg-blue-600'}`}
                  style={{ width: `${Math.max((Math.abs(v) / max) * 100, 1)}%` }}
                />
              </div>
              <span className="text-xs font-mono text-gray-700 whitespace-nowrap">
                {fmtMoney(v, currency)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
