import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url).href);

function toSqlInputValue(value: unknown, index: number): SQLInputValue {
  if (value === undefined) {
    throw new TypeError(
      `D1_TYPE_ERROR: Parameter at index ${index} is undefined. Pass null explicitly for SQL NULL.`,
    );
  }
  if (value === null) {
    return null;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (
    typeof value === 'number' ||
    typeof value === 'string' ||
    typeof value === 'bigint' ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  throw new TypeError(
    `D1_TYPE_ERROR: Unsupported SQL parameter type "${typeof value}" at index ${index}`,
  );
}

function toPlainRow<T>(row: Record<string, unknown>): T {
  return Object.assign({}, row) as T;
}

function makeMeta(
  changes: number,
  lastRowId: number,
  rowsRead: number,
): D1Meta & Record<string, unknown> {
  return {
    duration: 0,
    size_after: 0,
    rows_read: rowsRead,
    rows_written: changes,
    last_row_id: lastRowId,
    changed_db: changes > 0,
    changes,
  };
}

class MockD1PreparedStatement implements D1PreparedStatement {
  readonly #sqlite: DatabaseSync;
  readonly #query: string;
  readonly #params: readonly SQLInputValue[];

  constructor(sqlite: DatabaseSync, query: string, params: readonly SQLInputValue[] = []) {
    this.#sqlite = sqlite;
    this.#query = query;
    this.#params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    const converted = values.map((value, idx) => toSqlInputValue(value, idx));
    return new MockD1PreparedStatement(this.#sqlite, this.#query, converted);
  }

  async first<T = unknown>(colName: string): Promise<T | null>;
  async first<T = Record<string, unknown>>(): Promise<T | null>;
  async first<T = unknown>(colName?: string): Promise<T | null> {
    const stmt = this.#sqlite.prepare(this.#query);
    const row = stmt.get(...this.#params) as Record<string, unknown> | undefined;
    if (row === undefined) {
      return null;
    }
    if (colName !== undefined) {
      if (!(colName in row)) {
        throw new Error(`D1_COLUMN_NOTFOUND: Column "${colName}" not found in query result`);
      }
      return row[colName] as T;
    }
    return toPlainRow<T>(row);
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.#sqlite.prepare(this.#query);
    const rawRows = stmt.all(...this.#params) as Record<string, unknown>[];
    const results = rawRows.map((row) => toPlainRow<T>(row));
    return {
      results,
      success: true,
      meta: makeMeta(0, 0, results.length),
    };
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.#sqlite.prepare(this.#query);
    const outcome = stmt.run(...this.#params);
    const changes = Number(outcome.changes);
    const lastRowId = Number(outcome.lastInsertRowid);
    return {
      results: [],
      success: true,
      meta: makeMeta(changes, lastRowId, 0),
    };
  }

  async raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>;
  async raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<unknown[]> {
    const stmt = this.#sqlite.prepare(this.#query);
    const rows = stmt.all(...this.#params) as Record<string, unknown>[];
    const columns = stmt.columns().map((col) => col.name);
    const values = rows.map((row) => columns.map((col) => row[col]) as T);
    if (options?.columnNames === true) {
      return [columns, ...values];
    }
    return values;
  }

  executeInBatch<T = unknown>(): D1Result<T> {
    const stmt = this.#sqlite.prepare(this.#query);
    const hasResultColumns = stmt.columns().length > 0;
    if (hasResultColumns) {
      const rawRows = stmt.all(...this.#params) as Record<string, unknown>[];
      const results = rawRows.map((row) => toPlainRow<T>(row));
      return {
        results,
        success: true,
        meta: makeMeta(0, 0, results.length),
      };
    }
    const outcome = stmt.run(...this.#params);
    const changes = Number(outcome.changes);
    const lastRowId = Number(outcome.lastInsertRowid);
    return {
      results: [],
      success: true,
      meta: makeMeta(changes, lastRowId, 0),
    };
  }
}

export class MockD1Database {
  readonly #sqlite: DatabaseSync;

  constructor(sqlite: DatabaseSync) {
    this.#sqlite = sqlite;
  }

  prepare(query: string): D1PreparedStatement {
    return new MockD1PreparedStatement(this.#sqlite, query);
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    this.#sqlite.exec('BEGIN');
    try {
      for (const statement of statements) {
        if (!(statement instanceof MockD1PreparedStatement)) {
          throw new TypeError('D1_ERROR: batch() only accepts statements created by this database');
        }
        results.push(statement.executeInBatch<T>());
      }
      this.#sqlite.exec('COMMIT');
      return results;
    } catch (err) {
      this.#sqlite.exec('ROLLBACK');
      throw err;
    }
  }

  async exec(query: string): Promise<D1ExecResult> {
    this.#sqlite.exec(query);
    return { count: 1, duration: 0 };
  }

  async dump(): Promise<ArrayBuffer> {
    throw new Error('MockD1Database.dump() is not implemented');
  }

  withSession(): D1DatabaseSession {
    throw new Error('MockD1Database.withSession() is not implemented');
  }
}

export interface TestDbHandle {
  db: D1Database;
  sqlite: DatabaseSync;
  close: () => void;
}

/**
 * Creates an in-memory Node 24 `node:sqlite` database wrapped in a Cloudflare
 * D1-compatible adapter with `PRAGMA foreign_keys = ON` and all
 * `migrations/*.sql` files applied in sorted filename order.
 */
export function createTestDb(): TestDbHandle {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  const migrationFiles = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  if (migrationFiles.length === 0) {
    throw new Error(`No .sql migration files found in ${MIGRATIONS_DIR}`);
  }
  for (const filename of migrationFiles) {
    const migrationSql = readFileSync(
      fileURLToPath(new URL(`../../migrations/${filename}`, import.meta.url).href),
      'utf8',
    );
    sqlite.exec(migrationSql);
  }

  const db = new MockD1Database(sqlite) as unknown as D1Database;
  return {
    db,
    sqlite,
    close: () => {
      sqlite.close();
    },
  };
}
