import { createLogger } from '@parikshahub/shared';
import { pool } from './db.js';

const logger = createLogger('allocation-migrate');

async function main(): Promise<void> {
  logger.info('Running allocation-service migrations and demo seed');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS _stage1_boot (
      id SERIAL PRIMARY KEY,
      service TEXT NOT NULL UNIQUE,
      booted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(
    `INSERT INTO _stage1_boot (service) VALUES ('allocation-service')
     ON CONFLICT (service) DO UPDATE SET booted_at = NOW();`,
  );
  logger.info('allocation-service migration and seed complete');
  await pool.end();
}

main().catch((err) => {
  logger.error({ err }, 'allocation-service migration failed');
  process.exit(1);
});
