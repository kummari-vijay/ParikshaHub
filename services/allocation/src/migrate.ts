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

  // Demo centres, shifts, and candidates across multiple districts for end-to-end UI flow
  await pool.query(
    `INSERT INTO centres (id, code, name, district, active)
     VALUES
       ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'C0001', 'Saptagiri Govt College', 'DIST-01', TRUE),
       ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'C0002', 'Saptagiri Polytechnic', 'DIST-02', TRUE),
       ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'C0003', 'Saptagiri Science Institute', 'DIST-03', TRUE),
       ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'C0004', 'Saptagiri Engineering College', 'DIST-04', TRUE),
       ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'C0005', 'Saptagiri Arts College', 'DIST-05', TRUE)
     ON CONFLICT (id) DO NOTHING;`,
  );
  await pool.query(
    `INSERT INTO centre_shifts (id, centre_id, shift_number, capacity, ground_floor_capacity, scribe_capacity)
     VALUES
       ('11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 1, 200, 30, 10),
       ('22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 1, 200, 30, 10),
       ('33333333-cccc-4ccc-8ccc-cccccccccccc', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 1, 200, 30, 10),
       ('44444444-dddd-4ddd-8ddd-dddddddddddd', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 1, 200, 30, 10),
       ('55555555-eeee-4eee-8eee-eeeeeeeeeeee', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 1, 200, 30, 10)
     ON CONFLICT (centre_id, shift_number) DO NOTHING;`,
  );
  await pool.query(
    `INSERT INTO candidates (id, applied_at, pref_district_1, pref_district_2, pref_district_3, needs_ground_floor, needs_scribe, fee_confirmed)
     VALUES
       ('11111111-1111-4111-8111-111111111111', '2026-12-01T10:00:00Z', 'DIST-01', 'DIST-02', 'DIST-03', FALSE, FALSE, TRUE),
       ('22222222-2222-4222-8222-222222222222', '2026-12-01T10:01:00Z', 'DIST-01', 'DIST-02', 'DIST-03', TRUE, FALSE, TRUE),
       ('33333333-3333-4333-8333-333333333333', '2026-12-01T10:02:00Z', 'DIST-01', 'DIST-02', 'DIST-03', FALSE, FALSE, TRUE),
       ('44444444-4444-4444-8444-444444444444', '2026-12-01T10:03:00Z', 'DIST-02', 'DIST-01', 'DIST-03', TRUE, TRUE, TRUE),
       ('55555555-5555-4555-8555-555555555555', '2026-12-01T10:04:00Z', 'DIST-02', 'DIST-01', 'DIST-03', FALSE, FALSE, TRUE)
     ON CONFLICT (id) DO NOTHING;`,
  );

  logger.info('allocation-service migration complete');
  await pool.end();
}

main().catch((err) => {
  logger.error({ err }, 'allocation-service migration failed');
  process.exit(1);
});
