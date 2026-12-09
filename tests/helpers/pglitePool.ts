import { PGlite } from '@electric-sql/pglite';
import type { DbPoolLike, SqlQueryResult, TransactionalDbClient } from '@7star/db';

/**
 * Wraps an embedded PostgreSQL 16 engine (PGlite) in a `DbPoolLike` adapter
 * with a connection checkout mutex so multi-step `BEGIN ... COMMIT/ROLLBACK`
 * transactions execute atomically without interleaving across concurrent calls.
 */
export async function createEmbeddedPostgresPool(): Promise<{
  readonly pool: DbPoolLike;
  readonly pglite: PGlite;
  close(): Promise<void>;
}> {
  const pg = await PGlite.create();
  let lockChain: Promise<void> = Promise.resolve();

  const pool: DbPoolLike = {
    async connect(): Promise<TransactionalDbClient> {
      let releaseMutex!: () => void;
      const prev = lockChain;
      lockChain = new Promise<void>((resolve) => {
        releaseMutex = resolve;
      });
      await prev;

      let released = false;

      return {
        async query<TRow = Record<string, unknown>>(
          sql: string,
          params?: readonly unknown[]
        ): Promise<SqlQueryResult<TRow>> {
          const trimmed = sql.trim();
          // Multi-statement DDL migration scripts have no bound parameters
          if ((!params || params.length === 0) && trimmed.includes(';') && !/^SELECT\s+/i.test(trimmed)) {
            await pg.exec(trimmed);
            return { rows: [] as TRow[], rowCount: null };
          }
          const res = await pg.query<TRow>(trimmed, params ? [...params] : []);
          return {
            rows: res.rows,
            rowCount: res.affectedRows ?? res.rows.length,
          };
        },
        release() {
          if (!released) {
            released = true;
            releaseMutex();
          }
        },
      };
    },
  };

  return {
    pool,
    pglite: pg,
    async close() {
      await pg.close();
    },
  };
}
