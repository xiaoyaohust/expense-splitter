'use client';
import { useCallback, useEffect, useState } from 'react';
import { Account, Currency, Operation, Payer } from '@/lib/types';
import type { OrderRequest } from '@/lib/orders';
import OrderReview from './OrderReview';
import Modal from './Modal';
interface PendingOrder {
  id: number;
  account_id: number;
  account_name: string;
  platform: string;
  payload: string;
  status: string;
}
interface Preview {
  token: string;
  fingerprint: string;
  count: number;
  months: number;
  settlements: number;
}
async function send(url: string, method = 'GET', body?: unknown) {
  const r = await fetch(url, {
    method,
    headers: body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}
export default function LedgerTools({
  initialTab = 'accounts',
  onChanged,
  showToast,
}: {
  initialTab?: string;
  onChanged: () => void;
  showToast: (m: string, t: 'success' | 'error') => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [orders, setOrders] = useState<PendingOrder[]>([]);
  const [archives, setArchives] = useState<{ month: string }[]>([]);
  const [backups, setBackups] = useState<{ name: string; size: number }[]>([]);
  const [form, setForm] = useState({
    name: '',
    payer: 'Yao' as Payer,
    currency: 'CNY' as Currency,
    channel: 'bank',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [review, setReview] = useState<OrderRequest | null>(null);
  const load = useCallback(async () => {
    try {
      const [a, o, p, r, b] = await Promise.all([
        send('/api/accounts'),
        send('/api/operations'),
        send('/api/expenses/enrich'),
        send('/api/archive'),
        send('/api/backup?list=1'),
      ]);
      setAccounts(a);
      setOperations(o);
      setOrders(p);
      setArchives(r);
      setBackups(b);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  async function act(fn: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError('');
    try {
      await fn();
      await load();
      onChanged();
      showToast(message, 'success');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="border-t border-gray-100 pt-4 flex flex-col gap-3">
      <h3 className="font-semibold text-gray-700">账本管理</h3>
      <div className="flex flex-wrap gap-2">
        {[
          ['accounts', '账户'],
          ['history', '操作与撤销'],
          ['orders', `待匹配订单 ${orders.length}`],
          ['archives', '归档'],
          ['restore', '备份恢复'],
        ].map(([id, name]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`text-xs rounded-full border px-3 py-1 ${tab === id ? 'bg-blue-600 text-white border-blue-600' : 'border-gray-300 text-gray-600'}`}
          >
            {name}
          </button>
        ))}
      </div>
      {tab === 'accounts' && (
        <>
          <p className="text-xs text-gray-500">
            同一银行的两张卡请建立不同账户。停用保留历史数据；所属人、币种与渠道固定，改用新账户即可。
          </p>
          {accounts.map((a) => (
            <div key={a.id} className="flex gap-2 items-center text-xs">
              <span className={`flex-1 ${a.active ? '' : 'text-gray-400'}`}>
                {a.name} · {a.payer} · {a.currency} · {a.channel}
              </span>
              <button
                disabled={busy}
                className="text-blue-600"
                onClick={() => {
                  const name = prompt('账户新名称', a.name);
                  if (name?.trim()) act(() => send('/api/accounts', 'PUT', { id: a.id, name }), '已重命名');
                }}
              >
                改名
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  act(
                    () => send('/api/accounts', 'PUT', { id: a.id, active: !a.active }),
                    a.active ? '账户已停用' : '账户已启用'
                  )
                }
                className="text-gray-500"
              >
                {a.active ? '停用' : '启用'}
              </button>
            </div>
          ))}
          <div className="grid grid-cols-2 gap-2">
            <input
              aria-label="账户名称"
              placeholder="如 Yao 的 Chase 卡"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="border rounded px-2 py-1.5 col-span-2"
            />
            <select
              aria-label="账户所属人"
              value={form.payer}
              onChange={(e) => setForm({ ...form, payer: e.target.value as Payer })}
              className="border rounded px-2 py-1.5"
            >
              <option>Yao</option>
              <option>Yiqing</option>
            </select>
            <select
              aria-label="账户币种"
              value={form.currency}
              onChange={(e) => setForm({ ...form, currency: e.target.value as Currency })}
              className="border rounded px-2 py-1.5"
            >
              <option>CNY</option>
              <option>USD</option>
            </select>
            <select
              aria-label="支付渠道"
              value={form.channel}
              onChange={(e) => setForm({ ...form, channel: e.target.value })}
              className="border rounded px-2 py-1.5"
            >
              <option value="bank">银行卡</option>
              <option value="wechat">微信</option>
              <option value="alipay">支付宝</option>
              <option value="cash">现金</option>
            </select>
            <button
              disabled={busy || !form.name.trim()}
              onClick={() =>
                act(async () => {
                  await send('/api/accounts', 'POST', form);
                  setForm({ ...form, name: '' });
                }, '已添加账户')
              }
              className="bg-blue-600 text-white rounded px-3 py-1.5 disabled:opacity-50"
            >
              添加账户
            </button>
          </div>
        </>
      )}
      {tab === 'history' && (
        <>
          <p className="text-xs text-gray-500">
            导入、关联、补充描述、拆分、编辑和还款均可撤销。如记录有后续修改，先撤销后续操作；已关账月份需先重新打开。
          </p>
          {!operations.length && <p className="text-gray-400">还没有操作记录</p>}
          {operations.map((o) => {
            const summary = JSON.parse(o.summary);
            return (
              <div key={o.id} className="flex items-start gap-2 border-t border-gray-100 pt-2 text-xs">
                <div className="flex-1 min-w-0">
                  <p>
                    {o.label}
                    {o.undone_at ? ' · 已撤销' : ''}
                  </p>
                  <p className="text-gray-400">
                    {o.created_at}
                    {summary.account ? ` · ${summary.account}` : ''}
                    {summary.rows ? ` · ${summary.rows} 行` : ''}
                  </p>
                  {summary.totals && (
                    <p className="text-gray-500">
                      文件所选原币金额：
                      {Object.entries(summary.totals)
                        .map(([c, v]) => `${c} ${Number(v).toFixed(2)}`)
                        .join(' / ')}
                    </p>
                  )}
                </div>
                {!o.undone_at && (
                  <button
                    disabled={busy}
                    className="text-blue-600 shrink-0"
                    onClick={() =>
                      confirm(`撤销「${o.label}」？系统会保留其他未涉及的记录。`) &&
                      act(() => send('/api/operations', 'POST', { id: o.id }), '已撤销')
                    }
                  >
                    撤销
                  </button>
                )}
              </div>
            );
          })}
        </>
      )}
      {tab === 'orders' && (
        <>
          <p className="text-xs text-gray-500">导入银行账单后，在这里重试。部分匹配会显示剩余金额。</p>
          {!orders.length && <p className="text-gray-400">没有待匹配订单</p>}
          {orders.map((o) => {
            const g = JSON.parse(o.payload);
            const matched = (g.matches ?? []).reduce((s: number, m: { amount: number }) => s + m.amount, 0);
            return (
              <div key={o.id} className="flex items-center gap-2 border-t pt-2 text-xs">
                <div className="flex-1 min-w-0">
                  <p className="break-words">{g.description}</p>
                  <p className="text-gray-400">
                    {o.account_name} · {o.platform} · 剩余 {g.currency} {(g.amount - matched).toFixed(2)}
                  </p>
                </div>
                <button
                  disabled={busy}
                  className="text-blue-600"
                  onClick={() => setReview({ account_id: o.account_id, platform: o.platform, groups: [g] })}
                >
                  重试匹配
                </button>
              </div>
            );
          })}
        </>
      )}
      {tab === 'archives' && (
        <>
          <p className="text-xs text-gray-500">
            归档会固定月汇率与未结余额，保留原始记录供查看和备份，不会物理删除。取消归档后月份仍保持关账，可回到对应月份重新打开。
          </p>
          {!archives.length && <p className="text-gray-400">没有归档月份</p>}
          {archives.map((a) => (
            <div key={a.month} className="flex items-center justify-between text-xs">
              <span>{a.month}</span>
              <button
                disabled={busy}
                onClick={() =>
                  act(() => send(`/api/archive?month=${a.month}`, 'DELETE'), '已取消归档，账单仍保持关账')
                }
                className="text-blue-600"
              >
                取消归档
              </button>
            </div>
          ))}
        </>
      )}
      {tab === 'restore' && (
        <>
          <p className="text-xs text-gray-500">
            选择 .db 备份，先预览笔数，再确认替换当前账本。恢复前会自动保存当前账本；文件仅在本机处理。
          </p>
          <input
            aria-label="选择账本备份"
            type="file"
            accept=".db,.sqlite,.sqlite3"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                setPreview(null);
                act(async () => {
                  const form = new FormData();
                  form.set('file', file);
                  setPreview(await send('/api/backup', 'POST', form));
                }, '备份预览已准备好');
              }
            }}
          />
          {preview && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm">
              <p>
                将恢复 {preview.count} 笔账单、{preview.months} 个月份、{preview.settlements}{' '}
                笔还款。当前账本会被替换。
              </p>
              <button
                disabled={busy}
                className="bg-blue-600 text-white rounded px-3 py-1.5 mt-2"
                onClick={() =>
                  confirm('确认用预览中的备份替换当前账本？恢复前会自动备份当前数据。') &&
                  act(async () => {
                    await send('/api/backup', 'PUT', preview);
                    setPreview(null);
                  }, '已恢复，恢复前的账本也已自动备份')
                }
              >
                确认恢复
              </button>
            </div>
          )}
          <p className="text-xs text-gray-500">本机自动备份：</p>
          {backups.map((b) => (
            <a
              key={b.name}
              href={`/api/backup?name=${encodeURIComponent(b.name)}`}
              className="text-xs text-blue-600 break-all"
            >
              ↓ {b.name}（{Math.ceil(b.size / 1024)} KB）
            </a>
          ))}
          {!backups.length && <p className="text-xs text-gray-400">尚无自动备份</p>}
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {review && (
        <Modal title="重试匹配订单" onClose={() => setReview(null)} wide>
          <OrderReview
            request={review}
            onBack={() => setReview(null)}
            onDone={(message) => {
              setReview(null);
              load();
              onChanged();
              showToast(message, 'success');
            }}
          />
        </Modal>
      )}
    </section>
  );
}
