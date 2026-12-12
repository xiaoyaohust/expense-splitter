'use client';

import { useEffect, useState } from 'react';
import { Account, Category, Currency, MerchantRule, Payer } from '@/lib/types';
import { quickParse } from '@/lib/quickParse';
import { matchMerchantRule } from '@/lib/categorize';
import { todayStr } from '@/lib/dates';

interface Props {
  month: string;
  closed: boolean;
  categories: Category[];
  rules?: MerchantRule[];
  accounts: Account[];
  seed?: string;
  onSaved: () => void;
  onError: (message: string) => void;
  onIncomplete: (text: string) => void;
}

const LAST_KEY = 'expense-form-last';

function loadLast(): { payer?: Payer; currency?: Currency; coefficient?: string; source?: string; account_id?: number | null } {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) || '{}');
  } catch {
    return {};
  }
}

export default function QuickAdd({ month, closed, categories, rules = [], accounts, seed, onSaved, onError, onIncomplete }: Props) {
  const [text, setText] = useState(seed ?? '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (seed) setText(seed);
  }, [seed]);

  async function submit() {
    const raw = text.trim();
    if (!raw || closed) return;
    const parsed = quickParse(raw);
    if (parsed.amount === undefined || !parsed.description) {
      onIncomplete(raw);
      return;
    }
    const last = loadLast();
    const payer = parsed.payer ?? last.payer ?? 'Yao';
    const currency = parsed.currency ?? last.currency ?? 'CNY';
    const rule = matchMerchantRule(parsed.description, rules);
    const category = rule?.category || parsed.category || '';
    const cat = categories.find((c) => c.name === category);
    const coefficient =
      parsed.coefficient ??
      rule?.coefficient ??
      cat?.default_coefficient ??
      (last.coefficient !== undefined ? Number(last.coefficient) : 1);
    const date = parsed.date ?? (todayStr().startsWith(month) ? todayStr() : `${month}-01`);
    let account_id = last.account_id ?? null;
    const account = accounts.find((a) => a.id === account_id);
    if (account && (account.payer !== payer || account.currency !== currency)) account_id = null;
    setBusy(true);
    try {
      const res = await fetch('/api/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payer,
          amount: parsed.amount < 0 ? -Math.abs(parsed.amount) : parsed.amount,
          currency,
          description: rule?.rename_to || parsed.description,
          category: categories.some((c) => c.name === category) ? category : '',
          source: parsed.source ?? last.source ?? 'manual',
          coefficient,
          expense_date: date,
          expense_month: date.slice(0, 7),
          account_id,
          kind: parsed.amount < 0 ? 'refund' : 'expense',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setText('');
      onSaved();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (closed) return null;
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="一行录入：Yiqing 128 买菜 微信"
        aria-label="一行录入"
        className="flex-1 min-w-0 border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400"
      />
      <button
        type="submit"
        disabled={busy || !text.trim()}
        className="bg-blue-600 text-white rounded-lg px-3 py-2 text-sm shrink-0 disabled:opacity-40"
      >
        {busy ? '...' : '记一笔'}
      </button>
    </form>
  );
}
