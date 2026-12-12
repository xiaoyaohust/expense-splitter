'use client';

import { useEffect, useState } from 'react';
import { Currency, Recurring } from '@/lib/types';
import { fmtMoney } from '@/lib/money';
import Modal from './Modal';

interface Item extends Recurring {
  generated?: number;
  last_amount?: number | null;
}

interface Props {
  month: string;
  onClose: () => void;
  onDone: (message: string) => void;
}

export default function RecurringConfirm({ month, onClose, onDone }: Props) {
  const [items, setItems] = useState<Item[]>([]);
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`/api/recurring?month=${month}`)
      .then((r) => r.json())
      .then((rows: Item[]) => {
        const pending = rows.filter((r) => r.active && !r.generated);
        setItems(pending);
        setAmounts(
          Object.fromEntries(pending.map((r) => [r.id, String(r.last_amount ?? r.amount)]))
        );
      })
      .catch((e) => setError((e as Error).message));
  }, [month]);

  function useTemplate() {
    setAmounts(Object.fromEntries(items.map((r) => [r.id, String(r.amount)])));
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/recurring', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate',
          month,
          items: items.map((r) => ({ id: r.id, amount: Number(amounts[r.id]) })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      onDone(`已入账 ${data.count} 条周期账单`);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`${month} 确认周期账单`} onClose={onClose}>
      <div className="p-4 sm:p-6 flex flex-col gap-3 text-sm">
        <p className="text-xs text-gray-500">
          金额先带出上次入账，房租等固定项直接确认；水电、话费改完再入账。不会重复生成。
        </p>
        {items.length === 0 ? (
          <p className="text-gray-400 text-sm">本月没有待生成的周期账单。</p>
        ) : (
          items.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-2">
              <span className="w-16 text-xs text-gray-400">每月{r.day_of_month}日</span>
              <span className="w-16">{r.payer}</span>
              <span className="flex-1 min-w-[8rem] truncate">{r.description}</span>
              <span className="text-xs text-gray-400">
                模板 {fmtMoney(r.amount, r.currency as Currency)}
                {r.last_amount != null && r.last_amount !== r.amount
                  ? ` · 上次 ${fmtMoney(r.last_amount, r.currency as Currency)}`
                  : ''}
              </span>
              <input
                aria-label={`${r.description} 金额`}
                type="number"
                step="0.01"
                value={amounts[r.id] ?? ''}
                onChange={(e) => setAmounts((prev) => ({ ...prev, [r.id]: e.target.value }))}
                className="border rounded-lg px-2 py-1 w-28 text-right"
              />
            </div>
          ))
        )}
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={useTemplate} className="text-xs text-gray-500 hover:text-gray-800">
            全部用模板金额
          </button>
          <button
            type="button"
            disabled={busy || items.length === 0}
            onClick={save}
            className="bg-blue-600 text-white rounded-lg px-4 py-1.5 text-sm disabled:opacity-40"
          >
            {busy ? '入账中...' : '确认入账'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
