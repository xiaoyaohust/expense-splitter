'use client';
import { useState } from 'react';
import { MonthBundle, Payer, PAYERS, Currency } from '@/lib/types';
import { updateMonthlyRate } from '@/lib/fxClient';
import { convert, fmtMoney, round2 } from '@/lib/money';
interface Props {
  bundle: MonthBundle;
  onChanged: () => void;
  showToast: (msg: string, type: 'success' | 'error') => void;
}
function owes(n: number) {
  return Math.abs(n) < 0.005
    ? null
    : n > 0
      ? { debtor: 'Yiqing' as Payer, creditor: 'Yao' as Payer }
      : { debtor: 'Yao' as Payer, creditor: 'Yiqing' as Payer };
}
export default function MonthlySummary({ bundle, onChanged, showToast }: Props) {
  const { ledger, settings, fx, month, settlements, outstanding, close } = bundle;
  const cur = settings.settlement_currency;
  const [rateInput, setRateInput] = useState('');
  const [editingRate, setEditingRate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showSettleForm, setShowSettleForm] = useState(false);
  const [form, setForm] = useState({
    from: 'Yiqing' as Payer,
    amount: '',
    currency: cur as Currency,
    note: '',
  });
  const monthOwes = owes(ledger.remaining),
    totalOwes = owes(outstanding);
  async function act(url: string, method: string, body?: unknown) {
    setBusy(true);
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      onChanged();
      return data;
    } catch (e) {
      showToast((e as Error).message, 'error');
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function saveRate(online = false) {
    setBusy(true);
    try {
      if (await updateMonthlyRate(month, Number(rateInput), online)) {
        setEditingRate(false);
        onChanged();
      }
    } catch (e) {
      showToast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function settle(from: Payer, amount: number, currency = cur, note = '', clearMonth = false) {
    const r = await act('/api/settlements', 'POST', {
      month,
      from_payer: from,
      to_payer: PAYERS.find((p) => p !== from),
      amount,
      currency,
      note,
      clearMonth,
    });
    if (r) {
      setShowSettleForm(false);
      showToast('已记录还款；确认账单后可另行关账', 'success');
    }
  }
  async function closeMonth() {
    const reminders: string[] = [];
    if (bundle.pendingRecurring > 0) reminders.push(`${bundle.pendingRecurring} 笔周期账单未生成`);
    if (bundle.pendingOrdersCount > 0) reminders.push(`${bundle.pendingOrdersCount} 笔待匹配订单未关联`);
    if (bundle.uncategorizedCount > 0) reminders.push(`${bundle.uncategorizedCount} 笔未分类`);
    const reminderText = reminders.length ? `\n\n关账前提醒：当前还有 ${reminders.join('、')}。` : '';
    if (
      !confirm(
        `确认 ${month} 账单？关账后账单、还款和汇率将固定。${fx.rate ? `汇率 1 USD = ${fx.rate} CNY${fx.fromMonth !== month ? `（沿用 ${fx.fromMonth}）` : ''}。` : ''}需要调整时可以重新打开。${reminderText}`
      )
    )
      return;
    await act('/api/month/close', 'POST', { month, acceptRate: true });
  }
  async function reopen() {
    setBusy(true);
    try {
      const res = await fetch(`/api/month/close?month=${month}`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error);
      const old = d.fixed.remaining,
        newBalance = d.preview?.remaining ?? 0;
      const delta = newBalance - old;
      if (
        confirm(
          `重新打开 ${month}？固定未结余额 ${fmtMoney(old, d.currency)}，按当前规则重算为 ${fmtMoney(newBalance, d.currency)}（变化 ${fmtMoney(delta, d.currency)}）。之后修改账单会影响累计余额。`
        )
      )
        await act(`/api/month/close?month=${month}`, 'DELETE');
    } catch (e) {
      showToast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-3 mb-6">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {(['Yao', 'Yiqing'] as const).map((p) => {
          const orig = ledger.byCurrency?.[p];
          const origParts: string[] = [];
          if (orig) {
            if (Math.abs(orig.USD) >= 0.005) origParts.push(fmtMoney(orig.USD, 'USD'));
            if (Math.abs(orig.CNY) >= 0.005) origParts.push(fmtMoney(orig.CNY, 'CNY'));
          }
          const showOrig = origParts.length > 1 || (orig && ((cur === 'CNY' && Math.abs(orig.USD) >= 0.005) || (cur === 'USD' && Math.abs(orig.CNY) >= 0.005)));
          return (
            <div
              key={p}
              className={`rounded-xl p-4 text-center border ${p === 'Yao' ? 'bg-blue-50 border-blue-200' : 'bg-purple-50 border-purple-200'}`}
            >
              <div className="text-sm text-gray-600">{p} 实际付款（扣除退款）</div>
              <div className="text-xl sm:text-2xl font-bold mt-1">
                {ledger.missingRate
                  ? '待补齐汇率'
                  : fmtMoney(p === 'Yao' ? ledger.rawYao : ledger.rawYiqing, cur)}
              </div>
              <div className="text-xs text-gray-500 mt-1">
                其中对方承担 {fmtMoney(p === 'Yao' ? ledger.yao : ledger.yiqing, cur)}
              </div>
              {showOrig && (
                <div className="text-[11px] text-gray-400 mt-0.5 font-mono">
                  原币：{origParts.join(' + ')}
                </div>
              )}
            </div>
          );
        })}
        <div className="rounded-xl p-4 text-center border border-gray-200 bg-white col-span-2 sm:col-span-1">
          <div className="text-sm text-gray-600">
            {ledger.missingRate
              ? '本月金额尚不完整'
              : monthOwes
                ? `本月 ${monthOwes.debtor} 应还 ${monthOwes.creditor}`
                : '本月无需还款'}
          </div>
          <div className="text-xl sm:text-2xl font-bold mt-1">
            {ledger.missingRate ? '待补齐汇率' : fmtMoney(Math.abs(ledger.remaining), cur)}
          </div>
          {Math.abs(ledger.settled) >= 0.005 && (
            <div className="text-xs text-gray-500 mt-1">已还款 {fmtMoney(Math.abs(ledger.settled), cur)}</div>
          )}
          {monthOwes && !close && !ledger.missingRate && (
            <button
              disabled={busy}
              onClick={() =>
                confirm(
                  `记录 ${monthOwes.debtor} 已转给 ${monthOwes.creditor} ${fmtMoney(Math.abs(bundle.ledgerBase.remaining), settings.accounting_currency)}？按账本基准币种记录，避免显示换算的分币尾差。`
                ) &&
                settle(
                  monthOwes.debtor,
                  Math.abs(bundle.ledgerBase.remaining),
                  settings.accounting_currency,
                  '本月结清',
                  true
                )
              }
              className="text-xs text-blue-600 border rounded-full px-3 py-1 mt-2 disabled:opacity-50"
            >
              按 {settings.accounting_currency} 记录本月已还清
            </button>
          )}
        </div>
      </div>
      {(ledger.missingRate || bundle.outstandingMissingRate) && (
        <p role="alert" className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3">
          有记录缺少汇率，金额尚不完整；请先补全相关月份汇率，再结清或关账。
        </p>
      )}
      <div className="flex flex-col gap-3 text-sm text-gray-600 bg-white border border-gray-200 rounded-xl p-4">
        <div>
          累计未结清（截至本月）：
          <b>
            {bundle.outstandingMissingRate
              ? '待补齐汇率'
              : totalOwes
                ? `${totalOwes.debtor} → ${totalOwes.creditor} ${fmtMoney(Math.abs(outstanding), cur)}`
                : '无'}
          </b>
          <p className="text-xs text-gray-400 mt-1">
            账本固定以 {settings.accounting_currency} 记结算余额
            {!bundle.outstandingMissingRate
              ? `（${fmtMoney(bundle.outstandingBase, settings.accounting_currency)}，正数表示 Yiqing 应还 Yao）`
              : ''}
            ；切换显示币种只换算展示金额。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span>
            本月汇率：
            {fx.rate
              ? `1 USD = ${fx.rate} CNY${fx.fromMonth !== month ? `（沿用 ${fx.fromMonth}）` : ''}`
              : '未设置'}
          </span>
          {close ? (
            <span className="text-green-700 text-xs">关账已固定</span>
          ) : (
            <button
              onClick={() => {
                setRateInput(fx.rate ? String(fx.rate) : '');
                setEditingRate(!editingRate);
              }}
              className="text-blue-600"
            >
              设置
            </button>
          )}
        </div>
        {editingRate && !close && (
          <div className="flex gap-2 flex-wrap items-center">
            <input
              aria-label="本月汇率"
              type="number"
              step="0.0001"
              value={rateInput}
              onChange={(e) => setRateInput(e.target.value)}
              className="border rounded px-2 py-1 w-28"
            />
            <button disabled={busy} onClick={() => saveRate()} className="text-blue-600">
              保存
            </button>
            <button disabled={busy} onClick={() => saveRate(true)} className="text-blue-600">
              在线获取
            </button>
          </div>
        )}
        <div className="flex justify-between gap-3 flex-wrap items-center">
          {close ? (
            <span className="text-green-700">
              {close.archived ? '已归档 · ' : ''}
              {month} 已关账 · {close.closed_at}
            </span>
          ) : (
            <button onClick={() => setShowSettleForm(!showSettleForm)} className="text-blue-600">
              ＋记录一笔还款
            </button>
          )}
          {close ? (
            !close.archived && (
              <button disabled={busy} onClick={reopen} className="text-blue-600">
                预览变化并重新打开
              </button>
            )
          ) : (
            <button
              disabled={busy || ledger.missingRate}
              onClick={closeMonth}
              className="border border-gray-300 rounded-lg px-3 py-1.5 text-gray-700 disabled:opacity-50"
            >
              确认本月账单并关账
            </button>
          )}
        </div>
      </div>
      {showSettleForm && !close && (
        <div className="flex flex-col gap-2 text-sm bg-white border rounded-xl p-3">
          {monthOwes && !ledger.missingRate && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
              <span>快速填入本月剩余：</span>
              {(['CNY', 'USD'] as const).map((c) => {
                const amt = convert(
                  Math.abs(bundle.ledgerBase.remaining),
                  settings.accounting_currency,
                  c,
                  fx.rate
                );
                if (amt === null) return null;
                const val = round2(amt);
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        from: monthOwes.debtor,
                        currency: c,
                        amount: val.toFixed(2),
                      }))
                    }
                    className="border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 rounded-full px-2.5 py-0.5 font-mono"
                  >
                    {monthOwes.debtor} → {monthOwes.creditor} {fmtMoney(val, c)}
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <select
              aria-label="还款方向"
              value={form.from}
              onChange={(e) => setForm({ ...form, from: e.target.value as Payer })}
              className="border rounded px-2 py-1.5"
            >
              <option value="Yiqing">Yiqing → Yao</option>
              <option value="Yao">Yao → Yiqing</option>
            </select>
            <select
              aria-label="还款币种"
              value={form.currency}
              onChange={(e) => setForm({ ...form, currency: e.target.value as Currency })}
              className="border rounded px-2 py-1.5"
            >
              <option>CNY</option>
              <option>USD</option>
            </select>
            <input
              aria-label="还款金额"
              placeholder="金额"
              type="number"
              step="0.01"
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
              className="border rounded px-2 py-1.5 w-28"
            />
            <input
              aria-label="还款备注"
              placeholder="备注，如微信转账"
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
              className="border rounded px-2 py-1.5 flex-1 min-w-32"
            />
            <button
              disabled={busy}
              onClick={() => settle(form.from, Number(form.amount), form.currency, form.note)}
              className="bg-blue-600 text-white rounded px-3 py-1.5"
            >
              记录还款
            </button>
          </div>
        </div>
      )}
      {!!settlements.length && (
        <div className="text-sm bg-white border rounded-xl px-4 py-2">
          <p className="text-xs text-gray-400 mb-1">本月还款记录（不计入消费）</p>
          {settlements.map((s) => (
            <div key={s.id} className="flex gap-3 items-center py-1">
              <span className="text-xs text-gray-400">{s.settle_date}</span>
              <span>
                {s.from_payer} → {s.to_payer} · {fmtMoney(s.amount, s.currency)}
              </span>
              <span className="text-gray-400 flex-1">{s.note}</span>
              {!close && (
                <button
                  disabled={busy}
                  aria-label="删除还款"
                  onClick={() =>
                    confirm('删除这笔还款记录？') && act(`/api/settlements?id=${s.id}`, 'DELETE')
                  }
                  className="text-gray-400"
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
