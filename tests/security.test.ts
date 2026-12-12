import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { NextRequest } from 'next/server';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-security-'));
process.env.EXPENSE_DB_PATH = path.join(directory, 'test.db');

let db: Database.Database;
let importing: typeof import('../src/app/api/expenses/import/route');
let check: typeof import('../src/app/api/expenses/import/check/route');
let proxyMod: typeof import('../src/proxy');
let backup: typeof import('../src/lib/backup');
let ledger: typeof import('../src/lib/ledger');
let migrate: typeof import('../src/lib/db').migrate;

before(async () => {
  const database = await import('../src/lib/db');
  db = database.getDb();
  migrate = database.migrate;
  importing = await import('../src/app/api/expenses/import/route');
  check = await import('../src/app/api/expenses/import/check/route');
  proxyMod = await import('../src/proxy');
  backup = await import('../src/lib/backup');
  ledger = await import('../src/lib/ledger');
});
beforeEach(() => {
  db.prepare('DELETE FROM month_closes').run();
  for (const t of ['expenses', 'settlements', 'fx_rates', 'operations', 'import_claims', 'accounts'])
    db.prepare(`DELETE FROM ${t}`).run();
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'retention_months'").run();
  delete process.env.LAN_PIN;
  delete process.env.ALLOWED_HOSTS;
});
after(() => {
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

function json(url: string, body: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
}
function account() {
  return Number(
    db
      .prepare("INSERT INTO accounts (name,payer,currency,channel) VALUES ('卡','Yao','USD','bank')")
      .run().lastInsertRowid
  );
}
const row = (patch: Record<string, unknown>) => ({
  payer: 'Yao',
  amount: 12,
  currency: 'USD',
  description: 'STARBUCKS',
  coefficient: 0.5,
  kind: 'expense',
  expense_month: '2026-11',
  ...patch,
});

test('a bank row already imported for this account is never offered or accepted as a link target', async () => {
  const a = account();
  // Statement 1: $12 Starbucks on 11/10.
  const first = await importing.POST(
    json('/api/expenses/import', {
      account_id: a,
      rows: [row({ expense_date: '2026-11-10', import_hash: 'row:2026-11-10|12.00|USD|starbucks' })],
    })
  );
  assert.equal(first.status, 201);
  const imported = db.prepare('SELECT id FROM expenses').get() as { id: number };

  // Statement 2: a different $12 Starbucks on 11/12 — within the ±3 day window.
  const r = await check.POST(
    json('/api/expenses/import/check', {
      account_id: a,
      rows: [{ key: 'row:2026-11-12|12.00|USD|starbucks', date: '2026-11-12', month: '2026-11', amount: 12, currency: 'USD' }],
    })
  );
  const [result] = await r.json();
  assert.equal(result.exact, false);
  assert.equal(result.similar.id, imported.id, 'still flagged so a renamed pending→posted charge can be skipped');
  assert.equal(result.similarImported, true);
  assert.equal(result.candidates.length, 0, 'but it is not a link target');

  // A crafted request trying to link anyway is rejected and nothing changes.
  const linked = await importing.POST(
    json('/api/expenses/import', {
      account_id: a,
      rows: [
        row({
          expense_date: '2026-11-12',
          import_hash: 'row:2026-11-12|12.00|USD|starbucks',
          resolution: 'link',
          link_id: imported.id,
        }),
      ],
    })
  );
  assert.equal(linked.status, 400);
  assert.match((await linked.json()).error, /已对应本账户另一笔流水/);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM import_claims').get() as { n: number }).n, 1);

  // Keeping both is still possible.
  const both = await importing.POST(
    json('/api/expenses/import', {
      account_id: a,
      rows: [row({ expense_date: '2026-11-12', import_hash: 'row:2026-11-12|12.00|USD|starbucks', resolution: 'both' })],
    })
  );
  assert.equal(both.status, 201);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM expenses').get() as { n: number }).n, 2);
});

test('a hand-entered expense can still be linked to a bank row', async () => {
  const a = account();
  const manual = Number(
    db
      .prepare(
        "INSERT INTO expenses (payer,amount,description,coefficient,expense_month,expense_date,currency) VALUES ('Yao',12,'咖啡',0.3,'2026-11','2026-11-11','USD')"
      )
      .run().lastInsertRowid
  );
  const r = await check.POST(
    json('/api/expenses/import/check', {
      account_id: a,
      rows: [{ key: 'k', date: '2026-11-12', month: '2026-11', amount: 12, currency: 'USD' }],
    })
  );
  const [result] = await r.json();
  assert.deepEqual(
    result.candidates.map((c: { id: number }) => c.id),
    [manual]
  );
  assert.equal(result.similarImported, false);
});

function proxyReq(url: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  const u = new URL(url);
  return new NextRequest(url, { method: init.method ?? 'GET', headers: { host: u.host, ...init.headers } });
}

test('proxy blocks cross-site writes even without LAN_PIN, allows same-origin and non-browser clients', async () => {
  const p = proxyMod.proxy;
  const evil = await p(
    proxyReq('http://localhost:3000/api/expenses/batch', { method: 'POST', headers: { origin: 'https://evil.example' } })
  );
  assert.equal(evil.status, 403);
  const nullOrigin = await p(
    proxyReq('http://localhost:3000/api/expenses', { method: 'POST', headers: { origin: 'null' } })
  );
  assert.equal(nullOrigin.status, 403);
  const fetchMeta = await p(
    proxyReq('http://localhost:3000/api/expenses', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } })
  );
  assert.equal(fetchMeta.status, 403);
  const same = await p(
    proxyReq('http://192.168.1.5:3000/api/expenses', { method: 'POST', headers: { origin: 'http://192.168.1.5:3000' } })
  );
  assert.equal(same.headers.get('x-middleware-next'), '1');
  // Behind `tailscale serve`, Host may be rewritten; the configured public name is still same-site.
  process.env.ALLOWED_HOSTS = 'mac.tail1234.ts.net';
  const proxied = await p(
    proxyReq('http://localhost:3000/api/expenses', { method: 'POST', headers: { origin: 'https://mac.tail1234.ts.net' } })
  );
  assert.equal(proxied.headers.get('x-middleware-next'), '1');
  const spoofedForwardedHost = await p(
    proxyReq('http://localhost:3000/api/expenses', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'x-forwarded-host': 'localhost:3000' },
    })
  );
  assert.equal(spoofedForwardedHost.status, 403, 'a forwarded host only helps when it equals the origin');
  const curl = await p(proxyReq('http://localhost:3000/api/expenses', { method: 'POST' }));
  assert.equal(curl.headers.get('x-middleware-next'), '1');
  const read = await p(proxyReq('http://localhost:3000/api/month?month=2026-11', { headers: { origin: 'https://evil.example' } }));
  assert.equal(read.headers.get('x-middleware-next'), '1', 'reads are protected by CORS, not blocked here');
});

