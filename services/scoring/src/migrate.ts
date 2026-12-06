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

const logger = createLogger('scoring-migrate');

async function main(): Promise<void> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sqlDir = path.join(dir, 'migrations');
  const files = (await fs.readdir(sqlDir)).filter((f) => f.endsWith('.sql')).sort();

  logger.info({ files }, 'Running scoring-service migrations');
  await pool.query(OUTBOX_TABLE_DDL);
  await pool.query(INBOX_TABLE_DDL);
  await pool.query(IDEMPOTENCY_TABLE_DDL);

  for (const file of files) {
    const sql = await fs.readFile(path.join(sqlDir, file), 'utf8');
    await pool.query(sql);
  }

  logger.info('scoring-service migration complete');
  await pool.end();
}

main().catch((err) => {
  logger.error({ err }, 'scoring-service migration failed');
  process.exit(1);
});
