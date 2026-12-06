import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createLogger,
  OUTBOX_TABLE_DDL,
  INBOX_TABLE_DDL,
  IDEMPOTENCY_TABLE_DDL,
} from '@parikshahub/shared';
import { pool } from './db.js';

const logger = createLogger('allocation-migrate');

async function main(): Promise<void> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sqlPath = path.join(dir, 'migrations', '0001_init.sql');
  const migrationSql = await fs.readFile(sqlPath, 'utf8');

  logger.info('Running allocation-service migrations');
  await pool.query(OUTBOX_TABLE_DDL);
  await pool.query(INBOX_TABLE_DDL);
  await pool.query(IDEMPOTENCY_TABLE_DDL);
  await pool.query(migrationSql);

  logger.info('allocation-service migration complete');
  await pool.end();
}

main().catch((err) => {
  logger.error({ err }, 'allocation-service migration failed');
  process.exit(1);
});
