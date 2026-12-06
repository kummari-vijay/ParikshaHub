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

  // Demo centres, shifts, and candidates for end-to-end UI flow
  await pool.query(
    `INSERT INTO centres (id, code, name, district, active)
     VALUES
       ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'C0001', 'Saptagiri Govt College', 'DIST-01', TRUE),
       ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'C0002', 'Saptagiri Polytechnic', 'DIST-02', TRUE)
     ON CONFLICT (id) DO NOTHING;`,
  );
  await pool.query(
    `INSERT INTO centre_shifts (id, centre_id, shift_number, capacity, ground_floor_capacity, scribe_capacity)
     VALUES
       ('11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 1, 200, 30, 10),
       ('22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 1, 200, 30, 10)
     ON CONFLICT (centre_id, shift_number) DO NOTHING;`,
  );
  await pool.query(
    `INSERT INTO candidates (id, applied_at, pref_district_1, pref_district_2, pref_district_3, needs_ground_floor, needs_scribe, fee_confirmed)
     VALUES
       ('11111111-1111-4111-8111-111111111111', '2026-12-01T10:00:00Z', 'DIST-01', 'DIST-02', 'DIST-03', FALSE, FALSE, TRUE),
       ('22222222-2222-4222-8222-222222222222', '2026-12-01T10:01:00Z', 'DIST-01', 'DIST-02', 'DIST-03', TRUE, FALSE, TRUE)
     ON CONFLICT (id) DO NOTHING;`,
  );

  logger.info('allocation-service migration complete');
  await pool.end();
}

main().catch((err) => {
  logger.error({ err }, 'allocation-service migration failed');
  process.exit(1);
});
