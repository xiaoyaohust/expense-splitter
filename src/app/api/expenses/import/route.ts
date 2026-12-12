import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { INSERT_EXPENSE_SQL } from '@/lib/validate';
import { prepareExpense } from '@/lib/expenses';
import { apiError, assertOpen, LedgerError, recordOperation } from '@/lib/operations';
import { Account, Expense } from '@/lib/types';
import { randomUUID } from 'crypto';
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { rows } = body;
    const db = getDb();
    const account = db
      .prepare('SELECT * FROM accounts WHERE id = ? AND active = 1')
      .get(Number(body.account_id)) as Account | undefined;
    if (!Array.isArray(rows) || !rows.length || !account)
      throw new LedgerError('请选择账户和需要导入的记录', 400);
    const totals: Record<string, number> = {};
    for (const r of rows) totals[r.currency] = (totals[r.currency] ?? 0) + Number(r.amount);
    const op = recordOperation(
      db,
      'import',
      `导入 ${String(body.fileName || '账单')}`,
      { fileName: body.fileName, account: account.name, rows: rows.length, totals },
      () => {
        let inserted = 0,
          linked = 0,
          skipped = 0;
        const exists = db.prepare(
          'SELECT expense_id FROM import_claims WHERE account_id = ? AND transaction_key = ?'
        );
        const claim = db.prepare(
          'INSERT INTO import_claims (account_id,transaction_key,expense_id) VALUES (?,?,?)'
        );
        const targets = new Set<number>();
        const keyToId = new Map<string, number>();
        // Process non-refunds first so same-batch refunds can link via `refund_of_key`.
        const ordered = [...rows].sort((a, b) => (a.kind === 'refund' ? 1 : 0) - (b.kind === 'refund' ? 1 : 0));
        for (const r of ordered) {
          const key = String(r.import_hash ?? '').trim();
          if (!key) throw new LedgerError('缺少交易标识，请重新预览文件', 400);
          if (r.payer !== account.payer || r.currency !== account.currency)
            throw new LedgerError('请按账户所属人和币种分别导入', 400);
          const prior = exists.get(account.id, key) as { expense_id: number } | undefined;
          if (r.resolution === 'skip') {
            skipped++;
            continue;
          }
          if (prior && r.resolution !== 'both') {
            keyToId.set(key, prior.expense_id);
            skipped++;
            continue;
          }
          if (r.resolution === 'unresolved')
            throw new LedgerError('请处理黄色重复提示：关联、确认两笔或跳过', 400);
          if (r.resolution === 'link') {
            const target = db
              .prepare('SELECT * FROM expenses WHERE id = ? AND is_split = 0')
              .get(Number(r.link_id)) as Expense | undefined;
            if (
              !target ||
              target.payer !== account.payer ||
              target.currency !== r.currency ||
              Math.abs(target.amount - Number(r.amount)) > 0.005
            )
              throw new LedgerError('关联记录的付款人、金额或币种不符，请重新选择', 400);
            if (targets.has(target.id))
              throw new LedgerError('多行不能关联同一笔记录；请确认是否为两笔消费', 400);
            // An expense already backed by another transaction from this account cannot absorb a
            // second one — that would silently drop a real purchase.
            if (
              db
                .prepare('SELECT 1 FROM import_claims WHERE expense_id = ? AND account_id = ? LIMIT 1')
                .get(target.id, account.id)
            )
              throw new LedgerError(
                `「${target.description}」已对应本账户另一笔流水，不能再关联；请选择跳过或保留两笔`,
                400
              );
            targets.add(target.id);
            assertOpen(db, target.expense_month);
            db.prepare(
              `UPDATE expenses SET account_id = ?,import_hash = COALESCE(import_hash,?),external_id = COALESCE(external_id,?),
            original_description = CASE WHEN import_hash IS NULL OR original_description = '' THEN ? ELSE original_description END,
            expense_date = COALESCE(expense_date,?),note = CASE WHEN INSTR(note,?) = 0 THEN note || ? ELSE note END WHERE id = ?`
            ).run(
              account.id,
              key,
              r.external_id ?? null,
              r.original_description ?? r.description,
              r.expense_date ?? null,
              `银行原文: ${r.original_description ?? r.description}`,
              ` | 银行原文: ${r.original_description ?? r.description}`,
              target.id
            );
            claim.run(account.id, key, target.id);
            keyToId.set(key, target.id);
            linked++;
            continue;
          }
          let resolvedRefundOf = r.refund_of ?? null;
          if (!resolvedRefundOf && r.refund_of_key) {
            resolvedRefundOf = keyToId.get(String(r.refund_of_key)) ?? null;
            if (!resolvedRefundOf)
              throw new LedgerError(`退款「${r.description}」关联的同批消费未被导入，请重新选择原消费`, 400);
          }
          const v = prepareExpense(db, {
            ...r,
            refund_of: resolvedRefundOf,
            account_id: account.id,
            source: account.channel,
            import_hash: key,
          });
          const result = db.prepare(INSERT_EXPENSE_SQL).run(v);
          const insertedId = Number(result.lastInsertRowid);
          // Explicitly confirmed legitimate repeats retain a separate claim without destroying the original.
          const claimKey = prior && r.resolution === 'both' ? `${key}|confirmed:${randomUUID()}` : key;
          claim.run(account.id, claimKey, insertedId);
          keyToId.set(key, insertedId);
          inserted++;
        }
        return { count: inserted, linked, skipped };
      }
    );
    return NextResponse.json({ success: true, ...op.value, operationId: op.operationId }, { status: 201 });
  } catch (e) {
    return apiError(e);
  }
}
