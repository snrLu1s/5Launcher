import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

type Value = string | number | null;

class Statement {
  constructor(
    private db: DatabaseSync,
    private sql: string,
    private params: Value[] = [],
  ) {}

  bind(...params: Value[]) {
    return new Statement(this.db, this.sql, params);
  }

  private prepared(): StatementSync {
    return this.db.prepare(this.sql);
  }

  async first<T>() {
    return (this.prepared().get(...this.params) as T | undefined) ?? null;
  }

  async all<T>() {
    return { results: this.prepared().all(...this.params) as T[], success: true };
  }

  async run() {
    const result = this.prepared().run(...this.params);
    return { success: true, meta: { changes: Number(result.changes) } };
  }

  execute() {
    this.prepared().run(...this.params);
  }
}

/** Just enough of D1 for the worker, backed by the same SQL migrations that production runs. */
export function createD1() {
  const db = new DatabaseSync(":memory:");
  const dir = join(import.meta.dirname, "..", "migrations");
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, file), "utf8"));
  return {
    prepare: (sql: string) => new Statement(db, sql),
    batch: async (statements: Statement[]) => {
      db.exec("BEGIN");
      try {
        statements.forEach((statement) => statement.execute());
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return statements.map(() => ({ success: true }));
    },
  } as unknown as D1Database;
}
