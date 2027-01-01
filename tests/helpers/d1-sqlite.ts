import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIGRATIONS = [
  'migrations/0001_initial.sql',
  'migrations/0002_store_branding_and_payments.sql',
  'migrations/0003_stripe_platform_integration.sql',
  'migrations/0004_free_play_pulls.sql',
  'migrations/0005_tenant_customer_profiles.sql',
];

type Row = Record<string, unknown>;

function normalizeArg(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  if (ArrayBuffer.isView(value)) return value;
  throw new Error(`Unsupported D1 bind parameter type: ${typeof value} (${String(value)})`);
}

function isReturningSql(sql: string): boolean {
  return /^\s*(SELECT|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
}

class SqlitePreparedStatement {
  constructor(
    private readonly rawDb: DatabaseSync,
    private readonly sql: string,
    private readonly args: unknown[] = []
  ) {}

  bind(...args: unknown[]): SqlitePreparedStatement {
    return new SqlitePreparedStatement(this.rawDb, this.sql, args);
  }

  private runSync(): { results: Row[]; meta: Record<string, unknown> } {
    const stmt = this.rawDb.prepare(this.sql);
    const binds = this.args.map(normalizeArg) as never[];
    if (isReturningSql(this.sql)) {
      const rows = stmt.all(...binds) as Row[];
      const changes = Number(
        (this.rawDb.prepare('SELECT changes() AS c').get() as { c: number } | undefined)?.c ?? 0
      );
      return {
        results: rows.map((r) => ({ ...r })),
        meta: {
          changes,
          last_row_id: 0,
          rows_read: rows.length,
          rows_written: changes,
          duration: 0,
        },
      };
    }
    const info = stmt.run(...binds);
    return {
      results: [],
      meta: {
        changes: Number(info.changes ?? 0),
        last_row_id: Number(info.lastInsertRowid ?? 0),
        rows_read: 0,
        rows_written: Number(info.changes ?? 0),
        duration: 0,
      },
    };
  }

  async first<T = Row>(colName?: string): Promise<T | null> {
    const { results } = this.runSync();
    const row = results[0];
    if (!row) return null;
    if (colName) return (row[colName] as T) ?? null;
    return row as T;
  }

  async all<T = Row>(): Promise<{ results: T[]; success: boolean; meta: Record<string, unknown> }> {
    const { results, meta } = this.runSync();
    return { results: results as T[], success: true, meta };
  }

  async run<T = Row>(): Promise<{ results: T[]; success: boolean; meta: Record<string, unknown> }> {
    const { results, meta } = this.runSync();
    return { results: results as T[], success: true, meta };
  }

  _batchRun(): { results: Row[]; success: boolean; meta: Record<string, unknown> } {
    const { results, meta } = this.runSync();
    return { results, success: true, meta };
  }
}

export interface SqliteD1Handle {
  d1: D1Database;
  raw: DatabaseSync;
  close: () => void;
}

export function wrapSqliteAsD1(raw: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      return new SqlitePreparedStatement(raw, sql);
    },
    async batch(statements: SqlitePreparedStatement[]) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const out = statements.map((s) => s._batchRun());
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        try {
          raw.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure and surface original error.
        }
        throw err;
      }
    },
    async exec(sql: string) {
      raw.exec(sql);
      return { count: 0, duration: 0 };
    },
  } as unknown as D1Database;
}

export function readMigrationSql(fileIndex: number): string {
  return readFileSync(path.join(ROOT, MIGRATIONS[fileIndex]), 'utf8');
}

export function createSqliteD1(options: { applyMigrations?: boolean } = {}): SqliteD1Handle {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  if (options.applyMigrations !== false) {
    for (const file of MIGRATIONS) {
      raw.exec(readFileSync(path.join(ROOT, file), 'utf8'));
    }
  }

  return { d1: wrapSqliteAsD1(raw), raw, close: () => raw.close() };
}
