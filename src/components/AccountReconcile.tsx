'use client';

import { useEffect, useState } from 'react';
import { Account, Currency } from '@/lib/types';
import { fmtMoney } from '@/lib/money';

interface Totals {
  account: Account;
  from: string;
  to: string;
  expenseCount: number;
  expenseTotal: number;
  refundCount: number;
  refundTotal: number;
  otherCount: number;
}

interface Props {
  accountId: number;
  initialFrom: string;
  initialTo: string;
}

export default function AccountReconcile({ accountId, initialFrom, initialTo }: Props) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [data, setData] = useState<Totals | null>(null);
  const [error, setError] = useState('');
  const [expectedCount, setExpectedCount] = useState('');
  const [expectedTotal, setExpectedTotal] = useState('');

  useEffect(() => {
    setFrom(initialFrom);
    setTo(initialTo);
  }, [initialFrom, initialTo, accountId]);

  useEffect(() => {
    if (!from || !to || from > to) return;
    const ctrl = new AbortController();
    setError('');
    fetch(`/api/accounts/reconcile?account_id=${accountId}&from=${from}&to=${to}`, { signal: ctrl.signal })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || '核对失败');
        setData(d);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError((e as Error).message);
      });
    return () => ctrl.abort();
  }, [accountId, from, to]);

  const currency = (data?.account.currency ?? 'CNY') as Currency;
  const countDiff =
    expectedCount.trim() === '' ? null : Number(expectedCount) - (data?.expenseCount ?? 0);
  const totalDiff =
    expectedTotal.trim() === '' ? null : Math.round((Number(expectedTotal) - (data?.expenseTotal ?? 0)) * 100) / 100;
  const mismatch = (countDiff !== null && Math.abs(countDiff) > 0) || (totalDiff !== null && Math.abs(totalDiff) > 0.009);

  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-xs text-gray-500">
        按账单上的起止日期核对，不要用自然月代替。信用卡账单周期经常跨月。这里对比的是消费笔数和消费合计；期末余额需要期初才能验，账本不代猜。
      </p>
      <div className="flex flex-wrap gap-2">
        <label className="flex items-center gap-1 text-xs text-gray-500">
          从
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="border rounded-lg px-2 py-1" />
        </label>
        <label className="flex items-center gap-1 text-xs text-gray-500">
          到
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="border rounded-lg px-2 py-1" />
        </label>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      {data && (
        <div className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-700">
          {data.account.name}：消费 {data.expenseCount} 笔 {fmtMoney(data.expenseTotal, currency)}
          {data.refundCount > 0 && `，退款 ${data.refundCount} 笔 ${fmtMoney(data.refundTotal, currency)}`}
          {data.otherCount > 0 && `，另有 ${data.otherCount} 笔收入/还款不计入消费`}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-xs text-gray-500">
          账单消费笔数
          <input
            inputMode="numeric"
            value={expectedCount}
            onChange={(e) => setExpectedCount(e.target.value)}
            className="border rounded-lg px-2 py-1.5 text-sm"
            placeholder="可空"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-gray-500">
          账单消费合计
          <input
            inputMode="decimal"
            value={expectedTotal}
            onChange={(e) => setExpectedTotal(e.target.value)}
            className="border rounded-lg px-2 py-1.5 text-sm"
            placeholder="可空"
          />
        </label>
      </div>
      {mismatch && data && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          对不上。
          {countDiff !== null && Math.abs(countDiff) > 0 && ` 笔数差 ${countDiff > 0 ? '+' : ''}${countDiff}。`}
          {totalDiff !== null && Math.abs(totalDiff) > 0.009 && ` 金额差 ${fmtMoney(totalDiff, currency)}。`}
          可能还有没导入的扣款，或日期不在这个周期里。
        </p>
      )}
      {!mismatch && (expectedCount.trim() || expectedTotal.trim()) && data && (
        <p className="text-xs text-green-700">已填写的笔数和金额与账本一致。</p>
      )}
    </div>
  );
}
