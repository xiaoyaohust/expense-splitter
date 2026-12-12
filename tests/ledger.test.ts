import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { NextRequest } from 'next/server';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-splitter-test-'));
process.env.EXPENSE_DB_PATH = path.join(directory, 'test.db');
let db: Database.Database;
let database: typeof import('../src/lib/db');
let ledger: typeof import('../src/lib/ledger');
let operations: typeof import('../src/lib/operations');
let expenses: typeof import('../src/app/api/expenses/route');
let expense: typeof import('../src/app/api/expenses/[id]/route');
let split: typeof import('../src/app/api/expenses/[id]/split/route');
let importing: typeof import('../src/app/api/expenses/import/route');
let check: typeof import('../src/app/api/expenses/import/check/route');
let settlements: typeof import('../src/app/api/settlements/route');
let fx: typeof import('../src/app/api/fx-rates/route');
let orders: typeof import('../src/lib/orders');
let backup: typeof import('../src/lib/backup');
let parsing: typeof import('../src/lib/importParse');
let presets: typeof import('../src/lib/presets');
let monthAPI: typeof import('../src/app/api/month/route');
before(async () => {
  database = await import('../src/lib/db');
  ledger = await import('../src/lib/ledger');
  operations = await import('../src/lib/operations');
  expenses = await import('../src/app/api/expenses/route');
  expense = await import('../src/app/api/expenses/[id]/route');
  split = await import('../src/app/api/expenses/[id]/split/route');
  importing = await import('../src/app/api/expenses/import/route');
  check = await import('../src/app/api/expenses/import/check/route');
  settlements = await import('../src/app/api/settlements/route');
  fx = await import('../src/app/api/fx-rates/route');
  orders = await import('../src/lib/orders');
  backup = await import('../src/lib/backup');
  parsing = await import('../src/lib/importParse');
  presets = await import('../src/lib/presets');
  monthAPI = await import('../src/app/api/month/route');
  db = database.getDb();
});
beforeEach(() => {
  db.prepare('DELETE FROM month_closes').run();
  for (const t of [
    'expenses',
    'settlements',
    'fx_rates',
    'operations',
    'import_claims',
    'pending_orders',
    'accounts',
    'recurring',
  ])
    db.prepare(`DELETE FROM ${t}`).run();
  db.prepare(
    "UPDATE settings SET value = 'CNY' WHERE key IN ('accounting_currency','settlement_currency')"
  ).run();
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'retention_months'").run();
});
after(() => {
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});
function req(url: string, body?: unknown, method = 'POST') {
  return new NextRequest(`http://localhost${url}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
}
function fixture(patch: Record<string, unknown> = {}) {
  return {
    payer: 'Yao',
    amount: 100,
    currency: 'CNY',
    description: '买菜',
    coefficient: 0.5,
    expense_month: '2026-11',
    expense_date: '2026-11-10',
    ...patch,
  };
}
async function add(patch: Record<string, unknown> = {}) {
  const response = await expenses.POST(req('/api/expenses', fixture(patch)));
  const data = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  return data;
}
function account(payer = 'Yao', currency = 'CNY', name = '测试账户') {
  return Number(
    db
      .prepare('INSERT INTO accounts (name,payer,currency,channel) VALUES (?,?,?,?)')
      .run(name, payer, currency, 'bank').lastInsertRowid
  );
}
function rate(month = '2026-11', value = 7) {
  db.prepare('INSERT INTO fx_rates (month,usd_cny) VALUES (?,?)').run(month, value);
}
function month(m = '2026-11') {
  return ledger.computeLedger(db, 'CNY').get(m)!;
}
async function importRows(a: number, rows: unknown[]) {
  return importing.POST(req('/api/expenses/import', { account_id: a, fileName: 'sample.csv', rows }));
}
const ctx = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });

test('legacy database migration preserves original rows, coefficients and dates', () => {
  const old = new Database(':memory:');
  old.exec(
    "CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT,payer TEXT NOT NULL,amount REAL NOT NULL,description TEXT NOT NULL,coefficient REAL NOT NULL DEFAULT 1,expense_month TEXT NOT NULL,created_at TEXT DEFAULT (datetime('now'))); INSERT INTO expenses (payer,amount,description,coefficient,expense_month) VALUES ('Yao',100,'旧账',0.5,'2010-01');"
  );
  database.migrate(old);
  const row = old.prepare('SELECT * FROM expenses').get() as Record<string, unknown>;
  assert.equal(row.amount, 100);
  assert.equal(row.coefficient, 0.5);
  assert.equal(row.original_description, '旧账');
  assert.ok(row.account_id);
  assert.equal(ledger.computeLedger(old, 'CNY').get('2010-01')?.remaining, 50);
  old.close();
});
test('sharing weights and actual spending have separate totals', async () => {
  await add();
  await add({ payer: 'Yiqing', amount: 20 });
  await add({ amount: 70, coefficient: 0 });
  assert.equal(month().remaining, 40);
  assert.equal(month().rawYao, 170);
  assert.equal(month().yao, 50);
  assert.equal(month().byCategory['未分类'], 190);
});
test('income and own-account transfers do not count as spending or debt, even without FX', async () => {
  await add({ kind: 'income', amount: -300, currency: 'USD' });
  await add({ kind: 'transfer', amount: 500, currency: 'USD' });
  assert.equal(month().remaining, 0);
  assert.deepEqual(month().byCategory, {});
  assert.equal(month().missingRate, false);
});
test('closing freezes FX and all financial mutations, changing display currency keeps a paid month at zero', async () => {
  rate();
  const row = await add({ amount: 100, currency: 'USD', coefficient: 1 });
  const r = await settlements.POST(
    req('/api/settlements', {
      month: '2026-11',
      from_payer: 'Yiqing',
      to_payer: 'Yao',
      currency: 'CNY',
      amount: 700,
    })
  );
  assert.equal(r.status, 201);
  ledger.closeMonth(db, '2026-11');
  assert.equal(month().remaining, 0);
  assert.equal((await fx.PUT(req('/api/fx-rates', { month: '2026-11', usd_cny: 8 }, 'PUT'))).status, 409);
  assert.equal(
    (await expense.DELETE(req(`/api/expenses/${row.id}`, undefined, 'DELETE'), ctx(row.id))).status,
    409
  );
  assert.equal(
    (await expense.PUT(req(`/api/expenses/${row.id}`, fixture({ currency: 'USD' }), 'PUT'), ctx(row.id)))
      .status,
    409
  );
  assert.equal(
    (
      await settlements.POST(
        req('/api/settlements', {
          month: '2026-11',
          from_payer: 'Yiqing',
          to_payer: 'Yao',
          currency: 'CNY',
          amount: 20,
        })
      )
    ).status,
    409
  );
  db.prepare("UPDATE settings SET value='USD' WHERE key='settlement_currency'").run();
  assert.equal(ledger.computeLedger(db, 'USD').get('2026-11')?.remaining, 0);
});
test('a closed month keeps its carried-forward rate when an earlier open rate changes', async () => {
  rate('2026-10', 7);
  await add({ currency: 'USD' });
  assert.throws(() => ledger.closeMonth(db, '2026-11'), /沿用/);
  ledger.closeMonth(db, '2026-11', true);
  db.prepare("UPDATE fx_rates SET usd_cny=8 WHERE month='2026-10'").run();
  assert.equal(month().remaining, 350);
  assert.equal(ledger.monthRate(db, '2026-11').rate, 7);
});
test('future rates do not silently price older debt, incomplete months cannot close or clear', async () => {
  rate('2026-12', 7);
  await add({ currency: 'USD' });
  assert.equal(month().missingRate, true);
  assert.throws(() => ledger.closeMonth(db, '2026-11', true), /缺少汇率/);
  const r = await settlements.POST(
    req('/api/settlements', {
      month: '2026-11',
      from_payer: 'Yiqing',
      to_payer: 'Yao',
      currency: 'CNY',
      amount: 1,
      clearMonth: true,
    })
  );
  assert.equal(r.status, 409);
});
test('FX impact preview rolls back and includes later months using that rate', async () => {
  rate('2026-10', 7);
  await add({ currency: 'USD' });
  const response = await fx.GET(req('/api/fx-rates?month=2026-10&rate=8', undefined, 'GET'));
  const preview = await response.json();
  assert.equal(preview.changes[0].before, 350);
  assert.equal(preview.changes[0].after, 400);
  assert.equal(month().remaining, 350);
});
test('account scoped dedup preserves same-day identical purchases and independent accounts', async () => {
  const a = account(),
    b = account('Yiqing', 'CNY', '另一张卡');
  const rows = [
    fixture({ account_id: a, import_hash: 'same', kind: 'expense' }),
    fixture({ account_id: a, import_hash: 'same|occ:2', kind: 'expense' }),
  ];
  assert.equal((await (await importRows(a, rows)).json()).count, 2);
  assert.equal((await (await importRows(a, rows)).json()).count, 0);
  assert.equal(
    (await (await importRows(b, [fixture({ payer: 'Yiqing', import_hash: 'same' })])).json()).count,
    1
  );
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM expenses').get() as { n: number }).n, 3);
});
test('suspected duplicate check never suggests the other person', async () => {
  const a = account();
  await add({ payer: 'Yiqing' });
  const r = await check.POST(
    req('/api/expenses/import/check', {
      account_id: a,
      rows: [{ key: 'new', date: '2026-11-10', amount: 100, currency: 'CNY', month: '2026-11' }],
    })
  );
  assert.equal((await r.json())[0].candidates.length, 0);
});
test('linking bank data preserves manual description/sharing/category, undo restores it and the claim', async () => {
  const a = account();
  const old = await add({ description: '自己写的菜名', category: '食材', coefficient: 0.3 });
  const r = await importRows(a, [
    fixture({
      import_hash: 'tx-1',
      description: 'BANK GROCERY',
      original_description: 'BANK GROCERY',
      resolution: 'link',
      link_id: old.id,
    }),
  ]);
  const data = await r.json();
  assert.equal(data.linked, 1);
  const linked = db.prepare('SELECT * FROM expenses WHERE id = ?').get(old.id) as Record<string, unknown>;
  assert.equal(linked.description, '自己写的菜名');
  assert.equal(linked.coefficient, 0.3);
  assert.equal(linked.category, '食材');
  assert.equal(linked.account_id, a);
  operations.undoOperation(db, data.operationId);
  assert.equal(
    (db.prepare('SELECT account_id FROM expenses WHERE id = ?').get(old.id) as { account_id: null })
      .account_id,
    null
  );
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM import_claims').get() as { n: number }).n, 0);
});
test('an import batch is atomic if a later row has invalid account/currency', async () => {
  const a = account();
  const r = await importRows(a, [
    fixture({ import_hash: 'a' }),
    fixture({ import_hash: 'b', currency: 'USD' }),
  ]);
  assert.equal(r.status, 400);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM expenses').get() as { n: number }).n, 0);
});
test('confirmed legitimate repeats are possible but do not disable future duplicate detection', async () => {
  const a = account();
  await importRows(a, [fixture({ import_hash: 'x' })]);
  const r = await importRows(a, [fixture({ import_hash: 'x', resolution: 'both' })]);
  assert.equal((await r.json()).count, 1);
  assert.equal((await (await importRows(a, [fixture({ import_hash: 'x' })])).json()).count, 0);
});
test('split retains original and import identity, undo does not disturb other expenses', async () => {
  const a = account();
  const imported = await (await importRows(a, [fixture({ import_hash: 'origin' })])).json();
  const original = db.prepare('SELECT id FROM expenses').get() as { id: number };
  const response = await split.POST(
    req(`/api/expenses/${original.id}/split`, {
      parts: [
        { amount: 40, payer: 'Yao', coefficient: 0, description: '个人', category: '个人' },
        { amount: 60, payer: 'Yao', coefficient: 0.5, description: '共同', category: '食材' },
      ],
    }),
    ctx(original.id)
  );
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(month().remaining, 30);
  assert.equal((await (await importRows(a, [fixture({ import_hash: 'origin' })])).json()).count, 0);
  const unrelated = await add({ amount: 20 });
  operations.undoOperation(db, result.operationId);
  assert.equal(month().remaining, 60);
  assert.ok(db.prepare('SELECT id FROM expenses WHERE id = ?').get(unrelated.id));
  operations.undoOperation(db, imported.operationId);
  assert.equal(month().remaining, 10);
});
test('split amounts use cents and cannot change who actually paid', async () => {
  const row = await add({ amount: 10.01 });
  let response = await split.POST(
    req('/split', {
      parts: [
        { amount: 5, payer: 'Yao', coefficient: 0.5, description: 'a' },
        { amount: 5.01, payer: 'Yiqing', coefficient: 0.5, description: 'b' },
      ],
    }),
    ctx(row.id)
  );
  assert.equal(response.status, 400);
  response = await split.POST(
    req('/split', {
      parts: [
        { amount: 5, payer: 'Yao', coefficient: 0.5, description: 'a' },
        { amount: 5.01, payer: 'Yao', coefficient: 0.5, description: 'b' },
      ],
    }),
    ctx(row.id)
  );
  assert.equal(response.status, 200);
});
test('undo rejects later edits instead of silently overwriting them', async () => {
  const a = account();
  const imported = await (await importRows(a, [fixture({ import_hash: 'edit' })])).json();
  const row = db.prepare('SELECT id FROM expenses').get() as { id: number };
  await expense.PUT(
    req('/expense', fixture({ account_id: a, description: '后来的编辑' }), 'PUT'),
    ctx(row.id)
  );
  assert.throws(() => operations.undoOperation(db, imported.operationId), /后续操作/);
  assert.equal(
    (db.prepare('SELECT description FROM expenses WHERE id = ?').get(row.id) as { description: string })
      .description,
    '后来的编辑'
  );
});
test('partial refunds inherit original sharing and cannot exceed the purchase, including across closed months', async () => {
  const original = await add({ coefficient: 0.3, category: '食材' });
  ledger.closeMonth(db, '2026-11');
  const refund = await add({
    kind: 'refund',
    amount: -40,
    refund_of: original.id,
    expense_month: '2026-12',
    expense_date: '2026-12-05',
    coefficient: 1,
  });
  assert.equal(refund.coefficient, 0.3);
  assert.equal(refund.category, '食材');
  assert.equal(month('2026-12').remaining, -12);
  const response = await expenses.POST(
    req(
      '/expense',
      fixture({ kind: 'refund', amount: -70, refund_of: original.id, expense_month: '2026-12' })
    )
  );
  assert.equal(response.status, 400);
  assert.equal(month('2026-12').remaining, -12);
});
test('archiving preserves opening debt, original rows, refund references and import claims', async () => {
  const a = account();
  await importRows(a, [
    fixture({ import_hash: 'old', expense_month: '2010-01', expense_date: '2010-01-10' }),
  ]);
  db.prepare("UPDATE settings SET value='24' WHERE key='retention_months'").run();
  const before = month('2010-01').remaining;
  assert.equal(ledger.archiveExpired(db), 1);
  assert.equal(month('2010-01').remaining, before);
  assert.equal((db.prepare('SELECT archived FROM expenses').get() as { archived: number }).archived, 1);
  assert.equal(
    (
      await (
        await importRows(a, [
          fixture({ import_hash: 'old', expense_month: '2010-01', expense_date: '2010-01-10' }),
        ])
      ).json()
    ).count,
    0
  );
  const search = await expenses.GET(req('/api/expenses?q=买菜', undefined, 'GET'));
  assert.equal((await search.json()).length, 0);
  const archived = await expenses.GET(req('/api/expenses?month=2010-01', undefined, 'GET'));
  assert.equal((await archived.json()).length, 1);
});
test('cumulative balance is converted once from the permanent accounting currency', async () => {
  rate('2026-10', 7);
  rate('2026-11', 8);
  await add({ amount: 700, coefficient: 1, expense_month: '2026-10' });
  await add({ amount: 800, coefficient: 1 });
  db.prepare("UPDATE settings SET value='USD' WHERE key='settlement_currency'").run();
  const r = await monthAPI.GET(req('/api/month?month=2026-11', undefined, 'GET'));
  const d = await r.json();
  assert.equal(d.outstandingBase, 1500);
  assert.equal(d.outstanding, 187.5);
});
test('order matching stays within account and merchant, ambiguous matches are not confident', async () => {
  const a = account('Yao', 'USD'),
    b = account('Yao', 'USD', '另一账户');
  await add({ currency: 'USD', account_id: a, description: 'AMZN Mktp 1' });
  await add({ currency: 'USD', account_id: a, description: 'AMZN Mktp 2' });
  await add({ currency: 'USD', account_id: a, description: 'OTHER SHOP' });
  await add({ currency: 'USD', account_id: b, description: 'AMZN Mktp other' });
  const result = orders.matchOrders(db, {
    account_id: a,
    platform: 'amazon',
    groups: [
      {
        key: 'order1',
        date: '2026-11-10',
        month: '2026-11',
        amount: 100,
        itemAmounts: [100],
        currency: 'USD',
        description: '商品',
      },
    ],
  });
  assert.equal(result.groups[0].candidates.length, 2);
  assert.equal(result.groups[0].confident, false);
});
test('order enrichment preserves bank source/original description, queues partial shipments and is reversible', async () => {
  const a = account('Yao', 'USD');
  const first = await add({
    currency: 'USD',
    account_id: a,
    amount: 40,
    description: 'AMZN A',
    source: 'bank',
  });
  const request = {
    account_id: a,
    platform: 'amazon',
    groups: [
      {
        key: 'ord',
        date: '2026-11-10',
        month: '2026-11',
        amount: 100,
        itemAmounts: [40, 60],
        currency: 'USD',
        description: '商品A; 商品B',
      },
    ],
  };
  const op = orders.applyOrders(db, request, [{ key: 'ord', id: first.id }]);
  const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(first.id) as Record<string, unknown>;
  assert.equal(row.source, 'bank');
  assert.equal(row.original_description, 'AMZN A');
  assert.equal(row.platform, 'amazon');
  assert.equal(
    (db.prepare('SELECT status FROM pending_orders').get() as { status: string }).status,
    'partial'
  );
  const second = await add({ currency: 'USD', account_id: a, amount: 60, description: 'AMZN B' });
  assert.equal(orders.matchOrders(db, request).groups[0].candidates[0].id, second.id);
  const finish = orders.applyOrders(db, request, [{ key: 'ord', id: second.id }]);
  assert.equal(
    (db.prepare('SELECT status FROM pending_orders').get() as { status: string }).status,
    'matched'
  );
  operations.undoOperation(db, finish.operationId);
  operations.undoOperation(db, op.operationId);
  assert.equal(
    (db.prepare('SELECT description FROM expenses WHERE id = ?').get(first.id) as { description: string })
      .description,
    'AMZN A'
  );
});
test('unmatched orders persist without adding expenses', () => {
  const a = account('Yao', 'USD');
  orders.applyOrders(
    db,
    {
      account_id: a,
      platform: 'doordash',
      groups: [
        {
          key: 'dd1',
          date: '2026-11-10',
          month: '2026-11',
          amount: 25,
          itemAmounts: [25],
          currency: 'USD',
          description: '晚餐',
        },
      ],
    },
    []
  );
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM expenses').get() as { n: number }).n, 0);
  assert.equal(
    (db.prepare('SELECT status FROM pending_orders').get() as { status: string }).status,
    'pending'
  );
});
test('restore previews current and legacy databases, makes a safety backup and rejects stale previews', async () => {
  await add({ description: '备份中的记录' });
  const data = db.serialize();
  const preview = backup.prepareRestore(data);
  assert.equal(preview.count, 1);
  const stamp = backup.databaseFingerprint(db);
  await add({ description: '预览后新记录' });
  assert.throws(() => backup.applyRestore(db, preview.token, stamp), /预览后账本有更新/);
  const fresh = backup.prepareRestore(data);
  const result = backup.applyRestore(db, fresh.token, backup.databaseFingerprint(db));
  assert.ok(fs.existsSync(path.join(directory, 'backups', result.backup)));
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM expenses').get() as { n: number }).n, 1);
  const old = new Database(':memory:');
  old.exec(
    "CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT,payer TEXT NOT NULL,amount REAL NOT NULL,description TEXT NOT NULL,coefficient REAL NOT NULL DEFAULT 1,expense_month TEXT NOT NULL,created_at TEXT DEFAULT (datetime('now'))); INSERT INTO expenses (payer,amount,description,expense_month) VALUES ('Yao',12,'legacy','2010-01');"
  );
  assert.equal(backup.prepareRestore(old.serialize()).count, 1);
  old.close();
});
test('uploaded triggers are never executed during restore preview', () => {
  const incoming = new Database(':memory:');
  incoming.exec(
    "CREATE TABLE expenses (id INTEGER PRIMARY KEY,payer TEXT,amount REAL,description TEXT,coefficient REAL,expense_month TEXT,created_at TEXT); INSERT INTO expenses VALUES (1,'Yao',50,'safe',0.5,'2026-11','now'); CREATE TRIGGER hostile AFTER INSERT ON expenses BEGIN DELETE FROM expenses; END;"
  );
  const preview = backup.prepareRestore(incoming.serialize());
  assert.equal(preview.count, 1);
  incoming.close();
});
test('CSV parsing preserves same-day repeats and separates ordinary income from refunds', () => {
  const p = presets.blankPreset();
  p.defaults.payer = 'Yao';
  p.columns = { date: ['日期'], amount: ['金额'], description: ['描述'], direction: ['方向'] };
  const rows = parsing.buildRows(
    [
      ['日期', '金额', '描述', '方向'],
      ['2026-11-10', '20', '咖啡', '支出'],
      ['2026-11-10', '20', '咖啡', '支出'],
      ['2026-11-11', '100', '工资', '收入'],
      ['2026-11-11', '20', '退款', '收入'],
      ['bad', '10', '坏日期', '支出'],
    ],
    0,
    p,
    '2026-11',
    []
  );
  assert.notEqual(rows[0].key, rows[1].key);
  assert.equal(rows[2].kind, 'income');
  assert.equal(rows[3].kind, 'refund');
  assert.equal(rows[4].kind, 'invalid');
});

test('undo cannot change sharing beneath a later linked refund', async () => {
  const row = await add({ coefficient: 0.5 });
  await expense.PUT(req('/expense', fixture({ coefficient: 0.3 }), 'PUT'), ctx(row.id));
  const editId = (
    db.prepare("SELECT id FROM operations WHERE kind='edit' ORDER BY id DESC LIMIT 1").get() as { id: number }
  ).id;
  await add({ kind: 'refund', amount: -10, refund_of: row.id });
  assert.throws(() => operations.undoOperation(db, editId), /关联退款/);
  assert.equal(
    (db.prepare('SELECT coefficient FROM expenses WHERE id=?').get(row.id) as { coefficient: number })
      .coefficient,
    0.3
  );
});
test('backup round-trip preserves locked/archived snapshots and rejects invalid snapshots', async () => {
  await add({ expense_month: '2010-01', expense_date: '2010-01-10' });
  db.prepare("UPDATE settings SET value='24' WHERE key='retention_months'").run();
  ledger.archiveExpired(db);
  const preview = backup.prepareRestore(db.serialize());
  backup.applyRestore(db, preview.token, backup.databaseFingerprint(db));
  assert.equal(month('2010-01').remaining, 50);
  assert.equal(ledger.getClose(db, '2010-01')?.archived, 1);
  db.prepare("UPDATE month_closes SET snapshot='{}'").run();
  assert.throws(() => backup.prepareRestore(db.serialize()), /快照/);
});

test('DoorDash exports without order numbers get stable distinct identities across files', () => {
  const p = presets.blankPreset();
  p.defaults.source = 'doordash';
  p.columns = { date: ['Date'], amount: ['Amount'], description: ['Description'] };
  const first = parsing.buildEnrichGroups(
    parsing.buildRows(
      [
        ['Date', 'Amount', 'Description'],
        ['2026-11-10', '25', '晚餐'],
      ],
      0,
      p,
      '2026-11',
      []
    )
  );
  const second = parsing.buildEnrichGroups(
    parsing.buildRows(
      [
        ['Date', 'Amount', 'Description'],
        ['2026-11-11', '26', '午餐'],
      ],
      0,
      p,
      '2026-11',
      []
    )
  );
  assert.notEqual(first[0].key, second[0].key);
});
test('a full-clear shortcut refuses stale amounts and currency rounding residuals', async () => {
  rate();
  await add({ amount: 1, coefficient: 1 });
  const response = await settlements.POST(
    req('/api/settlements', {
      month: '2026-11',
      from_payer: 'Yiqing',
      to_payer: 'Yao',
      currency: 'USD',
      amount: 0.14,
      clearMonth: true,
    })
  );
  assert.equal(response.status, 409);
  assert.equal(month().remaining, 1);
  const valid = await settlements.POST(
    req('/api/settlements', {
      month: '2026-11',
      from_payer: 'Yiqing',
      to_payer: 'Yao',
      currency: 'CNY',
      amount: 1,
      clearMonth: true,
    })
  );
  assert.equal(valid.status, 201);
  assert.equal(month().remaining, 0);
});

test('undo preserves later import associations even if linking did not modify the expense row', async () => {
  const a = account();
  const imported = await (
    await importRows(a, [fixture({ import_hash: 'first', note: ' | 银行原文: 买菜' })])
  ).json();
  const row = db.prepare('SELECT id FROM expenses').get() as { id: number };
  // A later link comes from a *different* account (e.g. WeChat row, then the bank card behind it).
  // Linking a second row from the same account is rejected — see tests/security.test.ts.
  const b = account('Yao', 'CNY', '同一付款人的另一账户');
  const later = await importRows(b, [
    fixture({ import_hash: 'second', resolution: 'link', link_id: row.id }),
  ]);
  assert.equal((await later.json()).linked, 1);
  // Either guard may fire first (the link also moves the row to account b); what matters is that
  // undo refuses and the later claim survives.
  assert.throws(() => operations.undoOperation(db, imported.operationId), /后续关联|后续操作/);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM import_claims').get() as { n: number }).n, 2);
});
