import type Database from 'better-sqlite3';
import { NextResponse } from 'next/server';

export class LedgerError extends Error {
  constructor(
    message: string,
    public status = 409
  ) {
    super(message);
  }
}

export function apiError(error: unknown) {
  if (error instanceof LedgerError)
    return NextResponse.json({ error: error.message }, { status: error.status });
  const message = error instanceof Error ? error.message : '操作失败';
  if (/MONTH_CLOSED/.test(message))
    return NextResponse.json({ error: '这个月份已关账，请先重新打开账单' }, { status: 409 });
  if (/FOREIGN KEY|UNIQUE constraint|CHECK constraint/.test(message))
    return NextResponse.json({ error: '记录已变化或数据有误，请刷新后重试' }, { status: 409 });
  console.error(error);
  return NextResponse.json({ error: '操作失败，请检查输入后重试' }, { status: 400 });
}

export function assertOpen(db: Database.Database, month: string) {
  if (db.prepare('SELECT 1 FROM month_closes WHERE month = ?').get(month))
    throw new LedgerError(`${month} 已关账，请先重新打开账单`);
}

const TABLES = ['expenses', 'settlements', 'import_claims', 'pending_orders'] as const;
type Table = (typeof TABLES)[number];
type Row = Record<string, unknown> & { id: number };
interface Change {
  table: Table;
  id: number;
  before: Row | null;
  after: Row | null;
}

const hookedDbs = new WeakSet<Database.Database>();

