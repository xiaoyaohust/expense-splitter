import type Database from 'better-sqlite3';
import { addDays } from './dates';
import { Account, Expense } from './types';
import { LedgerError, assertOpen, recordOperation } from './operations';
import { round2 } from './money';
export interface OrderGroup {
  key: string;
  date: string | null;
  month: string;
  amount: number;
  itemAmounts: number[];
  items?: { name: string; amount: number }[];
  currency: string;
  description: string;
}
interface StoredOrder extends OrderGroup {
  matches?: { id: number; amount: number }[];
}
export interface OrderRequest {
  account_id: number;
  platform: string;
  groups: OrderGroup[];
  prefix?: string;
}
export function orderKey(account: number, platform: string, key: string) {
  return `${account}:${platform}:${key}`;
}
function accountFor(db: Database.Database, request: OrderRequest) {
  const a = db.prepare('SELECT * FROM accounts WHERE id = ?').get(Number(request.account_id)) as
    Account | undefined;
  if (!a || !['amazon', 'doordash'].includes(request.platform) || !Array.isArray(request.groups))
    throw new LedgerError('请选择付款账户和订单平台', 400);
  return a;
}
function stored(db: Database.Database, key: string) {
  const r = db.prepare('SELECT payload FROM pending_orders WHERE order_key = ?').get(key) as
    { payload: string } | undefined;
  return r ? (JSON.parse(r.payload) as StoredOrder) : null;
}
export function matchOrders(db: Database.Database, request: OrderRequest) {
  const account = accountFor(db, request);
  const occupied = new Map<number, string>();
  for (const r of db.prepare('SELECT order_key,payload FROM pending_orders').all() as {
    order_key: string;
    payload: string;
  }[]) {
    for (const m of (JSON.parse(r.payload) as StoredOrder).matches ?? []) occupied.set(m.id, r.order_key);
  }
  const groups = request.groups.map((group) => {
    if (
      !group.key ||
      !Number.isFinite(group.amount) ||
      group.amount <= 0 ||
      group.currency !== account.currency ||
      !group.description
    )
      throw new LedgerError('订单金额、币种或描述有误', 400);
    const key = orderKey(account.id, request.platform, group.key);
    const prior = stored(db, key);
    if (prior && (prior.amount !== group.amount || prior.currency !== group.currency))
      throw new LedgerError('相同订单号的金额有变化，请先撤销原补充操作');
    const matches = prior?.matches ?? [];
    const matched = round2(matches.reduce((s, m) => s + m.amount, 0));
    const remaining = round2(group.amount - matched);
    let candidates: Expense[] = [];
    let looseCandidates: Expense[] = [];
    if (remaining > 0.005) {
      const merchant = request.platform === 'amazon' ? /amazon|amzn/i : /doordash|door\s*dash|dd\s*\*/i;
      const list = (
        group.date
          ? db
              .prepare(
                `SELECT *,amount*coefficient AS final_amount FROM expenses WHERE is_split = 0 AND archived = 0 AND kind = 'expense' AND account_id = ? AND payer = ? AND currency = ? AND expense_date BETWEEN ? AND ?`
              )
              .all(
                account.id,
                account.payer,
                account.currency,
                addDays(group.date, -3),
                addDays(group.date, 21)
              )
          : db
              .prepare(
                `SELECT *,amount*coefficient AS final_amount FROM expenses WHERE is_split = 0 AND archived = 0 AND kind = 'expense' AND account_id = ? AND payer = ? AND currency = ? AND expense_month = ?`
              )
              .all(account.id, account.payer, account.currency, group.month)
      ) as Expense[];
      const sums = new Set<number>([Math.round(remaining * 100)]);
      // Orders may charge multiple items together. Enumerate small subset sums, bounded for large exports.
      const items = group.itemAmounts
        .filter((a) => Number.isFinite(a) && a > 0)
        .slice(0, 12)
        .map((a) => Math.round(a * 100));
      let subset = new Set<number>([0]);
      for (const item of items) {
        subset = new Set(
          [...subset, ...[...subset].map((s) => s + item)].filter((s) => s <= Math.round(remaining * 100))
        );
      }
      for (const s of subset) if (s > 0) sums.add(s);
      const eligible = list.filter(
        (e) =>
          !occupied.has(e.id) &&
          merchant.test(`${e.original_description} ${e.description}`) &&
          !db.prepare('SELECT 1 FROM month_closes WHERE month = ?').get(e.expense_month)
      );
      candidates = eligible.filter((e) => sums.has(Math.round(e.amount * 100)));
      const strictIds = new Set(candidates.map((e) => e.id));
      looseCandidates = eligible
        .filter((e) => !strictIds.has(e.id))
        .sort((a, b) => Math.abs(a.amount - remaining) - Math.abs(b.amount - remaining))
        .slice(0, 10);
    }
    return {
      ...group,
      items: group.items ?? prior?.items,
      matched,
      remaining,
      matches,
      candidates,
      looseCandidates,
      confident: candidates.length === 1 && Math.abs(candidates[0].amount - remaining) < 0.015,
    };
  });
  return { account, groups };
}
export function applyOrders(
  db: Database.Database,
  request: OrderRequest,
  updates: { key: string; id: number; description?: string; loose?: boolean; completeOrder?: boolean }[]
) {
  return recordOperation(
    db,
    'enrich',
    `补充 ${request.platform} 订单`,
    { account_id: request.account_id, orders: request.groups.length },
    () => {
      const result = matchOrders(db, request);
      const used = new Set<number>();
      let count = 0;
      for (const g of result.groups) {
        const selected = updates.filter((u) => u.key === g.key);
        const matches = [...g.matches];
        const hasLoose = selected.some((u) => u.loose);
        const allCandidates = hasLoose ? [...g.candidates, ...g.looseCandidates] : g.candidates;
        const amount = selected.reduce((s, u) => {
          const pool = u.loose ? allCandidates : g.candidates;
          const e = pool.find((e) => e.id === Number(u.id));
          if (!e || used.has(e.id)) throw new LedgerError('匹配结果已变化，或同一扣款被选中两次，请重新匹配');
          used.add(e.id);
          return s + e.amount;
        }, 0);
        if (!hasLoose && amount > g.remaining + 0.005) throw new LedgerError('选择的扣款合计超过订单剩余金额');
        for (const u of selected) {
          const pool = u.loose ? allCandidates : g.candidates;
          const e = pool.find((e) => e.id === Number(u.id))!;
          assertOpen(db, e.expense_month);
          const description = String(
            u.description ??
              `${request.prefix ?? `${request.platform}: `}${Math.abs(e.amount - g.amount) > 0.005 ? '(部分) ' : ''}${g.description}`
          ).trim();
          if (!description) throw new LedgerError('商品描述不能为空', 400);
          db.prepare(
            "UPDATE expenses SET description = ?,platform = ?,original_description = CASE WHEN original_description = '' THEN description ELSE original_description END WHERE id = ?"
          ).run(description, request.platform, e.id);
          matches.push({ id: e.id, amount: e.amount });
          count++;
        }
        const matched = round2(matches.reduce((s, m) => s + m.amount, 0));
        const forcedComplete = selected.some((u) => u.completeOrder);
        const status =
          forcedComplete || Math.abs(g.amount - matched) < 0.015 ? 'matched' : matched ? 'partial' : 'pending';
        const payload: StoredOrder = {
          key: g.key,
          date: g.date,
          month: g.month,
          amount: g.amount,
          itemAmounts: g.itemAmounts,
          items: g.items,
          currency: g.currency,
          description: g.description,
          matches,
        };
        db.prepare(
          `INSERT INTO pending_orders (order_key,account_id,platform,payload,status) VALUES (?,?,?,?,?) ON CONFLICT(order_key) DO UPDATE SET payload=excluded.payload,status=excluded.status`
        ).run(
          orderKey(result.account.id, request.platform, g.key),
          result.account.id,
          request.platform,
          JSON.stringify(payload),
          status
        );
      }
      if (updates.some((u) => !result.groups.some((g) => g.key === u.key)))
        throw new LedgerError('订单不存在', 400);
      return count;
    }
  );
}
