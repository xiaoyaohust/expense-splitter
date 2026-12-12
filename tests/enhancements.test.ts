import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { NextRequest } from 'next/server';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-enhancements-'));
process.env.EXPENSE_DB_PATH = path.join(dir, 'test.db');

let db: Database.Database;
let orders: typeof import('../src/lib/orders');
let operations: typeof import('../src/lib/operations');
let backup: typeof import('../src/lib/backup');
let parseOrderText: typeof import('../src/lib/orderTextParse').parseOrderText;
let buildRows: typeof import('../src/lib/importParse').buildRows;
let detectLayout: typeof import('../src/lib/importParse').detectLayout;
let BUILTIN_PRESETS: typeof import('../src/lib/presets').BUILTIN_PRESETS;
let matchMerchantRule: typeof import('../src/lib/categorize').matchMerchantRule;
let expensesRoute: typeof import('../src/app/api/expenses/route');
let importRoute: typeof import('../src/app/api/expenses/import/route');
let batchRoute: typeof import('../src/app/api/expenses/batch/route');
let rulesRoute: typeof import('../src/app/api/rules/route');
let monthRoute: typeof import('../src/app/api/month/route');
let closeRoute: typeof import('../src/app/api/month/close/route');
let parseTransferText: typeof import('../src/lib/transferTextParse').parseTransferText;
let splitTotals: typeof import('../src/lib/splitView').splitTotals;
let recurringRoute: typeof import('../src/app/api/recurring/route');
let reconcileRoute: typeof import('../src/app/api/accounts/reconcile/route');

before(async () => {
  const dbMod = await import('../src/lib/db');
  db = dbMod.getDb();
  orders = await import('../src/lib/orders');
  operations = await import('../src/lib/operations');
  backup = await import('../src/lib/backup');
  ({ parseOrderText } = await import('../src/lib/orderTextParse'));
  ({ buildRows, detectLayout } = await import('../src/lib/importParse'));
  ({ BUILTIN_PRESETS } = await import('../src/lib/presets'));
  ({ matchMerchantRule } = await import('../src/lib/categorize'));
  expensesRoute = await import('../src/app/api/expenses/route');
  importRoute = await import('../src/app/api/expenses/import/route');
  batchRoute = await import('../src/app/api/expenses/batch/route');
  rulesRoute = await import('../src/app/api/rules/route');
  monthRoute = await import('../src/app/api/month/route');
  closeRoute = await import('../src/app/api/month/close/route');
  ({ parseTransferText } = await import('../src/lib/transferTextParse'));
  ({ splitTotals } = await import('../src/lib/splitView'));
  recurringRoute = await import('../src/app/api/recurring/route');
  reconcileRoute = await import('../src/app/api/accounts/reconcile/route');
});

