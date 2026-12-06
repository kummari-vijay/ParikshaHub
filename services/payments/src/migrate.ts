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

const logger = createLogger('payments-migrate');

async function main(): Promise<void> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sqlPath = path.join(dir, 'migrations', '0001_init.sql');
  const migrationSql = await fs.readFile(sqlPath, 'utf8');

  logger.info('Running payments-service migrations and demo seed');
  await pool.query(OUTBOX_TABLE_DDL);
  await pool.query(INBOX_TABLE_DDL);
  await pool.query(IDEMPOTENCY_TABLE_DDL);
  await pool.query(migrationSql);

  // Demo applicants (no real personal data)
  await pool.query(
    `INSERT INTO applicants (id, full_name, email, fee_waiver_eligible)
     VALUES
       ('11111111-1111-4111-8111-111111111111', 'Demo Candidate One', 'candidate1@demo.pariksha.local', FALSE),
       ('22222222-2222-4222-8222-222222222222', 'Demo Waiver Candidate', 'waiver@demo.pariksha.local', TRUE),
       ('33333333-3333-4333-8333-333333333333', 'Demo Candidate Three', 'candidate3@demo.pariksha.local', FALSE),
       ('44444444-4444-4444-8444-444444444444', 'Demo Candidate Four', 'candidate4@demo.pariksha.local', FALSE),
       ('55555555-5555-4555-8555-555555555555', 'Demo Candidate Five', 'candidate5@demo.pariksha.local', TRUE)
     ON CONFLICT (id) DO NOTHING;`,
  );

  logger.info('payments-service migration and seed complete');
  await pool.end();
}

main().catch((err) => {
  logger.error({ err }, 'payments-service migration failed');
  process.exit(1);
});
