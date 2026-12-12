'use client';

import { useEffect, useState } from 'react';
import { Currency, LedgerMonth } from '@/lib/types';
import { fmtMoney } from '@/lib/money';

interface Props {
  revision?: number;
  currentMonth: string;
  onSelectMonth: (month: string) => void;
}

function balanceLabel(n: number, cur: Currency) {
  if (n > 0.005) return { text: `Yiqing 还 ${fmtMoney(n, cur)}`, cls: 'text-orange-600' };
  if (n < -0.005) return { text: `Yao 还 ${fmtMoney(-n, cur)}`, cls: 'text-green-600' };
  return { text: '已平', cls: 'text-gray-400' };
}

export default function MonthlyOverview({ currentMonth, onSelectMonth, revision }: Props) {
  const [year, setYear] = useState(currentMonth.split('-')[0]);
  const [data, setData] = useState<{ currency: Currency; months: LedgerMonth[] } | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/expenses/summary?year=${year}`)
      .then((r) => r.json())
      .then((d) => !cancelled && setData(d));
    return () => {
      cancelled = true;
    };
  }, [year, revision]);

  const cur = data?.currency ?? 'CNY';
  const months = data?.months ?? [];
  const sum = (k: 'yao' | 'yiqing' | 'net' | 'settled' | 'remaining' | 'count') =>
    months.reduce((s, r) => s + r[k], 0);
  const spend = (m: LedgerMonth) => Object.values(m.byCategory).reduce((s, v) => s + v, 0);

  // 12-month spending bars (raw amounts, both people)
  const byMonth = new Map(months.map((m) => [m.month, m]));
  const allMonths = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const maxSpend = Math.max(1, ...months.map((m) => Math.abs(spend(m))));
  const hovered = hover ? byMonth.get(hover) : null;

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5 mt-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-semibold text-gray-800">年度概览</h2>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setYear(String(Number(year) - 1))}
            className="text-gray-500 hover:text-gray-700 px-2 py-1 rounded hover:bg-gray-100"
          >
            ←
          </button>
          <span className="font-medium text-gray-700 w-16 text-center">{year} 年</span>
          <button
            onClick={() => setYear(String(Number(year) + 1))}
            className="text-gray-500 hover:text-gray-700 px-2 py-1 rounded hover:bg-gray-100"
          >
            →
          </button>
        </div>
      </div>

      {!data ? (
        <div className="text-center py-6 text-gray-400 text-sm">加载中...</div>
      ) : months.length === 0 ? (
        <div className="text-center py-6 text-gray-400 text-sm">{year} 年暂无数据</div>
      ) : (
        <>
          <div className="mb-5">
            <div className="flex items-baseline justify-between mb-2">
              <span className="text-xs text-gray-500">每月净支出（{cur}，绿色为退款净额）</span>
              <span className="text-xs text-gray-600 h-4">
                {hovered ? `${hover}：${fmtMoney(spend(hovered), cur)} · ${hovered.count} 笔` : ''}
              </span>
            </div>
            <div className="flex items-end gap-[2px] h-28 border-b border-gray-200">
              {allMonths.map((m) => {
                const row = byMonth.get(m);
                const h = row ? (Math.abs(spend(row)) / maxSpend) * 100 : 0;
                return (
                  <button
                    key={m}
                    className="flex-1 h-full flex items-end group"
                    onMouseEnter={() => setHover(m)}
                    onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover(m)}
                    onBlur={() => setHover(null)}
                    onClick={() => row && onSelectMonth(m)}
                    aria-label={row ? `${m} 支出 ${fmtMoney(spend(row), cur)}` : `${m} 无数据`}
                  >
                    <div
                      className={`w-full rounded-t-[4px] transition-colors ${row && spend(row) < 0 ? 'bg-green-500' : m === currentMonth ? 'bg-blue-600' : 'bg-blue-400 group-hover:bg-blue-500'}`}
                      style={{ height: `${h}%`, minHeight: row ? 2 : 0 }}
                    />
                  </button>
                );
              })}
            </div>
            <div className="flex gap-[2px] mt-1">
              {allMonths.map((m) => (
                <span key={m} className="flex-1 text-center text-[10px] text-gray-400">
                  {Number(m.slice(5))}
                </span>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 text-gray-500">
                  <th className="text-left pb-2 font-medium">月份</th>
                  <th className="text-right pb-2 font-medium">Yao 付款中对方承担</th>
                  <th className="text-right pb-2 font-medium">Yiqing 付款中对方承担</th>
                  <th className="text-right pb-2 font-medium">差额</th>
                  <th className="text-right pb-2 font-medium">未结清</th>
                  <th className="text-right pb-2 font-medium">笔数</th>
                  <th className="w-12"></th>
                </tr>
              </thead>
              <tbody>
                {months.map((row) => {
                  const net = balanceLabel(row.net, cur);
                  const rem = balanceLabel(row.remaining, cur);
                  const isActive = row.month === currentMonth;
                  return (
                    <tr
                      key={row.month}
                      className={`border-b border-gray-50 ${isActive ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
                    >
                      <td className={`py-2 font-medium ${isActive ? 'text-blue-700' : 'text-gray-700'}`}>
                        {row.month}
                        {row.missingRate && (
                          <span className="ml-1 text-red-500 text-xs" title="缺汇率，部分记录未计入">
                            ⚠
                          </span>
                        )}
                      </td>
                      <td className="py-2 text-right font-mono text-blue-600 whitespace-nowrap">
                        {fmtMoney(row.yao, cur)}
                      </td>
                      <td className="py-2 text-right font-mono text-purple-600 whitespace-nowrap">
                        {fmtMoney(row.yiqing, cur)}
                      </td>
                      <td className={`py-2 text-right font-mono whitespace-nowrap ${net.cls}`}>{net.text}</td>
                      <td className={`py-2 text-right font-mono whitespace-nowrap ${rem.cls}`}>{rem.text}</td>
                      <td className="py-2 text-right text-gray-400">{row.count}</td>
                      <td className="py-2 text-right">
                        <button
                          onClick={() => onSelectMonth(row.month)}
                          className="text-xs text-blue-500 hover:text-blue-700 hover:underline"
                        >
                          查看
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="font-semibold text-gray-700 border-t border-gray-200">
                  <td className="pt-3">全年合计</td>
                  <td className="pt-3 text-right font-mono text-blue-700 whitespace-nowrap">
                    {fmtMoney(sum('yao'), cur)}
                  </td>
                  <td className="pt-3 text-right font-mono text-purple-700 whitespace-nowrap">
                    {fmtMoney(sum('yiqing'), cur)}
                  </td>
                  <td
                    className={`pt-3 text-right font-mono whitespace-nowrap ${balanceLabel(sum('net'), cur).cls}`}
                  >
                    {balanceLabel(sum('net'), cur).text}
                  </td>
                  <td
                    className={`pt-3 text-right font-mono whitespace-nowrap ${balanceLabel(sum('remaining'), cur).cls}`}
                  >
                    {balanceLabel(sum('remaining'), cur).text}
                  </td>
                  <td className="pt-3 text-right text-gray-400">{sum('count')}</td>
                  <td></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
