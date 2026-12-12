import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { DB_PATH, migrate } from './db';
import { LedgerError } from './operations';
import { validateExpense } from './validate';
import { isValidMonth, isValidDate } from './dates';
import type { Expense, Account, MonthClose, LedgerMonth, Settlement } from './types';

const TABLES = [
  'expenses',
  'settlements',
  'accounts',
  'fx_rates',
  'recurring',
  'import_presets',
  'categories',
  'merchant_rules',
  'settings',
  'import_claims',
  'operations',
  'pending_orders',
  'month_closes',
] as const;
function directory() {
  const dir = path.join(path.dirname(DB_PATH), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
export function listBackups() {
  const dir = directory();
  return fs
    .readdirSync(/* turbopackIgnore: true */ dir)
    .filter((name) => /^(before-v3|before-archive|before-restore)-[\w.-]+\.db$/.test(name))
    .sort()
    .reverse()
    .map((name) => ({ name, size: fs.statSync(/* turbopackIgnore: true */ path.join(dir, name)).size }));
}
export function readBackup(name: string) {
  if (!listBackups().some((b) => b.name === name)) throw new LedgerError('备份不存在', 404);
  return fs.readFileSync(/* turbopackIgnore: true */ path.join(directory(), name));
}
const PREVIEW_TTL_MS = 30 * 60 * 1000;
const KEEP_PER_PREFIX = 20;
/**
 * Restore previews are full ledger copies; delete them once they can no longer be applied.
 * Automatic safety backups keep the newest 20 per kind. The one-time pre-upgrade backup
 * (before-v3) and anything the user put in the folder themselves are never touched.
 */
export function pruneBackups() {
  const dir = directory();
  const now = Date.now();
  const files = fs.readdirSync(/* turbopackIgnore: true */ dir);
  for (const name of files) {
    if (!/^restore-preview-[0-9a-f-]{36}\.db$/.test(name)) continue;
    const full = path.join(dir, name);
    try {
      if (now - fs.statSync(/* turbopackIgnore: true */ full).mtimeMs > PREVIEW_TTL_MS) fs.unlinkSync(full);
    } catch {
      /* already gone */
    }
  }
  for (const prefix of ['before-archive', 'before-restore']) {
    const mine = files.filter((n) => n.startsWith(`${prefix}-`) && n.endsWith('.db')).sort().reverse();
    for (const name of mine.slice(KEEP_PER_PREFIX)) {
      try {
        fs.unlinkSync(path.join(dir, name));
      } catch {
        /* already gone */
      }
    }
  }
}
export function saveBackup(db: Database.Database, prefix: string) {
  const name = `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.db`;
  fs.writeFileSync(path.join(directory(), name), db.serialize());
  pruneBackups();
  return name;
}
export function prepareRestore(buffer: Buffer) {
  if (buffer.length > 50 * 1024 * 1024 || buffer.subarray(0, 16).toString() !== 'SQLite format 3\u0000')
    throw new LedgerError('请选择不超过 50 MB 的 SQLite 账本备份', 400);
  // serialize() includes every committed page, but preserves WAL header flags.
  // A deserialized in-memory database cannot open a separate WAL file. Convert
  // only the copied snapshot's read/write format flags to rollback-journal mode.
  const image = Buffer.from(buffer);
  image[18] = 1;
  image[19] = 1;
  const source = new Database(image);
  const clean = new Database(':memory:');
  try {
    if (source.pragma('quick_check', { simple: true }) !== 'ok') throw new LedgerError('备份文件已损坏', 400);
    const schema = source
      .prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
      .all() as { type: string; name: string; sql: string }[];
    if (schema.some((s) => s.type === 'view' || /CREATE\s+VIRTUAL/i.test(s.sql ?? '')))
      throw new LedgerError('备份包含不支持的数据库结构', 400);
    const names = new Set(schema.filter((s) => s.type === 'table').map((s) => s.name));
    if (!names.has('expenses')) throw new LedgerError('这个文件不是 Expense Splitter 账本', 400);
    migrate(clean);
    clean.prepare('DELETE FROM settings').run();
    clean.prepare('DELETE FROM categories').run();
    // Read source data only; never execute uploaded SQL, triggers or migrations.
    for (const table of TABLES) {
      if (!names.has(table)) continue;
      const cols = (clean.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
        (x) => x.name
      );
      const sourceCols = new Set(
        (source.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((x) => x.name)
      );
      const common = cols.filter((c) => sourceCols.has(c));
      if (!common.length) throw new LedgerError('备份结构不兼容', 400);
      const insert = clean.prepare(
        `INSERT INTO ${table} (${common.join(',')}) VALUES (${common.map(() => '?').join(',')})`
      );
      for (const row of source.prepare(`SELECT ${common.join(',')} FROM ${table}`).all() as Record<
        string,
        unknown
      >[])
        insert.run(...common.map((c) => row[c]));
    }
    // v1 backups (no settings table) kept 2 years implicitly — same policy as an in-place upgrade.
    if (!names.has('settings'))
      clean.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('retention_months', '24')").run();
    migrate(clean);
    const config = clean
      .prepare("SELECT value FROM settings WHERE key IN ('accounting_currency','settlement_currency')")
      .all() as { value: string }[];
    if (config.some((r) => !['CNY', 'USD'].includes(r.value))) throw new LedgerError('备份币种设置无效', 400);
    validateRestoredLedger(clean);
    pruneBackups();
    const token = randomUUID();
    fs.writeFileSync(path.join(directory(), `restore-preview-${token}.db`), clean.serialize());
    return {
      token,
      count: (clean.prepare('SELECT COUNT(*) AS n FROM expenses WHERE is_split = 0').get() as { n: number })
        .n,
      months: (
        clean.prepare('SELECT COUNT(DISTINCT expense_month) AS n FROM expenses').get() as { n: number }
      ).n,
      settlements: (clean.prepare('SELECT COUNT(*) AS n FROM settlements').get() as { n: number }).n,
    };
  } finally {
    source.close();
    clean.close();
  }
}

function validateRestoredLedger(db: Database.Database) {
  const rows = db.prepare('SELECT * FROM expenses').all() as Expense[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const accounts = new Map((db.prepare('SELECT * FROM accounts').all() as Account[]).map((a) => [a.id, a]));
  for (const row of rows) {
    const v = validateExpense(row);
    if (!v.ok) throw new LedgerError(`备份账单 #${row.id} 无效：${v.error}`, 400);
    const account = row.account_id ? accounts.get(row.account_id) : null;
    if (row.account_id && (!account || account.payer !== row.payer || account.currency !== row.currency))
      throw new LedgerError('备份中账单与付款账户不一致', 400);
    if (row.refund_of) {
      const original = byId.get(row.refund_of);
      if (
        !original ||
        original.kind !== 'expense' ||
        original.is_split ||
        row.kind !== 'refund' ||
        original.currency !== row.currency ||
        original.payer !== row.payer
      )
        throw new LedgerError('备份中退款关联无效', 400);
    }
    if (row.split_parent_id) {
      const parent = byId.get(row.split_parent_id);
      if (!parent?.is_split || parent.payer !== row.payer || parent.currency !== row.currency)
        throw new LedgerError('备份中拆分原单无效', 400);
    }
  }
  const base = (
    db.prepare("SELECT value FROM settings WHERE key='accounting_currency'").get() as { value: string }
  ).value;
  for (const c of db.prepare('SELECT * FROM month_closes').all() as MonthClose[]) {
    const l = JSON.parse(c.snapshot) as LedgerMonth;
    if (
      !isValidMonth(c.month) ||
      c.currency !== base ||
      (c.rate !== null && (!Number.isFinite(c.rate) || c.rate <= 0)) ||
      l.month !== c.month ||
      l.missingRate ||
      !l.byCategory ||
      typeof l.byCategory !== 'object' ||
      ['yao', 'yiqing', 'net', 'settled', 'remaining', 'count', 'rawYao', 'rawYiqing'].some(
        (k) => !Number.isFinite(l[k as keyof LedgerMonth])
      ) ||
      Object.values(l.byCategory).some((v) => !Number.isFinite(v)) ||
      Math.abs(l.remaining - (l.net - l.settled)) > 0.005
    )
      throw new LedgerError('备份中关账快照不完整或币种不一致', 400);
  }
  for (const s of db.prepare('SELECT * FROM settlements').all() as Settlement[]) {
    if (!isValidMonth(s.month) || !isValidDate(s.settle_date) || s.from_payer === s.to_payer)
      throw new LedgerError('备份中还款记录无效', 400);
  }
  for (const c of db.prepare('SELECT account_id,expense_id FROM import_claims').all() as {
    account_id: number;
    expense_id: number;
  }[]) {
    if (!accounts.has(c.account_id) || !byId.has(c.expense_id))
      throw new LedgerError('备份中去重关联不完整', 400);
  }
}
export function databaseFingerprint(db: Database.Database) {
  return createHash('sha256').update(db.serialize()).digest('hex');
}
export function applyRestore(db: Database.Database, token: string, fingerprint: string) {
  if (!/^[0-9a-f-]{36}$/.test(token)) throw new LedgerError('恢复预览已失效', 400);
  const file = path.join(directory(), `restore-preview-${token}.db`);
  if (!fs.existsSync(file) || Date.now() - fs.statSync(file).mtimeMs > PREVIEW_TTL_MS)
    throw new LedgerError('恢复预览已过期，请重新选择文件');
  if (fingerprint !== databaseFingerprint(db))
    throw new LedgerError('预览后账本有更新，请重新预览，避免覆盖新记录');
  const source = new Database(file, { readonly: true });
  const backup = saveBackup(db, 'before-restore');
  try {
    db.transaction(() => {
      db.prepare('DELETE FROM month_closes').run();
      for (const table of TABLES.filter((t) => t !== 'month_closes'))
        db.prepare(`DELETE FROM ${table}`).run();
      for (const table of TABLES) {
        const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
          (x) => x.name
        );
        const insert = db.prepare(
          `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
        );
        for (const row of source.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[])
          insert.run(...cols.map((c) => row[c]));
      }
    })();
    fs.unlinkSync(file);
    return { success: true, backup };
  } finally {
    source.close();
  }
}