test('proxy rejects unknown host names (DNS rebinding) unless listed in ALLOWED_HOSTS', async () => {
  const p = proxyMod.proxy;
  for (const ok of ['http://localhost:3000/', 'http://127.0.0.1:3000/', 'http://192.168.1.5:3000/', 'http://mac.local:3000/', 'http://[::1]:3000/']) {
    assert.equal((await p(proxyReq(`${ok}api/backup`))).headers.get('x-middleware-next'), '1', ok);
  }
  assert.equal((await p(proxyReq('http://rebind.evil.example:3000/api/backup'))).status, 421);
  process.env.ALLOWED_HOSTS = 'mac.tail1234.ts.net';
  assert.equal(
    (await p(proxyReq('https://mac.tail1234.ts.net/api/backup'))).headers.get('x-middleware-next'),
    '1'
  );
});

test('PIN guessing is throttled; during the lock even the right PIN must wait', async () => {
  process.env.LAN_PIN = '482913';
  const auth = await import('../src/app/api/auth/route');
  const attempt = (pin: string) => auth.POST(json('/api/auth', { pin }));
  for (let i = 0; i < 4; i++) assert.equal((await attempt('000000')).status, 401);
  assert.equal((await attempt('000000')).status, 429, '5th failure locks');
  const locked = await attempt('482913');
  assert.equal(locked.status, 429, 'even the right PIN waits during the lock');
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
});

test('stale restore previews are deleted; automatic backups are capped; the pre-upgrade backup is kept', () => {
  const dir = path.join(path.dirname(process.env.EXPENSE_DB_PATH!), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stale = path.join(dir, 'restore-preview-00000000-0000-0000-0000-000000000000.db');
  const fresh = path.join(dir, 'restore-preview-11111111-1111-1111-1111-111111111111.db');
  fs.writeFileSync(stale, 'x');
  fs.writeFileSync(fresh, 'x');
  const old = new Date(Date.now() - 31 * 60 * 1000);
  fs.utimesSync(stale, old, old);
  fs.writeFileSync(path.join(dir, 'before-v3-1.db'), 'x');
  for (let i = 0; i < 25; i++) fs.writeFileSync(path.join(dir, `before-archive-2026-01-${String(i).padStart(2, '0')}.db`), 'x');
  backup.pruneBackups();
  const left = fs.readdirSync(dir);
  assert.ok(!left.includes(path.basename(stale)));
  assert.ok(left.includes(path.basename(fresh)));
  assert.ok(left.includes('before-v3-1.db'));
  assert.equal(left.filter((n) => n.startsWith('before-archive-')).length, 20);
  assert.ok(left.includes('before-archive-2026-01-24.db'), 'newest kept');
  assert.ok(!left.includes('before-archive-2026-01-00.db'), 'oldest removed');
});

test('a v1 ledger keeps its 2-year policy on upgrade; a new ledger keeps forever', () => {
  const v1 = new Database(':memory:');
  v1.exec(
    "CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, payer TEXT NOT NULL, amount REAL NOT NULL, description TEXT NOT NULL, coefficient REAL NOT NULL DEFAULT 1.0, expense_month TEXT NOT NULL, created_at TEXT)"
  );
  migrate(v1);
  assert.equal((v1.prepare("SELECT value FROM settings WHERE key='retention_months'").get() as { value: string }).value, '24');
  const fresh = new Database(':memory:');
  migrate(fresh);
  assert.equal((fresh.prepare("SELECT value FROM settings WHERE key='retention_months'").get() as { value: string }).value, '0');
  v1.close();
  fresh.close();
});

test('archiving names the month that blocks it', () => {
  const a = account();
  db.prepare(
    "INSERT INTO expenses (payer,amount,description,coefficient,expense_month,currency,account_id) VALUES ('Yao',10,'旧账',1,'2020-03','USD',?)"
  ).run(a);
  db.prepare("UPDATE settings SET value = '12' WHERE key = 'retention_months'").run();
  assert.throws(() => ledger.archiveExpired(db), /2020-03 无法归档：.*汇率/);
});