function ensureOpHooks(db: Database.Database) {
  if (hookedDbs.has(db)) return;
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS _op_state (id INTEGER PRIMARY KEY CHECK(id = 1), active INTEGER NOT NULL);
    INSERT OR IGNORE INTO _op_state (id, active) VALUES (1, 0);
    CREATE TEMP TABLE IF NOT EXISTS _op_touched (
      tbl TEXT NOT NULL,
      row_id INTEGER NOT NULL,
      had_before INTEGER NOT NULL,
      before_json TEXT,
      PRIMARY KEY (tbl, row_id)
    );
  `);
  for (const t of TABLES) {
    const cols = (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((r) => r.name);
    const oldObj = `json_object(${cols.map((c) => `'${c}', OLD.${c}`).join(', ')})`;
    db.exec(`
      CREATE TEMP TRIGGER IF NOT EXISTS _op_ai_${t} AFTER INSERT ON main.${t}
      WHEN (SELECT active FROM _op_state WHERE id = 1) = 1
      BEGIN
        INSERT OR IGNORE INTO _op_touched (tbl, row_id, had_before, before_json)
        VALUES ('${t}', NEW.id, 0, NULL);
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS _op_bu_${t} BEFORE UPDATE ON main.${t}
      WHEN (SELECT active FROM _op_state WHERE id = 1) = 1
      BEGIN
        INSERT OR IGNORE INTO _op_touched (tbl, row_id, had_before, before_json)
        VALUES ('${t}', OLD.id, 1, ${oldObj});
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS _op_bd_${t} BEFORE DELETE ON main.${t}
      WHEN (SELECT active FROM _op_state WHERE id = 1) = 1
      BEGIN
        INSERT OR IGNORE INTO _op_touched (tbl, row_id, had_before, before_json)
        VALUES ('${t}', OLD.id, 1, ${oldObj});
      END;
    `);
  }
  hookedDbs.add(db);
}

/** Financial mutations and their undo data commit together. Captures only touched rows via temp triggers (O(k)). */
export function recordOperation<T>(
  db: Database.Database,
  kind: string,
  label: string,
  summary: unknown,
  mutate: () => T
): { value: T; operationId: number } {
  ensureOpHooks(db);
  return db.transaction(() => {
    db.prepare('DELETE FROM temp._op_touched').run();
    db.prepare('UPDATE temp._op_state SET active = 1 WHERE id = 1').run();
    let value: T;
    try {
      value = mutate();
    } finally {
      db.prepare('UPDATE temp._op_state SET active = 0 WHERE id = 1').run();
    }
    const touched = db
      .prepare('SELECT tbl, row_id, had_before, before_json FROM temp._op_touched')
      .all() as { tbl: Table; row_id: number; had_before: number; before_json: string | null }[];
    db.prepare('DELETE FROM temp._op_touched').run();

    touched.sort((a, b) => TABLES.indexOf(a.tbl) - TABLES.indexOf(b.tbl) || a.row_id - b.row_id);
    const changes: Change[] = [];
    for (const item of touched) {
      const before = item.had_before && item.before_json ? (JSON.parse(item.before_json) as Row) : null;
      const after = (db.prepare(`SELECT * FROM ${item.tbl} WHERE id = ?`).get(item.row_id) as Row) ?? null;
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        changes.push({ table: item.tbl, id: item.row_id, before, after });
      }
    }
    const op = db
      .prepare('INSERT INTO operations (kind,label,changes,summary) VALUES (?,?,?,?)')
      .run(kind, label, JSON.stringify(changes), JSON.stringify(summary));
    return { value, operationId: Number(op.lastInsertRowid) };
  })();
}

export function undoOperation(db: Database.Database, id: number) {
  return db.transaction(() => {
    const op = db.prepare('SELECT * FROM operations WHERE id = ?').get(id) as
      { changes: string; undone_at: string | null } | undefined;
    if (!op || op.undone_at) throw new LedgerError('记录不存在或已经撤销');
    const changes = JSON.parse(op.changes) as Change[];
    for (const c of changes) {
      if (!TABLES.includes(c.table)) throw new LedgerError('无法撤销这个操作');
      const now = db.prepare(`SELECT * FROM ${c.table} WHERE id = ?`).get(c.id) ?? null;
      if (JSON.stringify(now) !== JSON.stringify(c.after))
        throw new LedgerError('这些记录之后有其他修改，请先撤销后续操作');
      for (const row of [c.before, c.after]) {
        const month = row?.expense_month ?? (c.table === 'settlements' ? row?.month : null);
        if (typeof month === 'string') assertOpen(db, month);
      }
      // An added expense may now be referenced by a later refund/split/claim.
      if (c.table === 'expenses' && !c.before) {
        const refs = db
          .prepare('SELECT id FROM expenses WHERE refund_of = ? OR split_parent_id = ?')
          .all(c.id, c.id) as { id: number }[];
        if (refs.some((r) => !changes.some((x) => x.table === 'expenses' && x.id === r.id)))
          throw new LedgerError('这笔消费已有退款或拆分，请先撤销相关操作');
      }
      if (
        c.table === 'expenses' &&
        (!c.before ||
          c.before.account_id !== c.after?.account_id ||
          c.before.import_hash !== c.after?.import_hash)
      ) {
        const claims = db.prepare('SELECT id FROM import_claims WHERE expense_id = ?').all(c.id) as {
          id: number;
        }[];
        if (claims.some((r) => !changes.some((x) => x.table === 'import_claims' && x.id === r.id)))
          throw new LedgerError('这笔消费后来关联了其他银行记录，请先撤销后续关联');
      }
      if (
        c.table === 'expenses' &&
        c.before &&
        c.after &&
        ['payer', 'amount', 'currency', 'coefficient', 'kind'].some((k) => c.before![k] !== c.after![k])
      ) {
        const refunds = db.prepare('SELECT id FROM expenses WHERE refund_of = ?').all(c.id) as {
          id: number;
        }[];
        if (refunds.some((r) => !changes.some((x) => x.table === 'expenses' && x.id === r.id)))
          throw new LedgerError('这笔消费后来有关联退款，请先撤销退款后再改回分摊或金额');
      }
    }
    for (const c of [...changes].reverse()) {
      if (!c.before) db.prepare(`DELETE FROM ${c.table} WHERE id = ?`).run(c.id);
      else {
        const cols = Object.keys(c.before);
        // Snapshot columns are verified against the live table, never interpolated from user input.
        const allowed = new Set(
          (db.prepare(`PRAGMA table_info(${c.table})`).all() as { name: string }[]).map((r) => r.name)
        );
        if (cols.some((x) => !allowed.has(x))) throw new LedgerError('备份结构不兼容');
        db.prepare(
          `INSERT INTO ${c.table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${cols
            .filter((x) => x !== 'id')
            .map((x) => `${x}=excluded.${x}`)
            .join(',')}`
        ).run(...cols.map((x) => c.before![x]));
      }
    }
    db.prepare("UPDATE operations SET undone_at = datetime('now') WHERE id = ?").run(id);
    return { success: true };
  })();
}
