'use client';

import { useEffect, useMemo, useState } from 'react';
import { Account, Category, Currency, Expense, MerchantRule, sourceLabel } from '@/lib/types';
import { convert, fmtMoney } from '@/lib/money';
import ExpenseForm from './ExpenseForm';
import SplitDialog from './SplitDialog';
import Modal from './Modal';

type SortKey = 'expense_date' | 'payer' | 'amount' | 'description' | 'coefficient' | 'converted';
type SortDir = 'asc' | 'desc';

interface Props {
  expenses: Expense[];
  accounts: Account[];
  categories: Category[];
  rules?: MerchantRule[];
  settlementCurrency: Currency;
  usdCny: number | null; // null in cross-month search mode
  showMonth?: boolean;
  focus?: { token: number; category?: string; kind?: string } | null;
  onDelete: (id: number) => void;
  onChanged: () => void;
  showToast: (msg: string, type: 'success' | 'error') => void;
}

const selCls =
  'border border-gray-300 rounded-lg px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400';

export default function ExpenseTable({
  expenses,
  accounts,
  categories,
  rules,
  settlementCurrency,
  usdCny,
  showMonth,
  focus,
  onDelete,
  onChanged,
  showToast,
}: Props) {
  const [sortKey, setSortKey] = useState<SortKey>('expense_date');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [editing, setEditing] = useState<Expense | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [batchCategory, setBatchCategory] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);

  useEffect(() => {
    // Drop selections that are no longer in the current list or became closed.
    const valid = new Set(expenses.filter((e) => !e.month_closed).map((e) => e.id));
    setSelectedIds((prev) => {
      const next = new Set([...prev].filter((id) => valid.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [expenses]);
  useEffect(() => {
    if (!focus) return;
    setFilter({
      text: '',
      category: focus.category ?? '',
      source: '',
      currency: '',
      account: '',
      kind: focus.kind ?? '',
    });
  }, [focus]);
  const [originalInfo, setOriginalInfo] = useState<{
    original: Expense;
    parts: Expense[];
    operationId: number | null;
  } | null>(null);
  async function viewOriginal(id: number) {
    const r = await fetch(`/api/expenses/${id}/split`);
    const d = await r.json();
    if (!r.ok) {
      showToast(d.error, 'error');
      return;
    }
    setOriginalInfo(d);
  }
  const [splitting, setSplitting] = useState<Expense | null>(null);
  const [filter, setFilter] = useState({ text: '', category: '', source: '', currency: '', account: '', kind: '' });

  const conv = (e: Expense) =>
    showMonth ? null : convert(e.final_amount, e.currency, settlementCurrency, usdCny);
  const hasForeign = !showMonth && expenses.some((e) => e.currency !== settlementCurrency);

  const sources = useMemo(() => [...new Set(expenses.map((e) => e.source))], [expenses]);
  const usedCategories = useMemo(() => [...new Set(expenses.map((e) => e.category || ''))], [expenses]);

  const rows = useMemo(() => {
    const t = filter.text.trim().toLowerCase();
    const filtered = expenses.filter(
      (e) =>
        (!t ||
          e.description.toLowerCase().includes(t) ||
          e.note.toLowerCase().includes(t) ||
          e.original_description.toLowerCase().includes(t) ||
          (e.external_id ?? '').toLowerCase().includes(t) ||
          e.platform.toLowerCase().includes(t)) &&
        (!filter.category || (e.category || '__none') === filter.category) &&
        (!filter.kind || e.kind === filter.kind) &&
        (!filter.source || e.source === filter.source) &&
        (!filter.currency || e.currency === filter.currency) &&
        (!filter.account || String(e.account_id) === filter.account)
    );
    const val = (e: Expense): string | number => {
      if (sortKey === 'converted') return conv(e) ?? e.final_amount;
      if (sortKey === 'expense_date')
        return (showMonth ? e.expense_month : '') + (e.expense_date ?? '') + e.created_at;
      return e[sortKey];
    };
    return filtered.sort((a, b) => {
      const av = val(a);
      const bv = val(b);
      const cmp = typeof av === 'string' ? av.localeCompare(bv as string) : av - (bv as number);
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [expenses, filter, sortKey, sortDir, usdCny, settlementCurrency, showMonth]);

  function handleSort(key: SortKey) {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(key === 'description' || key === 'payer' ? 'asc' : 'desc');
    }
  }

  const SortIcon = ({ col }: { col: SortKey }) =>
    col !== sortKey ? (
      <span className="text-gray-300 ml-1">↕</span>
    ) : (
      <span className="text-blue-500 ml-1">{sortDir === 'asc' ? '↑' : '↓'}</span>
    );

  if (expenses.length === 0) {
    return (
      <div className="text-center py-12 text-gray-400 bg-white rounded-xl border border-gray-200">
        {showMonth ? '没有找到匹配的账单' : '本月暂无账单'}
      </div>
    );
  }

  const total = rows.reduce((s, e) => s + (conv(e) ?? 0), 0);
  const missing = rows.some((e) => conv(e) === null);
  const thCls =
    'px-3 py-3 font-semibold cursor-pointer select-none hover:text-gray-800 transition-colors whitespace-nowrap';
  const filtersActive = filter.text || filter.category || filter.source || filter.currency || filter.account || filter.kind;

  const selectableRows = rows.filter((e) => !e.month_closed);
  const allSelected =
    selectableRows.length > 0 && selectableRows.every((e) => selectedIds.has(e.id));

  function toggleOne(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll(checked: boolean) {
    setSelectedIds(checked ? new Set(selectableRows.map((e) => e.id)) : new Set());
  }

  async function runBatch(payload: Record<string, unknown>, okMessage: string) {
    if (selectedIds.size === 0) return;
    setBatchBusy(true);
    try {
      const res = await fetch('/api/expenses/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [...selectedIds], ...payload }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSelectedIds(new Set());
      onChanged();
      showToast(okMessage, 'success');
    } catch (e) {
      showToast((e as Error).message, 'error');
    } finally {
      setBatchBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2 items-center">
        <input
          type="search"
          placeholder="筛选款项/备注..."
          value={filter.text}
          onChange={(e) => setFilter({ ...filter, text: e.target.value })}
          className={`${selCls} flex-1 min-w-[140px]`}
        />
        <select
          value={filter.category}
          onChange={(e) => setFilter({ ...filter, category: e.target.value })}
          className={selCls}
        >
          <option value="">全部类别</option>
          {usedCategories.map((c) => (
            <option key={c || '__none'} value={c || '__none'}>
              {c || '未分类'}
            </option>
          ))}
        </select>
        <select
          value={filter.source}
          onChange={(e) => setFilter({ ...filter, source: e.target.value })}
          className={selCls}
        >
          <option value="">全部来源</option>
          {sources.map((s) => (
            <option key={s} value={s}>
              {sourceLabel(s)}
            </option>
          ))}
        </select>
        <select
          aria-label="筛选账户"
          value={filter.account}
          onChange={(e) => setFilter({ ...filter, account: e.target.value })}
          className={selCls}
        >
          <option value="">全部账户</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <select
          value={filter.currency}
          onChange={(e) => setFilter({ ...filter, currency: e.target.value })}
          className={selCls}
        >
          <option value="">全部币种</option>
          <option value="CNY">CNY</option>
          <option value="USD">USD</option>
        </select>
        {filtersActive && (
          <button
            onClick={() => setFilter({ text: '', category: '', source: '', currency: '', account: '', kind: '' })}
            className="text-sm text-blue-600 hover:underline"
          >
            清除
          </button>
        )}
      </div>

      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 bg-blue-50 border border-blue-200 rounded-xl px-3 py-2 text-xs text-blue-900">
          <span className="font-medium">已选 {selectedIds.size} 条：</span>
          <span className="flex items-center gap-1">
            比例
            {[
              ['0', '我承担(0)'],
              ['0.5', '平分(0.5)'],
              ['1', '对方承担(1)'],
            ].map(([c, label]) => (
              <button
                key={c}
                type="button"
                disabled={batchBusy}
                onClick={() =>
                  runBatch({ action: 'update', coefficient: Number(c) }, `已批量修改 ${selectedIds.size} 条比例`)
                }
                className="border border-blue-300 bg-white hover:bg-blue-100 rounded px-2 py-0.5 disabled:opacity-50"
              >
                {label}
              </button>
            ))}
          </span>
          <span className="flex items-center gap-1">
            <select
              aria-label="批量修改类别"
              value={batchCategory}
              onChange={(e) => setBatchCategory(e.target.value)}
              className="border border-blue-300 rounded px-1.5 py-0.5 bg-white"
            >
              <option value="">设为未分类</option>
              {categories.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={batchBusy}
              onClick={() =>
                runBatch({ action: 'update', category: batchCategory }, `已批量修改 ${selectedIds.size} 条类别`)
              }
              className="border border-blue-300 bg-white hover:bg-blue-100 rounded px-2 py-0.5 disabled:opacity-50"
            >
              应用类别
            </button>
          </span>
          <span className="flex-1" />
          <button
            type="button"
            disabled={batchBusy}
            onClick={() =>
              confirm(`确认批量删除已选中的 ${selectedIds.size} 条账单？（可在「操作与撤销」一键恢复）`) &&
              runBatch({ action: 'delete' }, `已批量删除 ${selectedIds.size} 条账单`)
            }
            className="border border-red-300 text-red-700 bg-white hover:bg-red-50 rounded px-2 py-0.5 disabled:opacity-50"
          >
            批量删除
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="text-blue-700 hover:underline"
          >
            取消选择
          </button>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="bg-gray-50 text-gray-500">
              <th className="px-2 py-3 w-8 text-center">
                <input
                  type="checkbox"
                  checked={allSelected}
                  disabled={selectableRows.length === 0}
                  onChange={(e) => toggleAll(e.target.checked)}
                  aria-label="全选当前列表"
                />
              </th>
              <th className={`${thCls} text-left`} onClick={() => handleSort('expense_date')}>
                {showMonth ? '月份/日期' : '日期'}
                <SortIcon col="expense_date" />
              </th>
              <th className={`${thCls} text-left`} onClick={() => handleSort('payer')}>
                付款人
                <SortIcon col="payer" />
              </th>
              <th className={`${thCls} text-right`} onClick={() => handleSort('amount')}>
                付款额
                <SortIcon col="amount" />
              </th>
              <th className={`${thCls} text-left`} onClick={() => handleSort('description')}>
                款项
                <SortIcon col="description" />
              </th>
              <th className={`${thCls} text-right`} onClick={() => handleSort('coefficient')}>
                对方承担比例
                <SortIcon col="coefficient" />
              </th>
              <th className={`${thCls} text-right`} onClick={() => handleSort('converted')}>
                对方承担{hasForeign ? `（${settlementCurrency}）` : ''}
                <SortIcon col="converted" />
              </th>
              <th className="px-3 py-3 w-24"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e, i) => {
              const c = conv(e);
              return (
                <tr
                  key={e.id}
                  className={`${selectedIds.has(e.id) ? 'bg-blue-50/70' : i % 2 === 0 ? 'bg-white' : 'bg-gray-50'} hover:bg-blue-50 transition-colors`}
                >
                  <td className="px-2 py-2.5 text-center">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(e.id)}
                      disabled={!!e.month_closed}
                      onChange={() => toggleOne(e.id)}
                      aria-label={`选择账单 ${e.description}`}
                    />
                  </td>
                  <td className="px-3 py-2.5 text-gray-500 whitespace-nowrap text-xs">
                    {showMonth && <div className="text-gray-700 font-medium">{e.expense_month}</div>}
                    {e.expense_date ? e.expense_date.slice(showMonth ? 0 : 5) : '—'}
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${e.payer === 'Yao' ? 'bg-blue-100 text-blue-700' : 'bg-purple-100 text-purple-700'}`}
                    >
                      {e.payer}
                    </span>
                  </td>
                  <td
                    className={`px-3 py-2.5 text-right font-mono whitespace-nowrap ${e.amount < 0 ? 'text-green-700' : ''}`}
                  >
                    {fmtMoney(e.amount, e.currency)}
                  </td>
                  <td className="px-3 py-2.5 text-gray-700 min-w-[180px]">
                    <div
                      title={[
                        e.note,
                        e.original_description !== e.description ? `原文: ${e.original_description}` : '',
                      ]
                        .filter(Boolean)
                        .join(' | ')}
                    >
                      {e.description}
                      {e.kind === 'refund' && <span className="ml-1 text-xs text-green-700">退款</span>}
                      {e.kind === 'income' && <span className="ml-1 text-xs text-gray-400">收入·不分摊</span>}
                      {e.kind === 'transfer' && (
                        <span className="ml-1 text-xs text-gray-400">账户转移·不分摊</span>
                      )}
                      {e.note && (
                        <span className="ml-1 text-gray-300" aria-label="有备注">
                          ✎
                        </span>
                      )}
                    </div>
                    <div className="flex gap-1 mt-0.5 flex-wrap">
                      {e.category && (
                        <span className="text-[11px] px-1.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                          {e.category}
                        </span>
                      )}
                      {e.account_id && (
                        <span className="text-[11px] text-gray-500">
                          {accounts.find((a) => a.id === e.account_id)?.name}
                        </span>
                      )}
                      {e.platform && <span className="text-[11px] text-blue-600">{e.platform}</span>}
                      {!!e.archived && <span className="text-[11px] text-green-700">已归档</span>}
                      {e.split_parent_id && (
                        <button
                          onClick={() => viewOriginal(e.id)}
                          className="text-[11px] text-blue-600 underline"
                        >
                          拆分原单 #{e.split_parent_id}
                        </button>
                      )}
                      {e.refund_of && (
                        <span className="text-[11px] text-green-700">退款关联 #{e.refund_of}</span>
                      )}
                      {e.source !== 'manual' && (
                        <span className="text-[11px] px-1.5 rounded bg-gray-100 text-gray-500 border border-gray-200">
                          {sourceLabel(e.source)}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-gray-500">{e.coefficient}</td>
                  <td className="px-3 py-2.5 text-right font-mono font-semibold text-gray-800 whitespace-nowrap">
                    {showMonth ? (
                      fmtMoney(e.final_amount, e.currency)
                    ) : c === null ? (
                      <span className="text-red-500 text-xs font-normal">缺汇率</span>
                    ) : (
                      fmtMoney(c, settlementCurrency)
                    )}
                    {!showMonth && e.currency !== settlementCurrency && (
                      <div className="text-[11px] text-gray-400 font-normal">
                        {fmtMoney(e.final_amount, e.currency)}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center whitespace-nowrap">
                    <button
                      disabled={!!e.month_closed}
                      onClick={() => setEditing(e)}
                      className="text-gray-300 hover:text-blue-500 px-1"
                      title="编辑"
                      aria-label="编辑"
                    >
                      ✎
                    </button>
                    <button
                      disabled={!!e.month_closed || !!e.split_parent_id || e.kind !== 'expense'}
                      onClick={() => setSplitting(e)}
                      className="text-gray-300 hover:text-blue-500 px-1"
                      title="拆分"
                      aria-label="拆分"
                    >
                      ⑃
                    </button>
                    <button
                      disabled={!!e.month_closed}
                      onClick={() => onDelete(e.id)}
                      className="text-gray-300 hover:text-red-500 text-lg leading-none px-1"
                      title="删除"
                      aria-label="删除"
                    >
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          {!showMonth && (
            <tfoot>
              <tr className="bg-gray-100 font-semibold">
                <td colSpan={6} className="px-3 py-3 text-right text-gray-600">
                  对方承担合计{filtersActive ? `（筛选后 ${rows.length} 笔）` : ''}
                </td>
                <td className="px-3 py-3 text-right font-mono text-gray-800 whitespace-nowrap">
                  {fmtMoney(total, settlementCurrency)}
                  {missing && <div className="text-[11px] text-red-500 font-normal">部分缺汇率未计入</div>}
                </td>
                <td></td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {originalInfo && (
        <Modal title="拆分原单与明细" onClose={() => setOriginalInfo(null)}>
          <div className="p-5 text-sm flex flex-col gap-3">
            <p>
              原单 #{originalInfo.original.id}：{originalInfo.original.description} ·{' '}
              {fmtMoney(originalInfo.original.amount, originalInfo.original.currency)} ·{' '}
              {originalInfo.original.payer} 实际付款
            </p>
            {originalInfo.parts.map((p) => (
              <p key={p.id}>
                {p.description} · {fmtMoney(p.amount, p.currency)} · 对方承担 {p.coefficient}
              </p>
            ))}
            {originalInfo.operationId && !originalInfo.original.month_closed && (
              <button
                className="text-blue-600"
                onClick={async () => {
                  if (!confirm('撤销拆分并恢复原单？若明细有后续修改，需先撤销后续操作。')) return;
                  const r = await fetch('/api/operations', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: originalInfo.operationId }),
                  });
                  const d = await r.json();
                  if (!r.ok) {
                    showToast(d.error, 'error');
                    return;
                  }
                  setOriginalInfo(null);
                  onChanged();
                  showToast('已恢复原单', 'success');
                }}
              >
                撤销拆分，恢复原单
              </button>
            )}
          </div>
        </Modal>
      )}
      {editing && (
        <Modal title="编辑账单" onClose={() => setEditing(null)}>
          <div className="p-4 sm:p-6">
            <ExpenseForm
              month={editing.expense_month}
              categories={categories}
              rules={rules}
              initial={editing}
              onCancel={() => setEditing(null)}
              onSaved={() => {
                setEditing(null);
                onChanged();
                showToast('已保存', 'success');
              }}
            />
          </div>
        </Modal>
      )}
      {splitting && (
        <SplitDialog
          expense={splitting}
          categories={categories}
          onClose={() => setSplitting(null)}
          onDone={() => {
            setSplitting(null);
            onChanged();
            showToast('已拆分', 'success');
          }}
        />
      )}
    </div>
  );
}