function req(url: string, method = 'GET', body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

function reset() {
  for (const t of [
    'month_closes',
    'expenses',
    'settlements',
    'fx_rates',
    'accounts',
    'import_claims',
    'operations',
    'pending_orders',
    'merchant_rules',
  ]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  db.prepare("UPDATE settings SET value = 'CNY' WHERE key IN ('settlement_currency','accounting_currency')").run();
}

function createAccount(payer: 'Yao' | 'Yiqing' = 'Yao', currency: 'CNY' | 'USD' = 'USD', name?: string) {
  const n = name ?? `${payer}-${currency}-${Math.random().toString(36).slice(2, 7)}`;
  const r = db
    .prepare('INSERT INTO accounts (name,payer,currency,channel) VALUES (?,?,?,?)')
    .run(n, payer, currency, 'bank');
  return Number(r.lastInsertRowid);
}

beforeEach(reset);
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('loose fallback order matching handles gift card / tip differences while strict mode still rejects', async () => {
  const acc = createAccount('Yao', 'USD', 'Chase Sapphire');
  const chargeRes = await expensesRoute.POST(
    req('/api/expenses', 'POST', {
      payer: 'Yao',
      account_id: acc,
      amount: 38.5,
      currency: 'USD',
      description: 'DD *DOORDASH',
      coefficient: 0.5,
      expense_month: '2026-03',
      expense_date: '2026-03-15',
    })
  );
  const charge = await chargeRes.json();

  const request = {
    account_id: acc,
    platform: 'doordash',
    groups: [
      {
        key: 'dd-tip-1',
        date: '2026-03-15',
        month: '2026-03',
        amount: 35.0, // bank charged $38.50 after post-delivery tip
        itemAmounts: [18, 12],
        items: [
          { name: 'Ramen', amount: 18 },
          { name: 'Gyoza', amount: 12 },
        ],
        currency: 'USD',
        description: 'Din Tai Fung',
      },
    ],
  };

  const matched = orders.matchOrders(db, request);
  assert.equal(matched.groups[0].candidates.length, 0);
  assert.equal(matched.groups[0].looseCandidates.length, 1);
  assert.equal(matched.groups[0].looseCandidates[0].id, charge.id);

  // Strict apply must reject the mismatched amount
  assert.throws(() => orders.applyOrders(db, request, [{ key: 'dd-tip-1', id: charge.id }]));

  // Explicit loose apply succeeds and marks order complete
  const op = orders.applyOrders(db, request, [
    { key: 'dd-tip-1', id: charge.id, loose: true, completeOrder: true },
  ]);
  assert.equal(op.value, 1);
  const updated = db.prepare('SELECT description, platform FROM expenses WHERE id = ?').get(charge.id) as {
    description: string;
    platform: string;
  };
  assert.match(updated.description, /Din Tai Fung/);
  assert.equal(updated.platform, 'doordash');
  const status = (db.prepare('SELECT status FROM pending_orders').get() as { status: string }).status;
  assert.equal(status, 'matched');

  // Undo reverts both the expense description and the pending order
  operations.undoOperation(db, op.operationId);
  const reverted = db.prepare('SELECT description FROM expenses WHERE id = ?').get(charge.id) as {
    description: string;
  };
  assert.equal(reverted.description, 'DD *DOORDASH');
});

test('same-batch import links refund to same-batch purchase via refund_of_key and inherits sharing', async () => {
  const acc = createAccount('Yao', 'USD', 'Chase Batch');
  const res = await importRoute.POST(
    req('/api/expenses/import', 'POST', {
      account_id: acc,
      fileName: 'chase-march.csv',
      rows: [
        {
          payer: 'Yao',
          amount: -25,
          currency: 'USD',
          description: 'AMZN Mktp Refund',
          coefficient: 1, // should be overridden by original's 0.5
          expense_month: '2026-03',
          expense_date: '2026-03-18',
          category: '',
          source: 'bank',
          import_hash: 'row:refund-1',
          original_description: 'AMZN Mktp Refund',
          kind: 'refund',
          resolution: 'new',
          refund_of_key: 'row:purchase-1',
        },
        {
          payer: 'Yao',
          amount: 100,
          currency: 'USD',
          description: 'AMZN Mktp Purchase',
          coefficient: 0.5,
          expense_month: '2026-03',
          expense_date: '2026-03-10',
          category: '购物',
          source: 'bank',
          import_hash: 'row:purchase-1',
          original_description: 'AMZN Mktp Purchase',
          kind: 'expense',
          resolution: 'new',
        },
      ],
    })
  );
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.count, 2);

  const purchase = db
    .prepare("SELECT * FROM expenses WHERE kind = 'expense'")
    .get() as Record<string, unknown>;
  const refund = db.prepare("SELECT * FROM expenses WHERE kind = 'refund'").get() as Record<string, unknown>;
  assert.equal(refund.refund_of, purchase.id);
  assert.equal(refund.coefficient, 0.5);
  assert.equal(refund.category, '购物');

  // Batch undo removes both atomically
  operations.undoOperation(db, body.operationId);
  const count = (db.prepare('SELECT COUNT(*) AS c FROM expenses').get() as { c: number }).c;
  assert.equal(count, 0);
});

test('local order text parser extracts DoorDash & Amazon receipts with item breakdown', () => {
  const ddText = `
    Order from Din Tai Fung
    March 15, 2026
    1x Pork Xiao Long Bao $16.50
    1x Garlic String Beans $14.00
    Subtotal $30.50
    Tax & Fees $5.80
    Dasher Tip $5.00
    Total $41.30
  `;
  const dd = parseOrderText(ddText, 'doordash', 'USD', '2026-03');
  assert.equal(dd.length, 1);
  assert.equal(dd[0].date, '2026-03-15');
  assert.equal(dd[0].amount, 41.3);
  assert.equal(dd[0].items?.length, 2);
  assert.deepEqual(dd[0].itemAmounts, [16.5, 14]);
  assert.match(dd[0].description, /Din Tai Fung/);

  const amzText = `
    Order #111-1234567-1234567
    Order Placed: March 10, 2026
    Bounty Paper Towels $24.99
    Dawn Dish Soap $8.50
    Grand Total: $36.42
    ---
    Order #112-7654321-7654321
    Order Placed: March 12, 2026
    USB-C Cable $12.99
    Grand Total: $14.12
  `;
  const amz = parseOrderText(amzText, 'amazon', 'USD', '2026-03');
  assert.equal(amz.length, 2);
  assert.equal(amz[0].key, '111-1234567-1234567');
  assert.equal(amz[0].amount, 36.42);
  assert.equal(amz[0].items?.length, 2);
  assert.equal(amz[1].key, '112-7654321-7654321');
  assert.equal(amz[1].amount, 14.12);
});

test('custom merchant rules apply during import (longest keyword wins) and survive backup/restore', async () => {
  await rulesRoute.POST(
    req('/api/rules', 'POST', {
      keyword: 'TRADER',
      category: '购物',
      coefficient: 1,
    })
  );
  await rulesRoute.POST(
    req('/api/rules', 'POST', {
      keyword: 'TRADER JOE',
      category: '买菜',
      coefficient: 0.5,
      rename_to: '缺德舅买菜',
    })
  );
  await rulesRoute.POST(
    req('/api/rules', 'POST', {
      keyword: 'GYM PERSONAL',
      auto_skip: true,
    })
  );

  const rules = await (await rulesRoute.GET()).json();
  assert.equal(rules.length, 3);
  assert.equal(matchMerchantRule('TRADER JOES #123', rules)?.rename_to, '缺德舅买菜');

  const chasePreset = BUILTIN_PRESETS.find((p) => p.name === 'Chase 信用卡')!;
  const grid = [
    ['Transaction Date', 'Post Date', 'Description', 'Amount'],
    ['03/15/2026', '03/16/2026', 'TRADER JOES #123', '-64.20'],
    ['03/16/2026', '03/17/2026', 'GYM PERSONAL FEE', '-50.00'],
  ];
  const parsed = buildRows(
    grid,
    0,
    { ...chasePreset, defaults: { ...chasePreset.defaults, payer: 'Yao' } },
    '2026-03',
    [],
    rules
  );
  assert.equal(parsed[0].description, '缺德舅买菜');
  assert.equal(parsed[0].category, '买菜');
  assert.equal(parsed[0].coefficient, 0.5);
  assert.equal(parsed[1].kind, 'skip');

  // Backup and restore preserves merchant_rules
  const snapshot = db.serialize();
  const preview = backup.prepareRestore(snapshot);
  db.prepare('DELETE FROM merchant_rules').run();
  const fp = backup.databaseFingerprint(db);
  backup.applyRestore(db, preview.token, fp);
  const restoredRules = db.prepare('SELECT * FROM merchant_rules').all();
  assert.equal(restoredRules.length, 3);
});

test('batch update and delete are atomic, reversible, and enforce closed-month / refund guards', async () => {
  const acc = createAccount('Yao', 'CNY', 'Batch Card');
  const e1 = await (
    await expensesRoute.POST(
      req('/api/expenses', 'POST', {
        payer: 'Yao',
        account_id: acc,
        amount: 100,
        currency: 'CNY',
        description: '一',
        coefficient: 1,
        expense_month: '2026-03',
      })
    )
  ).json();
  const e2 = await (
    await expensesRoute.POST(
      req('/api/expenses', 'POST', {
        payer: 'Yao',
        account_id: acc,
        amount: 200,
        currency: 'CNY',
        description: '二',
        coefficient: 1,
        expense_month: '2026-03',
      })
    )
  ).json();

  // Batch update
  const updRes = await batchRoute.POST(
    req('/api/expenses/batch', 'POST', {
      action: 'update',
      ids: [e1.id, e2.id],
      coefficient: 0.5,
      category: '买菜',
    })
  );
  const upd = await updRes.json();
  assert.equal(updRes.status, 200);
  assert.equal(upd.count, 2);
  const afterUpd = db.prepare('SELECT coefficient, category FROM expenses ORDER BY id').all() as {
    coefficient: number;
    category: string;
  }[];
  assert.deepEqual(afterUpd, [
    { coefficient: 0.5, category: '买菜' },
    { coefficient: 0.5, category: '买菜' },
  ]);

  // Undo batch update in one shot
  operations.undoOperation(db, upd.operationId);
  const afterUndo = db.prepare('SELECT coefficient, category FROM expenses ORDER BY id').all() as {
    coefficient: number;
    category: string;
  }[];
  assert.deepEqual(afterUndo, [
    { coefficient: 1, category: '' },
    { coefficient: 1, category: '' },
  ]);

  // Linked refund blocks deleting original alone, but succeeds when both are selected
  const ref = await (
    await expensesRoute.POST(
      req('/api/expenses', 'POST', {
        payer: 'Yao',
        account_id: acc,
        amount: -30,
        currency: 'CNY',
        description: '退款',
        kind: 'refund',
        refund_of: e1.id,
        expense_month: '2026-03',
      })
    )
  ).json();
  const blocked = await batchRoute.POST(
    req('/api/expenses/batch', 'POST', { action: 'delete', ids: [e1.id] })
  );
  assert.equal(blocked.status, 409);

  const delRes = await batchRoute.POST(
    req('/api/expenses/batch', 'POST', { action: 'delete', ids: [e1.id, ref.id, e2.id] })
  );
  const del = await delRes.json();
  assert.equal(delRes.status, 200);
  assert.equal(del.count, 3);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM expenses').get() as { c: number }).c, 0);

  // Undo batch delete restores all 3
  operations.undoOperation(db, del.operationId);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM expenses').get() as { c: number }).c, 3);

  // Closed month blocks batch update
  await closeRoute.POST(req('/api/month/close', 'POST', { month: '2026-03', acceptRate: true }));
  const closedUpd = await batchRoute.POST(
    req('/api/expenses/batch', 'POST', { action: 'update', ids: [e2.id], coefficient: 0 })
  );
  assert.equal(closedUpd.status, 409);
});

test('original-currency subtotals, pre-close counts, and US bank presets detection work accurately', async () => {
  db.prepare("INSERT INTO fx_rates (month, usd_cny, source) VALUES ('2026-03', 7.2, 'manual')").run();
  const usdAcc = createAccount('Yao', 'USD', 'USD Card');
  const cnyAcc = createAccount('Yao', 'CNY', 'WeChat');
  await expensesRoute.POST(
    req('/api/expenses', 'POST', {
      payer: 'Yao',
      account_id: usdAcc,
      amount: 50,
      currency: 'USD',
      description: 'Groceries',
      coefficient: 0.5,
      expense_month: '2026-03',
    })
  );
  await expensesRoute.POST(
    req('/api/expenses', 'POST', {
      payer: 'Yao',
      account_id: cnyAcc,
      amount: 120,
      currency: 'CNY',
      description: '菜市场',
      category: '买菜',
      coefficient: 0.5,
      expense_month: '2026-03',
    })
  );

  const bundle = await (await monthRoute.GET(req('/api/month?month=2026-03'))).json();
  assert.equal(bundle.ledger.byCurrency.Yao.USD, 50);
  assert.equal(bundle.ledger.byCurrency.Yao.CNY, 120);
  assert.equal(bundle.uncategorizedCount, 1);

  // Built-in US card presets auto-detect cleanly
  assert.equal(
    detectLayout([['Date', 'Description', 'Amount'], ['03/15/2026', 'WHOLE FOODS', '42.10']], BUILTIN_PRESETS).preset
      ?.name,
    'Amex 信用卡'
  );
  assert.equal(
    detectLayout(
      [['Posted Date', 'Reference Number', 'Payee', 'Address', 'Amount'], ['03/15/2026', '1', 'COSTCO', 'CA', '-120']],
      BUILTIN_PRESETS
    ).preset?.name,
    'BoA 银行/信用卡'
  );
  assert.equal(
    detectLayout(
      [['Status', 'Date', 'Description', 'Debit', 'Credit'], ['Cleared', '03/15/2026', 'TARGET', '33.00', '']],
      BUILTIN_PRESETS
    ).preset?.name,
    'Citi 信用卡'
  );
  assert.equal(
    detectLayout(
      [
        ['Transaction Date', 'Clearing Date', 'Description', 'Merchant', 'Category', 'Type', 'Amount (USD)'],
        ['03/15/2026', '03/16/2026', 'APPLE', 'Apple', 'Tech', 'Purchase', '9.99'],
      ],
      BUILTIN_PRESETS
    ).preset?.name,
    'Apple Card'
  );
  assert.equal(
    detectLayout(
      [['Trans. Date', 'Post Date', 'Description', 'Amount', 'Category'], ['03/15/2026', '03/16/2026', 'SHELL', '45.00', 'Gas']],
      BUILTIN_PRESETS
    ).preset?.name,
    'Discover 信用卡'
  );
});

test('transfer paste, order-id search, recurring confirm, reconcile and split view', async () => {
  const lines = parseTransferText(
    `2026-03-15 微信 -128.00 买菜\n昨天 支付宝 45.50 打车\n---\n转账-转给Yiqing\n-200.00\n2026年3月15日\n转账备注：房租\n交易单号：4200001234567890`,
    { fallbackMonth: '2026-03', currency: 'CNY', payer: 'Yao', source: 'wechat', today: '2026-03-16' }
  );
  assert.equal(lines.length, 3);
  assert.equal(lines[0].amount, 128);
  assert.equal(lines[0].kind, 'expense');
  assert.equal(lines[0].date, '2026-03-15');
  assert.equal(lines[1].date, '2026-03-15');
  assert.equal(lines[2].description.includes('房租') || lines[2].rawDescription.includes('房租'), true);
  assert.equal(lines[2].external_id, '4200001234567890');
  assert.equal(lines[2].amount, 200);

  const account = createAccount('Yao', 'CNY', 'WeChat Search');
  await expensesRoute.POST(
    req('/api/expenses', 'POST', {
      payer: 'Yao',
      account_id: account,
      amount: 18,
      currency: 'CNY',
      description: '奶茶',
      expense_month: '2026-03',
      expense_date: '2026-03-02',
      external_id: '4200001234567890',
      platform: 'wechat',
    })
  );
  const found = await (await expensesRoute.GET(req('/api/expenses?q=4200001234567890'))).json();
  assert.equal(found.length, 1);

  db.prepare(
    `INSERT INTO recurring (payer, amount, currency, description, category, coefficient, source, day_of_month, active)
     VALUES ('Yao', 100, 'CNY', '房租', '房租', 0.5, 'recurring', 1, 1)`
  ).run();
  const rec = db.prepare('SELECT id FROM recurring').get() as { id: number };
  const generated = await recurringRoute.POST(
    req('/api/recurring', 'POST', {
      action: 'generate',
      month: '2026-03',
      items: [{ id: rec.id, amount: 108.5 }],
    })
  );
  assert.equal(generated.status, 200);
  const rent = db.prepare("SELECT amount FROM expenses WHERE description = '房租'").get() as { amount: number };
  assert.equal(rent.amount, 108.5);

  const check = await (
    await reconcileRoute.GET(req(`/api/accounts/reconcile?account_id=${account}&from=2026-03-01&to=2026-03-31`))
  ).json();
  assert.equal(check.expenseCount, 1);
  assert.equal(check.expenseTotal, 18);

  const split = splitTotals(
    [
      { payer: 'Yao', amount: 100, coefficient: 0, currency: 'CNY', kind: 'expense' },
      { payer: 'Yiqing', amount: 40, coefficient: 0.5, currency: 'CNY', kind: 'expense' },
    ],
    'CNY',
    null
  );
  assert.equal(split.personal, 100);
  assert.equal(split.shared, 40);
  assert.equal(split.paid.Yiqing, 40);
  assert.equal(split.share.Yao, 120);
  assert.equal(split.share.Yiqing, 20);
});
