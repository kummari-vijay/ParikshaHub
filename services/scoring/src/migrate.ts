import { createLogger } from '@parikshahub/shared';
import { pool } from './db.js';

const logger = createLogger('scoring-migrate');

async function main(): Promise<void> {
  logger.info('Running scoring-service migrations and demo seed');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS _stage1_boot (
      id SERIAL PRIMARY KEY,
      service TEXT NOT NULL UNIQUE,
      booted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(
    `INSERT INTO _stage1_boot (service) VALUES ('scoring-service')
     ON CONFLICT (service) DO UPDATE SET booted_at = NOW();`,
  );
  logger.info('scoring-service migration and seed complete');
  await pool.end();
}

main().catch((err) => {
  logger.error({ err }, 'scoring-service migration failed');
  process.exit(1);
});
