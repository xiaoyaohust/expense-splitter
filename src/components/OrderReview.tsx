'use client';
import { useCallback, useEffect, useState } from 'react';
import type { OrderRequest, OrderGroup } from '@/lib/orders';
import type { Category, Expense, Account } from '@/lib/types';
import { fmtMoney } from '@/lib/money';
import SplitDialog from './SplitDialog';

interface MatchedGroup extends OrderGroup {
  matched: number;
  remaining: number;
  candidates: Expense[];
  looseCandidates?: Expense[];
  confident: boolean;
}

interface SplitTarget {
  expense: Expense;
  items: { name: string; amount: number }[];
}

export default function OrderReview({
  request,
  categories: propCategories,
  onDone,
  onBack,
}: {
  request: OrderRequest;
  categories?: Category[];
  onDone: (message: string) => void;
  onBack: () => void;
}) {
  const [groups, setGroups] = useState<MatchedGroup[]>([]);
  const [account, setAccount] = useState<Account | null>(null);
  const [chosen, setChosen] = useState<Record<number, string>>({});
  const [chosenLoose, setChosenLoose] = useState<Record<number, boolean>>({});
  const [showLoose, setShowLoose] = useState<Record<string, boolean>>({});
  const [descriptions, setDescriptions] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [doneMessage, setDoneMessage] = useState('');
  const [splitTargets, setSplitTargets] = useState<SplitTarget[]>([]);
  const [splitting, setSplitting] = useState<SplitTarget | null>(null);
  const [categories, setCategories] = useState<Category[]>(propCategories ?? []);

  useEffect(() => {
    if (propCategories) {
      setCategories(propCategories);
      return;
    }
    fetch('/api/settings')
      .then((r) => r.json())
      .then((d) => Array.isArray(d?.categories) && setCategories(d.categories))
      .catch(() => {});
  }, [propCategories]);

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/expenses/enrich', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...request, action: 'match' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setGroups(data.groups);
      setAccount(data.account);
      const selected: Record<number, string> = {};
      const desc: Record<number, string> = {};
      for (const g of data.groups as MatchedGroup[]) {
        for (const e of [...g.candidates, ...(g.looseCandidates ?? [])]) {
          if (g.confident && g.candidates.some((c) => c.id === e.id) && !selected[e.id]) {
            selected[e.id] = g.key;
          }
          desc[e.id] =
            `${request.prefix ?? `${request.platform}: `}${Math.abs(e.amount - g.amount) > 0.005 ? '(部分) ' : ''}${g.description}`;
        }
      }
      setChosen(selected);
      setChosenLoose({});
      setDescriptions(desc);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [request]);

  useEffect(() => {
    load();
  }, [load]);

  async function apply() {
    setBusy(true);
    setError('');
    try {
      const updates = Object.entries(chosen).map(([id, key]) => {
        const numId = Number(id);
        const loose = !!chosenLoose[numId];
        return {
          id: numId,
          key,
          description: descriptions[numId],
          loose,
          completeOrder: loose,
        };
      });
      const res = await fetch('/api/expenses/enrich', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...request,
          action: 'apply',
          updates,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      const message = `已补充 ${data.count} 笔扣款，其余订单已保存到待匹配列表`;
      // Collect single-charge matched orders that have >=2 item lines so user can split right away.
      const targets: SplitTarget[] = [];
      for (const g of groups) {
        if (!g.items || g.items.length < 2) continue;
        const matchedForGroup = updates.filter((u) => u.key === g.key);
        if (matchedForGroup.length !== 1) continue;
        const expId = matchedForGroup[0].id;
        const exp = [...g.candidates, ...(g.looseCandidates ?? [])].find((e) => e.id === expId);
        if (exp) {
          targets.push({
            expense: { ...exp, description: matchedForGroup[0].description || exp.description },
            items: g.items,
          });
        }
      }
      if (targets.length > 0) {
        setDoneMessage(message);
        setSplitTargets(targets);
      } else {
        onDone(message);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (doneMessage && splitTargets.length > 0) {
    return (
      <div className="p-4 sm:p-6 flex flex-col gap-4 text-sm">
        <div className="bg-green-50 border border-green-200 text-green-800 rounded-xl p-3">
          {doneMessage}
        </div>
        <p className="text-gray-600">
          以下匹配成功的多商品订单可以直接按商品明细拆账（如拆出共用/个人，或按比例摊派税费与小费）：
        </p>
        <div className="flex flex-col gap-2">
          {splitTargets.map((t) => (
            <div
              key={t.expense.id}
              className="flex items-center justify-between gap-3 border border-gray-200 rounded-xl p-3"
            >
              <div className="min-w-0">
                <div className="font-medium truncate">{t.expense.description}</div>
                <div className="text-xs text-gray-500">
                  {t.expense.expense_date ?? t.expense.expense_month} ·{' '}
                  {fmtMoney(t.expense.amount, t.expense.currency)} · 共 {t.items.length} 件商品
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSplitting(t)}
                className="shrink-0 bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 rounded-lg px-3 py-1.5 text-xs font-medium"
              >
                按 {t.items.length} 件商品拆账
              </button>
            </div>
          ))}
        </div>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => onDone(doneMessage)}
            className="bg-blue-600 hover:bg-blue-700 text-white rounded-lg px-4 py-2 text-sm"
          >
            完成并关闭
          </button>
        </div>
        {splitting && (
          <SplitDialog
            expense={splitting.expense}
            categories={categories}
            initialParts={splitting.items.map((it) => ({
              description: it.name,
              amount: it.amount,
            }))}
            onClose={() => setSplitting(null)}
            onDone={() => {
              const remaining = splitTargets.filter((x) => x.expense.id !== splitting.expense.id);
              setSplitting(null);
              if (remaining.length === 0) onDone(`${doneMessage}，并已完成商品拆账`);
              else setSplitTargets(remaining);
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 flex flex-col gap-4">
      <p className="text-sm text-gray-600">
        {account?.name} · {request.platform}
        。仅查找这个账户的对应商户扣款；多候选和部分匹配需手动选择。若用了礼品卡/积分或加小费导致金额略有差异，可展开「不限金额的近期扣款」手动关联。
      </p>
      {groups.map((g) => {
        const looseList = g.looseCandidates ?? [];
        const visibleList = showLoose[g.key] ? [...g.candidates, ...looseList] : g.candidates;
        const picked = visibleList
          .filter((e) => chosen[e.id] === g.key)
          .reduce((s, e) => s + e.amount, 0);
        return (
          <div key={g.key} className="border border-gray-200 rounded-xl p-3 text-sm flex flex-col gap-2">
            <div className="font-medium break-words">{g.description}</div>
            <div className="text-xs text-gray-500 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                订单 {g.key} · 合计 {fmtMoney(g.amount, g.currency as Expense['currency'])} · 已匹配{' '}
                {g.matched.toFixed(2)} · 本次选择 {picked.toFixed(2)}
                {Math.abs(g.remaining - picked) > 0.005 && ` · 差额 ${(g.remaining - picked).toFixed(2)}`}
              </span>
              {looseList.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowLoose((prev) => ({ ...prev, [g.key]: !prev[g.key] }))}
                  className="text-blue-600 hover:underline"
                >
                  {showLoose[g.key]
                    ? '收起不限金额候选'
                    : `显示不限金额的近期扣款 (${looseList.length})`}
                </button>
              )}
            </div>
            {!visibleList.length && (
              <p className="text-amber-700 text-xs">
                {g.remaining <= 0.005
                  ? '已全部匹配，无需重复更新'
                  : '暂未找到可用扣款，保存后可在导入银行账单后重试'}
              </p>
            )}
            {visibleList.map((e) => {
              const isLoose = !g.candidates.some((c) => c.id === e.id);
              const delta = e.amount - g.remaining;
              return (
                <label key={e.id} className="flex items-start gap-2 border-t border-gray-100 pt-2">
                  <input
                    type="checkbox"
                    checked={chosen[e.id] === g.key}
                    onChange={(ev) => {
                      setChosen((prev) => {
                        const next = { ...prev };
                        if (ev.target.checked) next[e.id] = g.key;
                        else delete next[e.id];
                        return next;
                      });
                      setChosenLoose((prev) => {
                        const next = { ...prev };
                        if (ev.target.checked && isLoose) next[e.id] = true;
                        else delete next[e.id];
                        return next;
                      });
                    }}
                    aria-label={`关联订单 ${g.key} 与扣款 ${e.id}`}
                  />
                  <span className="flex-1 min-w-0">
                    <span className="block text-xs text-gray-500">
                      {e.expense_date} · {fmtMoney(e.amount, e.currency)} ·{' '}
                      {e.original_description || e.description}
                      {isLoose && (
                        <span className="ml-1.5 text-amber-700 bg-amber-50 border border-amber-200 rounded px-1">
                          差额 {delta > 0 ? '+' : ''}
                          {delta.toFixed(2)}（礼品卡/小费调整等）
                        </span>
                      )}
                    </span>
                    <input
                      aria-label="补充后的描述"
                      className="w-full border border-gray-200 rounded px-2 py-1 mt-1"
                      value={descriptions[e.id] ?? ''}
                      onChange={(ev) => setDescriptions({ ...descriptions, [e.id]: ev.target.value })}
                    />
                  </span>
                </label>
              );
            })}
          </div>
        );
      })}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <div className="flex justify-between gap-2">
        <button onClick={onBack} className="text-gray-500 text-sm">
          返回
        </button>
        <div className="flex gap-3">
          <button disabled={busy} onClick={load} className="text-blue-600 text-sm">
            重新匹配
          </button>
          <button
            disabled={busy || !account}
            onClick={apply}
            className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm disabled:opacity-50"
          >
            {busy ? '处理中…' : '确认补充并保存待匹配订单'}
          </button>
        </div>
      </div>
    </div>
  );
}
