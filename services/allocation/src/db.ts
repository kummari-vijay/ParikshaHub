import pg from 'pg';
import type { SqlExecutor, SqlQueryResult, TransactionRunner } from '@parikshahub/shared';

const connectionString =
  process.env['ALLOCATION_DATABASE_URL'] ??
  'postgresql://pariksha:pariksha_dev_only@localhost:5432/allocation_db';

export const pool = new pg.Pool({ connectionString });

export class PgDb implements SqlExecutor, TransactionRunner {
  constructor(private readonly pgPool: pg.Pool) {}

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<SqlQueryResult<T>> {
    const res = await this.pgPool.query<T>(text, values);
    return { rows: res.rows, rowCount: res.rowCount };
  }

  async withTransaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const client = await this.pgPool.connect();
    try {
      await client.query('BEGIN');
      const executor: SqlExecutor = {
        async query<R extends Record<string, unknown> = Record<string, unknown>>(
          text: string,
          values?: unknown[],
        ): Promise<SqlQueryResult<R>> {
          const res = await client.query<R>(text, values);
          return { rows: res.rows, rowCount: res.rowCount };
        },
      };
      const result = await fn(executor);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

export const db = new PgDb(pool);

export async function checkDbReady(): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
