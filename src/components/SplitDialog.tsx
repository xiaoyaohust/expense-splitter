'use client';

import { useState } from 'react';
import { Category, Expense, PAYERS, Payer } from '@/lib/types';
import { fmtMoney, round2 } from '@/lib/money';
import Modal from './Modal';

interface Part {
  amount: string;
  payer: Payer;
  coefficient: string;
  description: string;
  category: string;
}

interface Props {
  expense: Expense;
  categories: Category[];
  initialParts?: { description: string; amount: number; coefficient?: number; category?: string }[];
  onClose: () => void;
  onDone: () => void;
}

const cell =
  'border border-gray-300 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white';

export default function SplitDialog({ expense, categories, initialParts, onClose, onDone }: Props) {
  const [parts, setParts] = useState<Part[]>(() => {
    const base = {
      payer: expense.payer,
      coefficient: String(expense.coefficient),
      category: expense.category,
    };
    if (initialParts && initialParts.length >= 2) {
      return initialParts.map((ip) => ({
        payer: expense.payer,
        amount: String(round2(ip.amount)),
        coefficient: String(ip.coefficient ?? expense.coefficient),
        description: ip.description || expense.description,
        category: ip.category ?? expense.category,
      }));
    }
    const half = round2(expense.amount / 2);
    return [
      { ...base, amount: String(half), description: expense.description },
      { ...base, amount: String(round2(expense.amount - half)), description: expense.description },
    ];
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const sum = parts.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
  const diff = round2(expense.amount - sum);

  function update(i: number, patch: Partial<Part>) {
    setParts((prev) => prev.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  }

  /** Proportionally allocate remaining tax / delivery / tip / discount across positive-subtotal rows. */
  function allocateProportionally() {
    const positiveIdxs = parts
      .map((p, idx) => ({ idx, val: parseFloat(p.amount) || 0 }))
      .filter((x) => x.val > 0);
    const baseSum = positiveIdxs.reduce((s, x) => s + x.val, 0);
    if (baseSum <= 0 || positiveIdxs.length === 0) return;

    const targetCents = Math.round(expense.amount * 100);
    const allocated = new Map<number, number>();
    let runningCents = 0;
    let largestIdx = positiveIdxs[0].idx;
    let largestVal = positiveIdxs[0].val;

    for (const x of positiveIdxs) {
      const cents = Math.round((x.val / baseSum) * targetCents);
      allocated.set(x.idx, cents);
      runningCents += cents;
      if (x.val > largestVal) {
        largestVal = x.val;
        largestIdx = x.idx;
      }
    }
    // Absorb rounding residual (e.g. ±1 cent) into the largest item.
    allocated.set(largestIdx, (allocated.get(largestIdx) ?? 0) + (targetCents - runningCents));

    setParts((prev) =>
      prev.map((p, i) =>
        allocated.has(i) ? { ...p, amount: ((allocated.get(i) ?? 0) / 100).toFixed(2) } : p
      )
    );
  }

  async function save() {
    setError('');
    setSaving(true);
    try {
      const res = await fetch(`/api/expenses/${expense.id}/split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parts: parts.map((p) => ({
            ...p,
            amount: parseFloat(p.amount),
            coefficient: parseFloat(p.coefficient),
          })),
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="拆分账单" onClose={onClose} wide>
      <div className="p-4 sm:p-6 flex flex-col gap-4">
        <div className="text-sm text-gray-600">
          原记录：{expense.description} · {fmtMoney(expense.amount, expense.currency)}
          <span className="text-gray-400">
            （例如一个 Amazon 订单里有共用和个人的东西，保留实际付款人，分别设置对方承担比例与类别）
          </span>
        </div>
        <div className="flex flex-col gap-2">
          {parts.map((p, i) => (
            <div
              key={i}
              className="grid grid-cols-2 sm:grid-cols-[1fr_7rem_6rem_5rem_7rem_auto] gap-2 items-center"
            >
              <input
                className={`${cell} col-span-2 sm:col-span-1`}
                value={p.description}
                onChange={(e) => update(i, { description: e.target.value })}
              />
              <input
                className={cell}
                type="number"
                step="0.01"
                value={p.amount}
                onChange={(e) => update(i, { amount: e.target.value })}
              />
              <select
                disabled
                aria-label="实际付款人"
                className={cell}
                value={p.payer}
                onChange={(e) => update(i, { payer: e.target.value as Payer })}
              >
                {PAYERS.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <input
                className={cell}
                type="number"
                step="0.01"
                min="0"
                value={p.coefficient}
                title="对方承担比例：0 我承担，0.5 平分，1 对方承担"
                onChange={(e) => update(i, { coefficient: e.target.value })}
              />
              <select
                className={cell}
                value={p.category}
                onChange={(e) => update(i, { category: e.target.value })}
              >
                <option value="">未分类</option>
                {categories.map((c) => (
                  <option key={c.name}>{c.name}</option>
                ))}
              </select>
              <button
                onClick={() => setParts((prev) => prev.filter((_, j) => j !== i))}
                disabled={parts.length <= 2}
                className="text-gray-400 hover:text-red-500 disabled:opacity-30 text-lg"
                aria-label="删除这一笔"
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-3 flex-wrap">
            <button
              onClick={() =>
                setParts((prev) => [
                  ...prev,
                  {
                    amount: diff > 0 ? String(diff) : '',
                    payer: expense.payer,
                    coefficient: String(expense.coefficient),
                    description: expense.description,
                    category: expense.category,
                  },
                ])
              }
              className="text-sm text-blue-600 hover:underline"
            >
              + 再加一笔
            </button>
            {Math.abs(diff) >= 0.005 && sum > 0 && (
              <button
                type="button"
                onClick={allocateProportionally}
                className="text-xs bg-amber-50 text-amber-800 border border-amber-300 hover:bg-amber-100 rounded-lg px-2.5 py-1"
                title="按当前各项小计的比例分摊剩余差额（适用于外卖税费/配送费/小费或满减折扣）"
              >
                按小计比例分摊差额 ({diff > 0 ? '+' : ''}
                {fmtMoney(diff, expense.currency)})
              </button>
            )}
          </div>
          <div className={`text-sm ${Math.abs(diff) < 0.005 ? 'text-green-600' : 'text-red-600'}`}>
            合计 {fmtMoney(sum, expense.currency)}
            {Math.abs(diff) >= 0.005 && `（还差 ${fmtMoney(diff, expense.currency)}）`}
          </div>
        </div>
        {error && <div className="text-red-500 text-sm">{error}</div>}
        <div className="flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-sm border border-gray-300 text-gray-600 hover:bg-gray-50"
          >
            取消
          </button>
          <button
            onClick={save}
            disabled={saving || Math.abs(diff) >= 0.005}
            className="bg-blue-600 hover:bg-blue-700 text-white rounded-lg px-5 py-2 text-sm font-medium disabled:opacity-50"
          >
            {saving ? '保存中...' : `拆成 ${parts.length} 笔`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
