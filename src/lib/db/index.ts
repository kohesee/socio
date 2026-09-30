/**
 * PostgreSQL access.
 *
 * One pool per process, shared by everything in it. The pipeline worker uses
 * `db()` directly and, as the owner, is not subject to row-level security. The
 * web application uses `asAccount()`, which runs each query as the
 * `authenticated` role on behalf of the signed-in account, so the RLS policies
 * decide what a researcher can read exactly as they did on Supabase.
 *
 * Row shapes are kept the same as the Supabase client returned them, because
 * the code that reads them was written against those shapes:
 *
 *   · numeric and bigint → number. node-postgres returns both as strings by
 *     default, to avoid losing precision beyond 2^53. Every value this schema
 *     stores is a score, a count or a weight far inside that range, and a
 *     string `"0.4521"` compared with `>=` against a number is a silent bug.
 *   · date → "YYYY-MM-DD" string, not a Date at local midnight, which would
 *     shift by the machine's timezone.
 *   · timestamptz → ISO-8601 string.
 */

import pg from "pg";

const { Pool, types } = pg;

types.setTypeParser(types.builtins.NUMERIC, (value) => Number.parseFloat(value));
types.setTypeParser(types.builtins.INT8, (value) => Number.parseInt(value, 10));
types.setTypeParser(types.builtins.FLOAT8, (value) => Number.parseFloat(value));
types.setTypeParser(types.builtins.DATE, (value) => value);
types.setTypeParser(types.builtins.TIMESTAMPTZ, (value) => new Date(value).toISOString());
types.setTypeParser(types.builtins.TIMESTAMP, (value) => new Date(`${value}Z`).toISOString());

export type Row = Record<string, unknown>;

export interface Db {
  /** Run a statement and return its rows. */
  query<T = Row>(text: string, params?: unknown[]): Promise<T[]>;
  /** The first row, or null. */
  one<T = Row>(text: string, params?: unknown[]): Promise<T | null>;
  /** Run `fn` inside a transaction on one connection. */
  transaction<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

// On globalThis so Next's dev-server module reloading does not open a new pool
// on every edit and exhaust the server's connection limit.
const holder = globalThis as unknown as { __ldePool?: pg.Pool };

export function pool(): pg.Pool {
  if (!holder.__ldePool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        "DATABASE_URL is not set. Point it at the local PostgreSQL, e.g. " +
          "postgres://postgres:postgres@localhost:54332/postgres (docker compose up db).",
      );
    }
    holder.__ldePool = new Pool({
      connectionString,
      max: Number(process.env.DATABASE_POOL_SIZE ?? 10),
      // The pipeline's window reads are large but bounded; a statement running
      // longer than this is a bug (see the centrality rewrite), not a workload.
      statement_timeout: Number(process.env.DATABASE_STATEMENT_TIMEOUT_MS ?? 120_000),
    });
  }
  return holder.__ldePool;
}

function wrap(client: pg.Pool | pg.PoolClient): Db {
  const self: Db = {
    async query<T>(text: string, params: unknown[] = []) {
      const result = await client.query(text, params);
      return result.rows as T[];
    },
    async one<T>(text: string, params: unknown[] = []) {
      const result = await client.query(text, params);
      return (result.rows[0] as T | undefined) ?? null;
    },
    async transaction<T>(fn: (db: Db) => Promise<T>) {
      // Already on a dedicated connection: nest as a savepoint-free block.
      if (!(client instanceof Pool)) return fn(self);
      const connection = await client.connect();
      try {
        await connection.query("begin");
        const value = await fn(wrap(connection));
        await connection.query("commit");
        return value;
      } catch (error) {
        await connection.query("rollback").catch(() => {});
        throw error;
      } finally {
        connection.release();
      }
    },
  };
  return self;
}

/** The owner connection. Pipeline and maintenance code only. */
export function db(): Db {
  return wrap(pool());
}

/**
 * Queries made on behalf of a signed-in account, under row-level security.
 *
 * Each call runs in its own short transaction that assumes the
 * `authenticated` role and names the account in `app.user_id`, which is what
 * auth.uid() reads. Both settings are `local`, so they end with the
 * transaction and a pooled connection never carries one researcher's identity
 * into another's request.
 */
export function asAccount(userId: string): Db {
  const run = async <T>(fn: (connection: pg.PoolClient) => Promise<T>): Promise<T> => {
    const connection = await pool().connect();
    try {
      await connection.query("begin");
      await connection.query("set local role authenticated");
      await connection.query("select set_config('app.user_id', $1, true)", [userId]);
      const value = await fn(connection);
      await connection.query("commit");
      return value;
    } catch (error) {
      await connection.query("rollback").catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
  };

  const self: Db = {
    query: <T>(text: string, params: unknown[] = []) =>
      run(async (c) => (await c.query(text, params)).rows as T[]),
    one: <T>(text: string, params: unknown[] = []) =>
      run(async (c) => ((await c.query(text, params)).rows[0] as T | undefined) ?? null),
    transaction: <T>(fn: (inner: Db) => Promise<T>) => run((c) => fn(wrap(c))),
  };
  return self;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/**
 * Insert rows whose keys are the table's column names, in one statement.
 *
 * The rows travel as a single JSON parameter and are typed by the table's own
 * row type (`jsonb_populate_recordset(null::table, …)`), so enums, arrays, jsonb
 * and dates convert exactly as the schema declares without a column type list
 * repeated at every call site.
 *
 * `conflict` names the unique columns; the other columns are then updated from
 * the new row. Omitted, a conflict is an error.
 */
export async function insertRows(
  database: Db,
  table: string,
  rows: Row[],
  options: { conflict?: string[]; ignoreDuplicates?: boolean } = {},
): Promise<void> {
  if (rows.length === 0) return;
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  for (const name of [table, ...columns, ...(options.conflict ?? [])]) {
    if (!IDENTIFIER.test(name)) throw new Error(`not a plain identifier: ${name}`);
  }

  const list = columns.join(", ");
  let conflict = "";
  if (options.conflict) {
    const updatable = columns.filter((c) => !options.conflict!.includes(c));
    conflict =
      options.ignoreDuplicates || updatable.length === 0
        ? ` on conflict (${options.conflict.join(", ")}) do nothing`
        : ` on conflict (${options.conflict.join(", ")}) do update set ` +
          updatable.map((c) => `${c} = excluded.${c}`).join(", ");
  }

  await database.query(
    `insert into public.${table} (${list})
     select ${list} from jsonb_populate_recordset(null::public.${table}, $1::jsonb)${conflict}`,
    [JSON.stringify(rows)],
  );
}

/** `$1, $2, …` for a list, starting at `offset + 1`. */
export function placeholders(count: number, offset = 0): string {
  return Array.from({ length: count }, (_, i) => `$${offset + i + 1}`).join(", ");
}
