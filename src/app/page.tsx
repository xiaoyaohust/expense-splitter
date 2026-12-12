'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import MonthlySummary from '@/components/MonthlySummary';
import ExpenseTable from '@/components/ExpenseTable';
import ExpenseForm from '@/components/ExpenseForm';
import CsvImporter from '@/components/CsvImporter';
import MonthlyOverview from '@/components/MonthlyOverview';
import CategoryBreakdown from '@/components/CategoryBreakdown';
import SettingsPanel from '@/components/SettingsPanel';
import Toast from '@/components/Toast';
import QuickAdd from '@/components/QuickAdd';
import RecurringConfirm from '@/components/RecurringConfirm';
import SplitBreakdown from '@/components/SplitBreakdown';
import AccountReconcile from '@/components/AccountReconcile';
import Modal from '@/components/Modal';
import { Expense, MonthBundle, sourceLabel } from '@/lib/types';
import { currentMonth, monthBounds, shiftMonth } from '@/lib/dates';
import { fmtMoney } from '@/lib/money';
import { parseTransferText } from '@/lib/transferTextParse';

function AccountMonthStrip({
  expenses,
  accounts,
  onReconcile,
}: {
  expenses: Expense[];
  accounts: MonthBundle['accounts'];
  onReconcile: (id: number) => void;
}) {
  const rows = accounts
    .map((a) => {
      const mine = expenses.filter((e) => e.account_id === a.id && (e.kind === 'expense' || e.kind === 'refund'));
      const total = mine.reduce((s, e) => s + e.amount, 0);
      return { a, count: mine.filter((e) => e.kind === 'expense').length, total };
    })
    .filter((r) => r.count > 0 || r.total !== 0);
  if (rows.length === 0) return null;
  return (
    <div className="mb-4 flex flex-wrap gap-2">
      {rows.map(({ a, count, total }) => (
        <button
          key={a.id}
          type="button"
          onClick={() => onReconcile(a.id)}
          className="text-left text-xs bg-white border border-gray-200 rounded-lg px-3 py-2 hover:border-blue-300"
        >
          <span className="text-gray-700">{a.name}</span>
          <span className="text-gray-400"> · 本月 {count} 笔 {fmtMoney(total, a.currency)}</span>
          <span className="block text-blue-600">按账单周期核对</span>
        </button>
      ))}
    </div>
  );
}

