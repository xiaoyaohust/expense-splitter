'use client';

import { useEffect, useState } from 'react';
import {
  Account,
  Category,
  CURRENCIES,
  Currency,
  Expense,
  MerchantRule,
  PAYERS,
  Payer,
  SOURCES,
} from '@/lib/types';
import { quickParse } from '@/lib/quickParse';
import { guessCategory, matchMerchantRule } from '@/lib/categorize';
import { todayStr } from '@/lib/dates';

interface Props {
  month: string;
  categories: Category[];
  rules?: MerchantRule[];
  initial?: Expense; // edit mode when present
  quickSeed?: string;
  onSaved: () => void;
  onCancel?: () => void;
}

interface FormState {
  payer: Payer;
  amount: string;
  currency: Currency;
  description: string;
  category: string;
  source: string;
  coefficient: string;
  date: string;
  expense_month: string;
  note: string;
  account_id: number | null;
  kind: Expense['kind'];
  refund_of: number | null;
}

const LAST_KEY = 'expense-form-last';

function loadLast(): Partial<FormState> {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveLast(f: FormState) {
  try {
    localStorage.setItem(
      LAST_KEY,
      JSON.stringify({
        payer: f.payer,
        currency: f.currency,
        coefficient: f.coefficient,
        source: f.source,
        account_id: f.account_id,
      })
    );
  } catch {
    /* ignore */
  }
}

function defaultDate(month: string): string {
  const today = todayStr();
  return today.startsWith(month) ? today : `${month}-01`;
}

const inputCls =
  'border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white';

export default function ExpenseForm({ month, categories, rules: propRules, initial, quickSeed, onSaved, onCancel }: Props) {
  const isEdit = !!initial;
  const [f, setF] = useState<FormState>(() =>
    initial
      ? {
          payer: initial.payer,
          amount: String(initial.amount),
          currency: initial.currency,
          description: initial.description,
          category: initial.category,
          source: initial.source,
          coefficient: String(initial.coefficient),
          date: initial.expense_date ?? '',
          expense_month: initial.expense_month,
          note: initial.note,
          account_id: initial.account_id,
          kind: initial.kind,
          refund_of: initial.refund_of,
        }
      : {
          payer: 'Yao',
          amount: '',
          currency: 'CNY',
          description: '',
          category: '',
          source: 'manual',
          coefficient: '1',
          date: defaultDate(month),
          expense_month: month,
          note: '',
          account_id: null,
          kind: 'expense',
          refund_of: null,
        }
  );
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [rules, setRules] = useState<MerchantRule[]>(propRules ?? []);
  const [originals, setOriginals] = useState<Expense[]>([]);
  const [refundQuery, setRefundQuery] = useState('');
  const [refundLoading, setRefundLoading] = useState(false);
  const [ruleSavedMsg, setRuleSavedMsg] = useState('');

  useEffect(() => {
    fetch('/api/accounts')
      .then((r) => r.json())
      .then(setAccounts);
    if (!propRules) {
      fetch('/api/rules')
        .then((r) => r.json())
        .then((d) => Array.isArray(d) && setRules(d))
        .catch(() => {});
    }
  }, [propRules]);

  useEffect(() => {
    if (propRules) setRules(propRules);
  }, [propRules]);

  // On-demand searchable refund original lookup: only queries when kind === 'refund'.
  useEffect(() => {
    if (f.kind !== 'refund') return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setRefundLoading(true);
      try {
        const params = new URLSearchParams({
          kind: 'expense',
          archived: '1',
          limit: '50',
        });
        if (refundQuery.trim()) params.set('q', refundQuery.trim());
        else {
          params.set('payer', f.payer);
          params.set('currency', f.currency);
        }
        const list = (await fetch(`/api/expenses?${params}`, { signal: ctrl.signal }).then((r) =>
          r.json()
        )) as Expense[];
        let combined = Array.isArray(list) ? list : [];
        if (f.refund_of && !combined.some((o) => o.id === f.refund_of)) {
          const linked = (await fetch(`/api/expenses?id=${f.refund_of}&archived=1`, {
            signal: ctrl.signal,
          }).then((r) => r.json())) as Expense[];
          if (Array.isArray(linked) && linked[0]) combined = [linked[0], ...combined];
        }
        if (!ctrl.signal.aborted) setOriginals(combined);
      } catch {
        /* ignore abort */
      } finally {
        if (!ctrl.signal.aborted) setRefundLoading(false);
      }
    }, refundQuery ? 200 : 0);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [f.kind, f.payer, f.currency, f.refund_of, refundQuery]);
  const [quick, setQuick] = useState(quickSeed ?? '');
  const [categoryTouched, setCategoryTouched] = useState(isEdit);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Remember last payer / currency / coefficient / source for new entries.
  useEffect(() => {
    if (isEdit) return;
    const last = loadLast();
    setF((prev) => ({
      ...prev,
      payer: (last.payer as Payer) ?? prev.payer,
      currency: (last.currency as Currency) ?? prev.currency,
      coefficient: last.coefficient ?? prev.coefficient,
      source: last.source ?? prev.source,
      account_id: last.account_id ?? null,
    }));
  }, [isEdit]);

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setF((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'payer' || key === 'currency') {
        const a = accounts.find((a) => a.id === next.account_id);
        if (a && (a.payer !== next.payer || a.currency !== next.currency)) next.account_id = null;
      }
      if (key === 'account_id') {
        const a = accounts.find((a) => a.id === value);
        if (a) {
          next.payer = a.payer;
          next.currency = a.currency;
          next.source = a.channel;
        }
      }
      if (key === 'amount' && Number(value) < 0 && next.kind === 'expense') next.kind = 'refund';
      if (key === 'date' && typeof value === 'string' && value) next.expense_month = value.slice(0, 7);
      return next;
    });
  }

  function applyCategory(cat: string) {
    const def = categories.find((c) => c.name === cat)?.default_coefficient;
    setF((prev) => ({
      ...prev,
      category: cat,
      coefficient: def !== null && def !== undefined ? String(def) : prev.coefficient,
    }));
  }

  function onDescriptionBlur() {
    const matched = matchMerchantRule(f.description, rules);
    if (matched) {
      setF((prev) => ({
        ...prev,
        category: !categoryTouched && !prev.category && matched.category ? matched.category : prev.category,
        coefficient:
          matched.coefficient !== null && matched.coefficient !== undefined
            ? String(matched.coefficient)
            : prev.coefficient,
      }));
      if (matched.category) return;
    }
    if (categoryTouched || f.category) return;
    const g = guessCategory(f.description);
    if (g && categories.some((c) => c.name === g)) applyCategory(g);
  }

  async function saveAsMerchantRule() {
    const keyword = f.description.trim();
    if (!keyword) return;
    setRuleSavedMsg('');
    try {
      const res = await fetch('/api/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          keyword,
          category: f.category,
          coefficient: f.coefficient === '' ? null : parseFloat(f.coefficient),
          rename_to: '',
          auto_skip: false,
        }),
      });
      const saved = await res.json();
      if (!res.ok) throw new Error(saved.error);
      setRules((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
      setRuleSavedMsg(`已记住「${keyword}」的类别与比例`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function applyQuick() {
    if (!quick.trim()) return;
    const r = quickParse(quick);
    const matched = r.description ? matchMerchantRule(r.description, rules) : null;
    setF((prev) => {
      const next = { ...prev };
      if (r.payer) next.payer = r.payer;
      if (r.amount !== undefined) next.amount = String(r.amount);
      if (r.currency) next.currency = r.currency;
      if (r.description) next.description = matched?.rename_to || r.description;
      if (r.source) next.source = r.source;
      if (r.coefficient !== undefined) next.coefficient = String(r.coefficient);
      if (r.date) {
        next.date = r.date;
        next.expense_month = r.date.slice(0, 7);
      }
      const chosenCat = matched?.category || r.category;
      if (chosenCat && categories.some((c) => c.name === chosenCat)) {
        next.category = chosenCat;
        const def = categories.find((c) => c.name === chosenCat)?.default_coefficient;
        if (r.coefficient === undefined) {
          if (matched?.coefficient !== null && matched?.coefficient !== undefined) {
            next.coefficient = String(matched.coefficient);
          } else if (def !== null && def !== undefined) {
            next.coefficient = String(def);
          }
        }
      } else if (
        r.coefficient === undefined &&
        matched?.coefficient !== null &&
        matched?.coefficient !== undefined
      ) {
        next.coefficient = String(matched.coefficient);
      }
      const a = accounts.find((a) => a.id === next.account_id);
      if (a && (a.payer !== next.payer || a.currency !== next.currency)) next.account_id = null;
      if (Number(next.amount) < 0) next.kind = 'refund';
      return next;
    });
    setQuick('');
  }

  useEffect(() => {
    if (!quickSeed || isEdit) return;
    applyQuick();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!f.amount || !f.description.trim()) {
      setError('请填写金额和款项');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(isEdit ? `/api/expenses/${initial!.id}` : '/api/expenses', {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payer: f.payer,
          amount:
            f.kind === 'refund' || f.kind === 'income'
              ? -Math.abs(parseFloat(f.amount))
              : parseFloat(f.amount),
          currency: f.currency,
          description: f.description.trim(),
          category: f.category,
          source: f.source,
          coefficient: f.coefficient === '' ? 1 : parseFloat(f.coefficient),
          expense_date: f.date || null,
          expense_month: f.expense_month,
          note: f.note,
          account_id: f.account_id,
          kind: f.kind,
          refund_of: f.kind === 'refund' ? f.refund_of : null,
          platform: initial?.platform ?? '',
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      if (!isEdit) {
        saveLast(f);
        setF((prev) => ({ ...prev, amount: '', description: '', category: '', note: '', refund_of: null }));
        setCategoryTouched(false);
      }
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  const sourceOptions = SOURCES.some((s) => s.value === f.source)
    ? SOURCES
    : [...SOURCES, { value: f.source, label: f.source }];

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      {!isEdit && (
        <div className="flex gap-2">
          <input
            type="text"
            value={quick}
            onChange={(e) => setQuick(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                applyQuick();
              }
            }}
            placeholder="快速录入：Yiqing 128 买菜 微信 / $23.5 doordash 昨天 / yao 45 打车 x0.5"
            className={`${inputCls} flex-1 min-w-0`}
          />
          <button
            type="button"
            onClick={applyQuick}
            className="border border-gray-300 rounded-lg px-3 text-sm text-gray-600 hover:bg-gray-50 shrink-0"
          >
            解析
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">付款账户</span>
          <select
            aria-label="付款账户"
            className={inputCls}
            value={f.account_id ?? ''}
            onChange={(e) => set('account_id', e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">未指定（可稍后与银行账单关联）</option>
            {accounts
              .filter((a) => a.active || a.id === f.account_id)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {a.payer} · {a.currency}
                </option>
              ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">交易类型</span>
          <select
            aria-label="交易类型"
            className={inputCls}
            value={f.kind}
            onChange={(e) =>
              setF((prev) => ({ ...prev, kind: e.target.value as Expense['kind'], refund_of: null }))
            }
          >
            <option value="expense">消费</option>
            <option value="refund">退款</option>
            <option value="income">收入（不计消费与分摊）</option>
            <option value="transfer">账户转移/信用卡还款（不分摊）</option>
          </select>
        </label>
        {f.kind === 'refund' && (
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-xs text-gray-500">关联原消费（沿用原付款人、币种、类别和承担比例）</span>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="search"
                value={refundQuery}
                onChange={(e) => setRefundQuery(e.target.value)}
                placeholder="搜索原消费（款项/金额）..."
                className={`${inputCls} sm:w-52`}
              />
              <select
                aria-label="关联原消费"
                className={`${inputCls} flex-1 min-w-0`}
                value={f.refund_of ?? ''}
                onChange={(e) => {
                  const o = originals.find((o) => o.id === Number(e.target.value));
                  setF((prev) =>
                    o
                      ? {
                          ...prev,
                          refund_of: o.id,
                          payer: o.payer,
                          currency: o.currency,
                          coefficient: String(o.coefficient),
                          category: o.category,
                          account_id: o.account_id,
                          source: o.source,
                        }
                      : { ...prev, refund_of: null }
                  );
                }}
              >
                <option value="">{refundLoading ? '搜索中...' : '暂不关联'}</option>
                {originals
                  .filter((o) => o.id !== initial?.id)
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.expense_month} · {o.payer} · {o.description} · {o.currency} {o.amount}
                    </option>
                  ))}
              </select>
            </div>
          </div>
        )}
      </div>
      {initial?.original_description && initial.original_description !== initial.description && (
        <p className="text-xs text-gray-500">原始描述：{initial.original_description}</p>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500 font-medium">日期</span>
          <input
            type="date"
            value={f.date}
            onChange={(e) => set('date', e.target.value)}
            className={inputCls}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500 font-medium">付款人</span>
          <select
            value={f.payer}
            onChange={(e) => set('payer', e.target.value as Payer)}
            className={inputCls}
          >
            {PAYERS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 col-span-2 sm:col-span-1">
          <span className="text-xs text-gray-500 font-medium">金额（退款填负数）</span>
          <div className="flex">
            <select
              value={f.currency}
              onChange={(e) => set('currency', e.target.value as Currency)}
              className="border border-gray-300 border-r-0 rounded-l-lg px-2 py-2 text-sm bg-gray-50 focus:outline-none"
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c === 'CNY' ? '¥ CNY' : '$ USD'}
                </option>
              ))}
            </select>
            <input
              type="number"
              step="0.01"
              inputMode="decimal"
              value={f.amount}
              onChange={(e) => set('amount', e.target.value)}
              placeholder="0.00"
              className="border border-gray-300 rounded-r-lg px-3 py-2 text-sm w-full min-w-0 focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </div>
        </label>
        <label className="flex flex-col gap-1 col-span-2 sm:col-span-1">
          <span className="text-xs text-gray-500 font-medium">来源</span>
          <select value={f.source} onChange={(e) => set('source', e.target.value)} className={inputCls}>
            {sourceOptions.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 col-span-2">
          <span className="text-xs text-gray-500 font-medium">款项</span>
          <input
            type="text"
            value={f.description}
            onChange={(e) => set('description', e.target.value)}
            onBlur={onDescriptionBlur}
            placeholder="描述..."
            className={inputCls}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500 font-medium">类别</span>
          <select
            value={f.category}
            onChange={(e) => {
              setCategoryTouched(true);
              applyCategory(e.target.value);
            }}
            className={inputCls}
          >
            <option value="">未分类</option>
            {categories.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
            {f.category && !categories.some((c) => c.name === f.category) && (
              <option value={f.category}>{f.category}</option>
            )}
          </select>
        </label>
        <div className="flex flex-col gap-1 col-span-2">
          <span className="text-xs text-gray-500 font-medium">对方承担比例</span>
          <div className="flex gap-1">
            <input
              type="number"
              min="0"
              step="0.01"
              value={f.coefficient}
              onChange={(e) => set('coefficient', e.target.value)}
              className={`${inputCls} w-full min-w-0`}
            />
            {['0', '0.5', '1'].map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => set('coefficient', c)}
                className={`px-2 rounded-lg text-xs border ${f.coefficient === c ? 'bg-blue-600 text-white border-blue-600' : 'border-gray-300 text-gray-500 hover:bg-gray-50'}`}
              >
                {c === '0' ? '我承担' : c === '0.5' ? '平分' : '对方承担'}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-gray-500">0＝付款人承担；0.5＝平分；1＝对方全额承担</span>
        </div>

        <label className="flex flex-col gap-1 col-span-2 sm:col-span-3">
          <span className="text-xs text-gray-500 font-medium">备注</span>
          <input
            type="text"
            value={f.note}
            onChange={(e) => set('note', e.target.value)}
            className={inputCls}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-500 font-medium">记入月份</span>
          <input
            type="month"
            value={f.expense_month}
            onChange={(e) => e.target.value && set('expense_month', e.target.value)}
            className={inputCls}
          />
        </label>
      </div>

      {error && <div className="text-red-500 text-sm">{error}</div>}
      {ruleSavedMsg && <div className="text-green-600 text-xs">{ruleSavedMsg}</div>}

      <div className="flex gap-2 justify-between items-center flex-wrap">
        <button
          type="button"
          disabled={!f.description.trim()}
          onClick={saveAsMerchantRule}
          className="text-xs text-gray-500 hover:text-blue-600 underline disabled:opacity-30"
          title="将当前款项关键词的类别与对方承担比例保存为商户记忆规则"
        >
          记住此商户规则
        </button>
        <div className="flex gap-2">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="text-gray-500 hover:text-gray-700 rounded-lg px-4 py-2 text-sm border border-gray-300 hover:bg-gray-50"
            >
              取消
            </button>
          )}
          <button
            type="submit"
            disabled={loading}
            className="bg-blue-600 hover:bg-blue-700 text-white rounded-lg px-5 py-2 text-sm font-medium transition-colors disabled:opacity-50"
          >
            {loading ? '保存中...' : isEdit ? '保存' : '+ 添加'}
          </button>
        </div>
      </div>
    </form>
  );
}
