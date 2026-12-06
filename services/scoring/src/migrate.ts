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

  // Demo unreadable sheet for Human Review Queue UI
  await pool.query(
    `INSERT INTO sheets (id, batch_id, candidate_id, shift_number, image_key, status, created_at)
     VALUES (
       '00000000-0000-4000-8000-000000000099',
       'DEMO-BATCH-1',
       '11111111-1111-4111-8111-111111111111',
       1,
       'sheets/DEMO-BATCH-1/demo-99.img',
       'UNREADABLE',
       NOW()
     )
     ON CONFLICT (candidate_id, shift_number) DO NOTHING;`,
  );
  await pool.query(
    `INSERT INTO human_review_queue (id, sheet_id, status, created_at)
     VALUES (
       '00000000-0000-4000-8000-000000000199',
       '00000000-0000-4000-8000-000000000099',
       'PENDING',
       NOW()
     )
     ON CONFLICT (sheet_id) DO NOTHING;`,
  );

  logger.info('scoring-service migration complete');
  await pool.end();
}

main().catch((err) => {
  logger.error({ err }, 'scoring-service migration failed');
  process.exit(1);
});
