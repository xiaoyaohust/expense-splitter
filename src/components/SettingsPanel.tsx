'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Category,
  CURRENCIES,
  Currency,
  FxRate,
  ImportPreset,
  MerchantRule,
  PAYERS,
  Payer,
  Recurring,
  Settings,
} from '@/lib/types';
import { fmtMoney } from '@/lib/money';
import Modal from './Modal';
import { updateMonthlyRate, removeMonthlyRate } from '@/lib/fxClient';
import LedgerTools from './LedgerTools';

interface Props {
  onClose: () => void;
  onChanged: () => void;
  showToast: (msg: string, type: 'success' | 'error') => void;
  ledgerTab?: string;
}

const inputCls =
  'border border-gray-300 rounded-lg px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400';
const sectionCls = 'border-t border-gray-100 pt-4';

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

export default function SettingsPanel({ onClose, onChanged, showToast, ledgerTab }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [recurring, setRecurring] = useState<Recurring[]>([]);
  const [presets, setPresets] = useState<ImportPreset[]>([]);
  const [rates, setRates] = useState<FxRate[]>([]);
  const [rules, setRules] = useState<MerchantRule[]>([]);
  const [pinEnabled, setPinEnabled] = useState(false);
  const [newRule, setNewRule] = useState({
    keyword: '',
    category: '',
    coefficient: '',
    rename_to: '',
    auto_skip: false,
  });
  const [newCat, setNewCat] = useState({ name: '', coef: '' });
  const [newRec, setNewRec] = useState({
    payer: 'Yao' as Payer,
    amount: '',
    currency: 'CNY' as Currency,
    description: '',
    category: '',
    coefficient: '1',
    day_of_month: '1',
  });
  const [newRate, setNewRate] = useState({ month: '', rate: '' });

  const load = useCallback(async () => {
    const [s, r, p, f, mr, auth] = await Promise.all([
      fetch('/api/settings').then((x) => x.json()),
      fetch('/api/recurring').then((x) => x.json()),
      fetch('/api/presets').then((x) => x.json()),
      fetch('/api/fx-rates').then((x) => x.json()),
      fetch('/api/rules').then((x) => x.json()),
      fetch('/api/auth').then((x) => x.json()).catch(() => ({ enabled: false })),
    ]);
    setSettings(s.settings);
    setCategories(s.categories);
    setRecurring(r);
    setPresets(p);
    setRates(f);
    setRules(Array.isArray(mr) ? mr : []);
    setPinEnabled(!!auth?.enabled);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function act(fn: () => Promise<unknown>, okMsg?: string) {
    try {
      await fn();
      if (okMsg) showToast(okMsg, 'success');
      await load();
      onChanged();
    } catch (e) {
      showToast((e as Error).message, 'error');
    }
  }

  if (!settings) {
    return (
      <Modal title="设置" onClose={onClose}>
        <div className="p-6 text-gray-400 text-sm">加载中...</div>
      </Modal>
    );
  }

  return (
    <Modal title="设置" onClose={onClose}>
      <div className="p-4 sm:p-6 flex flex-col gap-5 text-sm">
        {/* General */}
        <section className="flex flex-col gap-3">
          <label className="flex items-center gap-3">
            <span className="w-28 text-gray-600">显示币种</span>
            <select
              value={settings.settlement_currency}
              onChange={(e) =>
                act(() => send('/api/settings', 'PUT', { settlement_currency: e.target.value }), '已切换')
              }
              className={inputCls}
            >
              {CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <span className="text-xs text-gray-400">
              只改变显示；账本结算余额固定以 {settings.accounting_currency} 记录
            </span>
          </label>
          <label className="flex items-center gap-3 flex-wrap">
            <span className="w-28 text-gray-600">数据保留</span>
            <select
              value={settings.retention_months}
              onChange={(e) =>
                act(
                  () => send('/api/settings', 'PUT', { retention_months: Number(e.target.value) }),
                  '已保存'
                )
              }
              className={inputCls}
            >
              <option value={0}>永久保留</option>
              <option value={12}>12 个月</option>
              <option value={24}>24 个月</option>
              <option value={36}>36 个月</option>
              <option value={60}>60 个月</option>
            </select>
            <span className="text-xs text-gray-400">超过保留期后提示归档；余额与原始记录都会保留</span>
          </label>
          <div className="flex items-center gap-3 flex-wrap">
            <span className="w-28 text-gray-600">备份</span>
            <a
              href="/api/backup"
              className="border border-gray-300 rounded-lg px-3 py-1.5 text-gray-700 hover:bg-gray-50"
            >
              ↓ 下载完整数据库备份
            </a>
            {pinEnabled && (
              <button
                type="button"
                onClick={async () => {
                  await fetch('/api/auth', { method: 'DELETE' });
                  window.location.href = '/unlock';
                }}
                className="border border-gray-300 rounded-lg px-3 py-1.5 text-gray-600 hover:bg-gray-50"
              >
                锁定账本（退出 LAN_PIN）
              </button>
            )}
          </div>
        </section>

        <LedgerTools initialTab={ledgerTab} onChanged={onChanged} showToast={showToast} />
        {/* Categories */}
        <section className={sectionCls}>
          <h3 className="font-semibold text-gray-700 mb-1">类别</h3>
          <p className="text-xs text-gray-400 mb-2">
            可给类别设默认对方承担比例（例如房租平分为 0.5），选择类别时自动填入
          </p>
          <div className="flex flex-wrap gap-2 mb-2">
            {categories.map((c) => (
              <span
                key={c.name}
                className="inline-flex items-center gap-1 rounded-full border border-gray-200 bg-gray-50 pl-2 pr-1 py-0.5"
              >
                {c.name}
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  defaultValue={c.default_coefficient ?? ''}
                  placeholder="比例"
                  title="默认对方承担比例（留空则不自动设置）"
                  onBlur={(e) => {
                    const v = e.target.value;
                    if (String(c.default_coefficient ?? '') !== v)
                      act(() =>
                        send('/api/categories', 'POST', {
                          name: c.name,
                          default_coefficient: v === '' ? null : Number(v),
                        })
                      );
                  }}
                  className="w-12 text-xs border border-gray-200 rounded px-1 bg-white"
                />
                <button
                  onClick={() =>
                    confirm(`删除类别「${c.name}」？已有记录不受影响`) &&
                    act(() => send(`/api/categories?name=${encodeURIComponent(c.name)}`, 'DELETE'))
                  }
                  className="text-gray-400 hover:text-red-500 px-1"
                  aria-label={`删除 ${c.name}`}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              value={newCat.name}
              onChange={(e) => setNewCat({ ...newCat, name: e.target.value })}
              placeholder="新类别"
              className={`${inputCls} w-32`}
            />
            <input
              value={newCat.coef}
              onChange={(e) => setNewCat({ ...newCat, coef: e.target.value })}
              placeholder="默认对方承担比例(可空)"
              type="number"
              step="0.01"
              className={`${inputCls} w-32`}
            />
            <button
              onClick={() =>
                newCat.name.trim() &&
                act(async () => {
                  await send('/api/categories', 'POST', {
                    name: newCat.name,
                    default_coefficient: newCat.coef === '' ? null : Number(newCat.coef),
                  });
                  setNewCat({ name: '', coef: '' });
                })
              }
              className="border border-gray-300 rounded-lg px-3 text-gray-600 hover:bg-gray-50"
            >
              添加
            </button>
          </div>
        </section>

        {/* Merchant Rules */}
        <section className={sectionCls}>
          <h3 className="font-semibold text-gray-700 mb-1">商户记忆规则</h3>
          <p className="text-xs text-gray-400 mb-2">
            按关键词匹配（不区分大小写，最长关键词优先）；导入账单或手动录入时自动套用类别、对方承担比例、改写描述或自动跳过。
          </p>
          {rules.length > 0 && (
            <div className="flex flex-col gap-1 mb-3">
              {rules.map((r) => (
                <div key={r.id} className="flex items-center gap-2 text-xs flex-wrap">
                  <span className="font-medium text-gray-800 bg-gray-100 rounded px-2 py-0.5">
                    {r.keyword}
                  </span>
                  {r.rename_to && <span className="text-blue-600">→ {r.rename_to}</span>}
                  {r.category && <span className="text-amber-700">{r.category}</span>}
                  {r.coefficient !== null && <span className="text-gray-500">×{r.coefficient}</span>}
                  {!!r.auto_skip && (
                    <span className="text-red-600 bg-red-50 border border-red-200 rounded px-1">
                      导入自动跳过
                    </span>
                  )}
                  <span className="flex-1" />
                  <button
                    onClick={() =>
                      confirm(`删除商户规则「${r.keyword}」？`) &&
                      act(() => send(`/api/rules?id=${r.id}`, 'DELETE'), '已删除规则')
                    }
                    className="text-gray-300 hover:text-red-500"
                    aria-label={`删除规则 ${r.keyword}`}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-center">
            <input
              aria-label="商户关键词"
              value={newRule.keyword}
              onChange={(e) => setNewRule({ ...newRule, keyword: e.target.value })}
              placeholder="关键词，如 TRADER JOE"
              className={inputCls}
            />
            <select
              aria-label="规则类别"
              value={newRule.category}
              onChange={(e) => setNewRule({ ...newRule, category: e.target.value })}
              className={inputCls}
            >
              <option value="">不改类别</option>
              {categories.map((c) => (
                <option key={c.name}>{c.name}</option>
              ))}
            </select>
            <input
              aria-label="规则比例"
              type="number"
              step="0.01"
              min="0"
              value={newRule.coefficient}
              onChange={(e) => setNewRule({ ...newRule, coefficient: e.target.value })}
              placeholder="比例(可空)"
              className={inputCls}
            />
            <input
              aria-label="规则改写名称"
              value={newRule.rename_to}
              onChange={(e) => setNewRule({ ...newRule, rename_to: e.target.value })}
              placeholder="改写描述(可空)"
              className={inputCls}
            />
            <div className="flex items-center gap-2 col-span-2 sm:col-span-1">
              <label className="flex items-center gap-1 text-xs text-gray-600 whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={newRule.auto_skip}
                  onChange={(e) => setNewRule({ ...newRule, auto_skip: e.target.checked })}
                />
                跳过
              </label>
              <button
                type="button"
                disabled={!newRule.keyword.trim()}
                onClick={() =>
                  act(async () => {
                    await send('/api/rules', 'POST', {
                      ...newRule,
                      coefficient: newRule.coefficient === '' ? null : Number(newRule.coefficient),
                    });
                    setNewRule({
                      keyword: '',
                      category: '',
                      coefficient: '',
                      rename_to: '',
                      auto_skip: false,
                    });
                  }, '已保存规则')
                }
                className="bg-blue-600 text-white rounded-lg px-3 py-1.5 text-xs disabled:opacity-40 ml-auto"
              >
                添加规则
              </button>
            </div>
          </div>
        </section>

        {/* Recurring */}
        <section className={sectionCls}>
          <h3 className="font-semibold text-gray-700 mb-1">周期账单</h3>
          <p className="text-xs text-gray-400 mb-2">
            房租、水电、订阅等每月账单。首页先确认金额再入账：固定项直接确认，变动项改完再记。
          </p>
          {recurring.length > 0 && (
            <div className="flex flex-col gap-1 mb-3">
              {recurring.map((r) => (
                <div key={r.id} className={`flex items-center gap-2 ${r.active ? '' : 'opacity-50'}`}>
                  <input
                    type="checkbox"
                    checked={!!r.active}
                    onChange={(e) =>
                      act(() => send('/api/recurring', 'PUT', { id: r.id, active: e.target.checked }))
                    }
                    aria-label="启用"
                  />
                  <span className="text-gray-400 w-12">每月{r.day_of_month}日</span>
                  <span>{r.payer}</span>
                  <span className="font-mono">{fmtMoney(r.amount, r.currency)}</span>
                  <span className="flex-1 truncate">{r.description}</span>
                  {r.category && <span className="text-xs text-amber-700">{r.category}</span>}
                  <span className="text-xs text-gray-400">×{r.coefficient}</span>
                  <button
                    onClick={() =>
                      confirm('删除这个周期账单？') && act(() => send(`/api/recurring?id=${r.id}`, 'DELETE'))
                    }
                    className="text-gray-300 hover:text-red-500"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <select
              value={newRec.payer}
              onChange={(e) => setNewRec({ ...newRec, payer: e.target.value as Payer })}
              className={inputCls}
            >
              {PAYERS.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
            <div className="flex">
              <select
                value={newRec.currency}
                onChange={(e) => setNewRec({ ...newRec, currency: e.target.value as Currency })}
                className="border border-gray-300 border-r-0 rounded-l-lg px-1 text-sm bg-gray-50"
              >
                {CURRENCIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
              <input
                value={newRec.amount}
                onChange={(e) => setNewRec({ ...newRec, amount: e.target.value })}
                type="number"
                step="0.01"
                placeholder="金额"
                className="border border-gray-300 rounded-r-lg px-2 py-1.5 text-sm w-full min-w-0"
              />
            </div>
            <input
              value={newRec.description}
              onChange={(e) => setNewRec({ ...newRec, description: e.target.value })}
              placeholder="款项，如 房租"
              className={`${inputCls} col-span-2`}
            />
            <select
              value={newRec.category}
              onChange={(e) => setNewRec({ ...newRec, category: e.target.value })}
              className={inputCls}
            >
              <option value="">未分类</option>
              {categories.map((c) => (
                <option key={c.name}>{c.name}</option>
              ))}
            </select>
            <input
              value={newRec.coefficient}
              onChange={(e) => setNewRec({ ...newRec, coefficient: e.target.value })}
              type="number"
              step="0.01"
              min="0"
              placeholder="比例"
              className={inputCls}
            />
            <label className="flex items-center gap-1">
              <span className="text-gray-500 text-xs">每月</span>
              <input
                value={newRec.day_of_month}
                onChange={(e) => setNewRec({ ...newRec, day_of_month: e.target.value })}
                type="number"
                min="1"
                max="31"
                className={`${inputCls} w-16`}
              />
              <span className="text-gray-500 text-xs">日</span>
            </label>
            <button
              onClick={() =>
                act(async () => {
                  await send('/api/recurring', 'POST', {
                    ...newRec,
                    amount: Number(newRec.amount),
                    coefficient: Number(newRec.coefficient || 1),
                    day_of_month: Number(newRec.day_of_month || 1),
                  });
                  setNewRec({ ...newRec, amount: '', description: '' });
                }, '已添加')
              }
              className="bg-blue-600 text-white rounded-lg px-3 py-1.5"
            >
              添加周期账单
            </button>
          </div>
        </section>

        {/* FX rates */}
        <section className={sectionCls}>
          <h3 className="font-semibold text-gray-700 mb-1">汇率（1 USD = ? CNY）</h3>
          <p className="text-xs text-gray-400 mb-2">
            每月一个汇率；未设置时仅沿用之前月份。已关账月份的汇率已固定，需先重新打开才能修改。
          </p>
          <div className="flex flex-wrap gap-2 mb-2">
            {rates.map((r) => (
              <span
                key={r.month}
                className="inline-flex items-center gap-1 rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs"
                title={r.source}
              >
                {r.month}: <b>{r.usd_cny}</b>
                <button
                  onClick={() => act(() => removeMonthlyRate(r.month))}
                  className="text-gray-400 hover:text-red-500"
                  aria-label={`删除 ${r.month} 汇率`}
                >
                  ×
                </button>
              </span>
            ))}
            {rates.length === 0 && <span className="text-xs text-gray-400">还没有汇率</span>}
          </div>
          <div className="flex gap-2">
            <input
              type="month"
              value={newRate.month}
              onChange={(e) => setNewRate({ ...newRate, month: e.target.value })}
              className={inputCls}
            />
            <input
              type="number"
              step="0.0001"
              value={newRate.rate}
              onChange={(e) => setNewRate({ ...newRate, rate: e.target.value })}
              placeholder="7.10"
              className={`${inputCls} w-24`}
            />
            <button
              onClick={() =>
                newRate.month && act(() => updateMonthlyRate(newRate.month, Number(newRate.rate)), '已保存')
              }
              className="border border-gray-300 rounded-lg px-3 text-gray-600 hover:bg-gray-50"
            >
              保存
            </button>
            <button
              onClick={() =>
                newRate.month &&
                act(() => updateMonthlyRate(newRate.month, Number(newRate.rate), true), '已获取')
              }
              className="border border-gray-300 rounded-lg px-3 text-gray-600 hover:bg-gray-50"
              title="欧洲央行参考汇率，只发送日期"
            >
              在线获取
            </button>
          </div>
        </section>

        {/* Import presets */}
        <section className={sectionCls}>
          <h3 className="font-semibold text-gray-700 mb-2">导入模板</h3>
          <div className="flex flex-col gap-1">
            {presets.map((p) => (
              <div key={p.name} className="flex items-center gap-2">
                <span className="flex-1">{p.name}</span>
                <span className="text-xs text-gray-400">
                  {p.mode === 'enrich' ? '补充描述' : '导入'} · {p.defaults.currency}
                </span>
                {p.builtin ? (
                  <span className="text-xs text-gray-300 w-8 text-right">内置</span>
                ) : (
                  <button
                    onClick={() =>
                      confirm(`删除模板「${p.name}」？`) &&
                      act(() => send(`/api/presets?id=${p.id}`, 'DELETE'))
                    }
                    className="text-gray-300 hover:text-red-500 w-8 text-right"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </Modal>
  );
}