function escapeCSV(val: string | number | null): string {
  const s = String(val ?? '');
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export default function Home() {
  const [month, setMonth] = useState(currentMonth);
  const [bundle, setBundle] = useState<MonthBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [revision, setRevision] = useState(0);
  const monthRequest = useRef<AbortController | null>(null);
  const searchRequest = useRef<AbortController | null>(null);
  const [showCsvImporter, setShowCsvImporter] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showOverview, setShowOverview] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<string | undefined>(undefined);
  const [tableFocus, setTableFocus] = useState<{ token: number; category?: string; kind?: string } | null>(null);
  const [showRecurring, setShowRecurring] = useState(false);
  const [formSeed, setFormSeed] = useState('');
  const [shareSeed, setShareSeed] = useState('');
  const [transferSeed, setTransferSeed] = useState('');
  const [reconcileAccount, setReconcileAccount] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [searchResults, setSearchResults] = useState<Expense[] | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const showToast = useCallback(
    (message: string, type: 'success' | 'error') => setToast({ message, type }),
    []
  );

  const fetchMonth = useCallback(async () => {
    monthRequest.current?.abort();
    const request = new AbortController();
    monthRequest.current = request;
    setLoading(true);
    setLoadError('');
    try {
      const res = await fetch(`/api/month?month=${month}`, { signal: request.signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '账本加载失败');
      if (!request.signal.aborted) {
        setBundle(data);
        setRevision((v) => v + 1);
      }
    } catch (e) {
      if (!request.signal.aborted) setLoadError((e as Error).message);
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    fetchMonth();
    return () => monthRequest.current?.abort();
  }, [fetchMonth]);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const shared = [sp.get('text'), sp.get('title'), sp.get('url')].filter(Boolean).join('\n').trim();
    if (!shared) return;
    const parsed = parseTransferText(shared, {
      fallbackMonth: currentMonth(),
      currency: 'CNY',
      payer: '',
      source: 'wechat',
    });
    if (parsed.length > 1) {
      setTransferSeed(shared);
      setShowCsvImporter(true);
    } else setShareSeed(shared);
    window.history.replaceState(null, '', window.location.pathname);
  }, []);

  const runSearch = useCallback(
    async (q: string) => {
      searchRequest.current?.abort();
      if (!q.trim()) {
        setSearchResults(null);
        return;
      }
      const request = new AbortController();
      searchRequest.current = request;
      try {
        const res = await fetch(`/api/expenses?q=${encodeURIComponent(q.trim())}`, {
          signal: request.signal,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '搜索失败');
        if (!request.signal.aborted) setSearchResults(data);
      } catch (e) {
        if (!request.signal.aborted) showToast((e as Error).message, 'error');
      }
    },
    [showToast]
  );

  useEffect(() => {
    searchRequest.current?.abort();
    if (!search.trim()) {
      setSearchResults(null);
      return;
    }
    const t = setTimeout(() => runSearch(search), 250);
    return () => {
      clearTimeout(t);
      searchRequest.current?.abort();
    };
  }, [search, runSearch]);

  const refresh = useCallback(() => {
    fetchMonth();
    if (search.trim()) runSearch(search);
  }, [fetchMonth, runSearch, search]);

  async function handleDelete(id: number) {
    if (!confirm('确认删除这条记录？')) return;
    const res = await fetch(`/api/expenses/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      showToast((await res.json()).error, 'error');
      return;
    }
    refresh();
    showToast('已删除', 'success');
  }

  function openOrders() {
    setSettingsTab('orders');
    setShowSettings(true);
  }

  async function deleteExpired() {
    if (!bundle) return;
    if (
      !confirm(
        `将归档 ${bundle.expiredCount} 条旧记录，固定对应月份汇率并保留未结余额。原始记录保留，也会自动备份当前账本。继续？`
      )
    )
      return;
    const res = await fetch('/api/archive', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error, 'error');
      return;
    }
    showToast(`已归档 ${data.count} 条旧记录，历史余额已保留`, 'success');
    refresh();
  }

  function exportCsv() {
    const list = searchResults ?? bundle?.expenses ?? [];
    if (list.length === 0) return;
    const headers = [
      '日期',
      '年月',
      '付款人',
      '币种',
      '付款额',
      '款项',
      '类别',
      '支付渠道',
      '对方承担比例',
      '对方承担金额',
      '备注',
      '账户',
      '订单平台',
      '原始描述',
      '交易类型',
      '关联原消费',
      '拆分原单',
    ];
    const rows = list.map((e) =>
      [
        e.expense_date,
        e.expense_month,
        e.payer,
        e.currency,
        e.amount,
        e.description,
        e.category,
        sourceLabel(e.source),
        e.coefficient,
        e.final_amount,
        e.note,
        bundle?.accounts.find((a) => a.id === e.account_id)?.name ?? '',
        e.platform,
        e.original_description,
        e.kind,
        e.refund_of,
        e.split_parent_id,
      ].map(escapeCSV)
    );
    const csv = [headers, ...rows].map((r) => r.join(',')).join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = searchResults ? `expenses-search.csv` : `expenses-${month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${list.length} 条记录`, 'success');
  }

  const isCurrentMonth = month === currentMonth();
  const categories = bundle?.categories ?? [];
  const searching = searchResults !== null;

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-5xl mx-auto px-4 py-6 sm:py-8">
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-gray-800">Expense Splitter</h1>
            <p className="text-gray-500 text-sm mt-1">Yao & Yiqing</p>
          </div>
          <button
            onClick={() => setShowSettings(true)}
            className="text-gray-500 hover:text-gray-800 border border-gray-300 rounded-lg px-3 py-1.5 text-sm bg-white"
          >
            ⚙ 设置
          </button>
        </div>

        {!bundle?.close && (
          <div className="sticky top-0 z-20 -mx-4 px-4 py-2 mb-3 bg-gray-50/95 backdrop-blur sm:static sm:mx-0 sm:px-0 sm:bg-transparent sm:py-0">
            <QuickAdd
              month={month}
              closed={false}
              categories={bundle?.categories ?? []}
              rules={bundle?.rules}
              accounts={bundle?.accounts ?? []}
              seed={shareSeed}
              onSaved={() => {
                refresh();
                showToast('已记一笔', 'success');
              }}
              onError={(message) => showToast(message, 'error')}
              onIncomplete={(text) => {
                setFormSeed(text);
                setShowAddForm(true);
              }}
            />
          </div>
        )}

        {/* Month controls + search */}
        <div className="flex items-center gap-2 mb-4 flex-wrap">
          <button
            onClick={() => setMonth(shiftMonth(month, -1))}
            className="text-gray-500 hover:text-gray-700 px-2 sm:px-3 py-1.5 rounded-lg hover:bg-gray-200"
          >
            ← <span className="hidden sm:inline">上月</span>
          </button>
          <input
            type="month"
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
            max={currentMonth()}
            className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm font-medium text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
          />
          <button
            onClick={() => setMonth(shiftMonth(month, 1))}
            disabled={isCurrentMonth}
            className="text-gray-500 hover:text-gray-700 px-2 sm:px-3 py-1.5 rounded-lg hover:bg-gray-200 disabled:opacity-30"
          >
            <span className="hidden sm:inline">下月</span> →
          </button>
          <div className="flex-1" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="🔍 搜索全部月份"
            className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400 w-full sm:w-52 order-last sm:order-none"
          />
          <button
            onClick={exportCsv}
            disabled={!(searchResults ?? bundle?.expenses)?.length}
            className="text-gray-500 hover:text-gray-700 border border-gray-300 hover:border-gray-400 rounded-lg px-3 py-1.5 text-sm bg-white disabled:opacity-30"
          >
            ↓ 导出
          </button>
        </div>

        {/* Notices */}
        {bundle && !searching && (
          <div className="flex flex-col gap-2 mb-4">
            {bundle.pendingRecurring > 0 && !bundle.close && (
              <div className="flex items-center justify-between gap-3 bg-blue-50 border border-blue-200 text-blue-800 text-sm rounded-lg px-4 py-2">
                <span>本月还有 {bundle.pendingRecurring} 条周期账单待确认金额</span>
                <button
                  onClick={() => setShowRecurring(true)}
                  className="bg-blue-600 text-white rounded-lg px-3 py-1 text-xs shrink-0"
                >
                  确认金额
                </button>
              </div>
            )}
            {bundle.uncategorizedCount > 0 && (
              <button
                type="button"
                onClick={() => setTableFocus({ token: Date.now(), category: '__none', kind: 'expense' })}
                className="text-left bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg px-4 py-2"
              >
                {bundle.uncategorizedCount} 笔消费还没分类，点这里只看这些
              </button>
            )}
            {bundle.pendingOrdersCount > 0 && (
              <button
                type="button"
                onClick={openOrders}
                className="text-left bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg px-4 py-2"
              >
                {bundle.pendingOrdersCount} 笔订单还没对上扣款，点这里去匹配
              </button>
            )}
            {bundle.expiredCount > 0 && (
              <div className="flex items-center justify-between gap-3 bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg px-4 py-2 flex-wrap">
                <span>
                  有 {bundle.expiredCount} 条记录超过 {bundle.settings.retention_months} 个月保留期
                </span>
                <span className="flex gap-2">
                  <a
                    href="/api/backup"
                    className="border border-amber-300 rounded-lg px-3 py-1 text-xs bg-white"
                  >
                    先下载备份
                  </a>
                  <button
                    onClick={deleteExpired}
                    className="border border-amber-300 rounded-lg px-3 py-1 text-xs bg-white"
                  >
                    归档旧记录
                  </button>
                  <button onClick={() => setShowSettings(true)} className="text-xs underline">
                    改保留期
                  </button>
                </span>
              </div>
            )}
          </div>
        )}

        {searching ? (
          <div className="mb-6">
            <div className="flex items-center justify-between mb-2 text-sm text-gray-600">
              <span>
                搜索「{search}」：{searchResults.length} 条
              </span>
              <button onClick={() => setSearch('')} className="text-blue-600 hover:underline">
                返回本月
              </button>
            </div>
            <ExpenseTable
              expenses={searchResults}
              categories={categories}
              rules={bundle?.rules}
              accounts={bundle?.accounts ?? []}
              settlementCurrency={bundle?.settings.settlement_currency ?? 'CNY'}
              usdCny={null}
              showMonth
              focus={tableFocus}
              onDelete={handleDelete}
              onChanged={refresh}
              showToast={showToast}
            />
          </div>
        ) : loadError ? (
          <div role="alert" className="text-center py-8 text-red-600 text-sm">
            {loadError}
            <button className="text-blue-600 ml-3" onClick={fetchMonth}>
              重试加载
            </button>
          </div>
        ) : loading || !bundle ? (
          <div className="text-center py-8 text-gray-400">加载中...</div>
        ) : (
          <>
            <MonthlySummary bundle={bundle} onChanged={refresh} showToast={showToast} />
            <AccountMonthStrip
              expenses={bundle.expenses}
              accounts={bundle.accounts}
              onReconcile={setReconcileAccount}
            />
            <div className="mb-6">
              <ExpenseTable
                expenses={bundle.expenses}
                categories={categories}
                rules={bundle.rules}
                accounts={bundle.accounts}
                settlementCurrency={bundle.settings.settlement_currency}
                usdCny={bundle.fx.rate}
                focus={tableFocus}
                onDelete={handleDelete}
                onChanged={refresh}
                showToast={showToast}
              />
            </div>
            <CategoryBreakdown
              byCategory={bundle.ledger.byCategory}
              currency={bundle.settings.settlement_currency}
            />
            <SplitBreakdown
              expenses={bundle.expenses}
              currency={bundle.settings.settlement_currency}
              usdCny={bundle.fx.rate}
            />
          </>
        )}

        {/* Actions */}
        <div className="flex gap-2 sm:gap-3 flex-wrap">
          <button
            disabled={!!bundle?.close}
            onClick={() => setShowAddForm((v) => !v)}
            className="bg-blue-600 hover:bg-blue-700 text-white rounded-lg px-5 py-2.5 text-sm font-medium"
          >
            + 手动添加
          </button>
          <button
            onClick={() => setShowCsvImporter(true)}
            className="bg-white border border-gray-300 hover:border-blue-400 hover:text-blue-600 text-gray-600 rounded-lg px-5 py-2.5 text-sm font-medium"
          >
            导入账单
          </button>
          <button
            onClick={() => setShowOverview((v) => !v)}
            className={`border rounded-lg px-5 py-2.5 text-sm font-medium ${showOverview ? 'bg-gray-700 text-white border-gray-700' : 'bg-white border-gray-300 hover:border-gray-400 text-gray-600'}`}
          >
            {showOverview ? '收起' : '年度概览'}
          </button>
        </div>

        {showAddForm && !bundle?.close && (
          <div className="mt-4 bg-white rounded-xl border border-gray-200 p-4 sm:p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-gray-700">添加账单</h3>
              <button
                onClick={() => setShowAddForm(false)}
                className="text-gray-400 hover:text-gray-600 text-lg leading-none"
              >
                ×
              </button>
            </div>
            <ExpenseForm
              key={`${month}-${formSeed}`}
              month={month}
              categories={categories}
              rules={bundle?.rules}
              quickSeed={formSeed}
              onSaved={() => {
                refresh();
                showToast('已添加（表单保留，可继续录入）', 'success');
              }}
            />
          </div>
        )}

        {showOverview && (
          <MonthlyOverview
            revision={revision}
            currentMonth={month}
            onSelectMonth={(m) => {
              setMonth(m);
              setShowOverview(false);
              setSearch('');
            }}
          />
        )}
      </div>

      {showCsvImporter && (
        <CsvImporter
          month={month}
          categories={categories}
          rules={bundle?.rules}
          initialTransferText={transferSeed}
          onImported={(msg) => {
            refresh();
            showToast(msg, 'success');
          }}
          onClose={() => {
            setShowCsvImporter(false);
            setTransferSeed('');
          }}
        />
      )}

      {showSettings && (
        <SettingsPanel
          ledgerTab={settingsTab}
          onClose={() => {
            setShowSettings(false);
            setSettingsTab(undefined);
          }}
          onChanged={refresh}
          showToast={showToast}
        />
      )}

      {showRecurring && (
        <RecurringConfirm
          month={month}
          onClose={() => setShowRecurring(false)}
          onDone={(message) => {
            refresh();
            showToast(message, 'success');
          }}
        />
      )}

      {reconcileAccount !== null && (
        <Modal title="按账单周期核对" onClose={() => setReconcileAccount(null)}>
          <div className="p-4 sm:p-6">
            <AccountReconcile
              accountId={reconcileAccount}
              initialFrom={monthBounds(month).from}
              initialTo={monthBounds(month).to}
            />
          </div>
        </Modal>
      )}

      {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
    </div>
  );
}
