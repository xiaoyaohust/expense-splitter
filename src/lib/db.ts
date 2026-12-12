import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { DEFAULT_CATEGORIES } from './categorize';

export type { Expense } from './types';

export const DB_PATH = process.env.EXPENSE_DB_PATH || path.join(process.cwd(), 'expenses.db');

let _db: Database.Database | null = null;

export const EXPENSE_SELECT =
  "SELECT *, CASE WHEN kind IN ('income','transfer') THEN 0 ELSE amount * coefficient END AS final_amount, (SELECT COUNT(*) FROM month_closes WHERE month = expenses.expense_month) AS month_closed FROM expenses";

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === column);
}

export function migrate(db: Database.Database) {
  const tableExists = (name: string) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  // A v1 ledger (expenses table, no settings table) silently kept only the last 2 years.
  // Carry that policy over as an explicit 24-month retention instead of switching to "forever".
  const legacyV1 = tableExists('expenses') && !tableExists('settings');

  db.exec(`
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payer TEXT NOT NULL CHECK(payer IN ('Yao', 'Yiqing')),
      amount REAL NOT NULL,
      description TEXT NOT NULL,
      coefficient REAL NOT NULL DEFAULT 1.0,
      expense_month TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_expense_month ON expenses(expense_month);
  `);

  // v2 columns — added in place so existing rows keep working.
  const newColumns: [string, string][] = [
    ['expense_date', 'TEXT'],
    ['currency', "TEXT NOT NULL DEFAULT 'CNY' CHECK(currency IN ('CNY','USD'))"],
    ['source', "TEXT NOT NULL DEFAULT 'manual'"],
    ['category', "TEXT NOT NULL DEFAULT ''"],
    ['note', "TEXT NOT NULL DEFAULT ''"],
    ['import_hash', 'TEXT'],
    ['external_id', 'TEXT'],
    ['recurring_id', 'INTEGER'],
    ['account_id', 'INTEGER'],
    ['platform', "TEXT NOT NULL DEFAULT ''"],
    ['original_description', "TEXT NOT NULL DEFAULT ''"],
    ['kind', "TEXT NOT NULL DEFAULT 'expense'"],
    ['refund_of', 'INTEGER'],
    ['split_parent_id', 'INTEGER'],
    ['is_split', 'INTEGER NOT NULL DEFAULT 0'],
    ['archived', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [name, def] of newColumns) {
    if (!hasColumn(db, 'expenses', name)) {
      db.exec(`ALTER TABLE expenses ADD COLUMN ${name} ${def}`);
    }
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_expense_import_hash ON expenses(import_hash);
    CREATE INDEX IF NOT EXISTS idx_expense_date ON expenses(expense_date);

    CREATE TABLE IF NOT EXISTS fx_rates (
      month TEXT PRIMARY KEY,
      usd_cny REAL NOT NULL CHECK(usd_cny > 0),
      source TEXT NOT NULL DEFAULT 'manual',
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS settlements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month TEXT NOT NULL,
      from_payer TEXT NOT NULL CHECK(from_payer IN ('Yao','Yiqing')),
      to_payer TEXT NOT NULL CHECK(to_payer IN ('Yao','Yiqing')),
      amount REAL NOT NULL CHECK(amount > 0),
      currency TEXT NOT NULL CHECK(currency IN ('CNY','USD')),
      settle_date TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_settlement_month ON settlements(month);

    CREATE TABLE IF NOT EXISTS recurring (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payer TEXT NOT NULL CHECK(payer IN ('Yao','Yiqing')),
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'CNY' CHECK(currency IN ('CNY','USD')),
      description TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '',
      coefficient REAL NOT NULL DEFAULT 1.0,
      source TEXT NOT NULL DEFAULT 'recurring',
      day_of_month INTEGER NOT NULL DEFAULT 1,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS import_presets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      config TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS categories (
      name TEXT PRIMARY KEY,
      default_coefficient REAL,
      sort INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      payer TEXT NOT NULL CHECK(payer IN ('Yao','Yiqing')),
      currency TEXT NOT NULL CHECK(currency IN ('CNY','USD')),
      channel TEXT NOT NULL DEFAULT 'bank',
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS month_closes (
      month TEXT PRIMARY KEY, rate REAL, rate_from_month TEXT,
      currency TEXT NOT NULL, snapshot TEXT NOT NULL,
      closed_at TEXT NOT NULL DEFAULT (datetime('now')), archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS import_claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL, transaction_key TEXT NOT NULL,
      expense_id INTEGER NOT NULL,
      UNIQUE(account_id, transaction_key)
    );
    CREATE TABLE IF NOT EXISTS operations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, label TEXT NOT NULL,
      changes TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')), undone_at TEXT
    );
    CREATE TABLE IF NOT EXISTS pending_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_key TEXT NOT NULL UNIQUE,
      account_id INTEGER NOT NULL, platform TEXT NOT NULL,
      payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS merchant_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      keyword TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL DEFAULT '',
      coefficient REAL,
      rename_to TEXT NOT NULL DEFAULT '',
      auto_skip INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_expense_split ON expenses(split_parent_id);
    CREATE INDEX IF NOT EXISTS idx_expense_refund ON expenses(refund_of);
  `);

  // Seed defaults once.
  const catCount = (db.prepare('SELECT COUNT(*) AS c FROM categories').get() as { c: number }).c;
  if (catCount === 0) {
    const ins = db.prepare('INSERT INTO categories (name, default_coefficient, sort) VALUES (?, NULL, ?)');
    DEFAULT_CATEGORIES.forEach((name, i) => ins.run(name, i));
  }
  const seed = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  seed.run('settlement_currency', 'CNY');
  seed.run('retention_months', legacyV1 ? '24' : '0');
  db.prepare(
    "INSERT OR IGNORE INTO settings (key, value) SELECT 'accounting_currency', value FROM settings WHERE key = 'settlement_currency'"
  ).run();
  // One-time, lossless migration: each legacy source/owner/currency gets its own account.
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'ledger_v3'").get()) {
    db.transaction(() => {
      db.prepare("UPDATE expenses SET kind = 'refund' WHERE amount < 0").run();
      db.prepare(
        "UPDATE expenses SET original_description = description WHERE original_description = ''"
      ).run();
      const groups = db.prepare('SELECT DISTINCT payer, currency, source FROM expenses').all() as {
        payer: string;
        currency: string;
        source: string;
      }[];
      for (const g of groups) {
        const name = `${g.payer} · ${g.source} (${g.currency})`;
        db.prepare('INSERT OR IGNORE INTO accounts (name,payer,currency,channel) VALUES (?,?,?,?)').run(
          name,
          g.payer,
          g.currency,
          g.source
        );
        const a = db.prepare('SELECT id FROM accounts WHERE name = ?').get(name) as { id: number };
        db.prepare(
          'UPDATE expenses SET account_id = ? WHERE payer = ? AND currency = ? AND source = ? AND account_id IS NULL'
        ).run(a.id, g.payer, g.currency, g.source);
      }
      db.prepare(
        'INSERT OR IGNORE INTO import_claims (account_id,transaction_key,expense_id) SELECT account_id,import_hash,id FROM expenses WHERE import_hash IS NOT NULL AND account_id IS NOT NULL'
      ).run();
      seed.run('ledger_v3', '1');
    })();
  }
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS expense_closed_insert BEFORE INSERT ON expenses
    WHEN EXISTS(SELECT 1 FROM month_closes WHERE month = NEW.expense_month)
    BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;
    CREATE TRIGGER IF NOT EXISTS expense_closed_delete BEFORE DELETE ON expenses
    WHEN EXISTS(SELECT 1 FROM month_closes WHERE month = OLD.expense_month)
    BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;
    CREATE TRIGGER IF NOT EXISTS expense_closed_update BEFORE UPDATE OF payer,amount,description,coefficient,expense_month,expense_date,currency,source,category,note,account_id,kind,refund_of,is_split,platform,original_description ON expenses
    WHEN EXISTS(SELECT 1 FROM month_closes WHERE month IN (OLD.expense_month, NEW.expense_month))
    BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;
    CREATE TRIGGER IF NOT EXISTS settlement_closed_insert BEFORE INSERT ON settlements
    WHEN EXISTS(SELECT 1 FROM month_closes WHERE month = NEW.month)
    BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;
    CREATE TRIGGER IF NOT EXISTS settlement_closed_delete BEFORE DELETE ON settlements
    WHEN EXISTS(SELECT 1 FROM month_closes WHERE month = OLD.month)
    BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;
    CREATE TRIGGER IF NOT EXISTS settlement_closed_update BEFORE UPDATE ON settlements
    WHEN EXISTS(SELECT 1 FROM month_closes WHERE month IN (OLD.month,NEW.month))
    BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;
    CREATE TRIGGER IF NOT EXISTS fx_closed_update BEFORE UPDATE ON fx_rates
    WHEN EXISTS(SELECT 1 FROM month_closes WHERE month = OLD.month)
    BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;
    CREATE TRIGGER IF NOT EXISTS fx_closed_delete BEFORE DELETE ON fx_rates
    WHEN EXISTS(SELECT 1 FROM month_closes WHERE month = OLD.month)
    BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;
    CREATE TRIGGER IF NOT EXISTS fx_closed_insert BEFORE INSERT ON fx_rates
    WHEN EXISTS(SELECT 1 FROM month_closes WHERE month = NEW.month)
    BEGIN SELECT RAISE(ABORT, 'MONTH_CLOSED'); END;
  `);
}

export function getDb(): Database.Database {
  if (_db) return _db;
  // Preserve an on-disk snapshot before migrating existing personal data.
  if (!process.env.EXPENSE_DB_PATH && fs.existsSync(/* turbopackIgnore: true */ DB_PATH)) {
    const backupDir = path.join(process.cwd(), 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const read = new Database(DB_PATH, { readonly: true });
    try {
      const cols = read.prepare('PRAGMA table_info(expenses)').all() as { name: string }[];
      if (!cols.some((c) => c.name === 'archived'))
        fs.writeFileSync(path.join(backupDir, `before-v3-${Date.now()}.db`), read.serialize());
    } finally {
      read.close();
    }
  }
  _db = new Database(DB_PATH);
  _db.pragma('journal_mode = WAL');
  _db.pragma('foreign_keys = ON');
  _db.transaction(() => migrate(_db!))();
  return _db;
}
