import pg from 'pg';

const connectionString =
  process.env['SCORING_DATABASE_URL'] ??
  'postgresql://pariksha:pariksha_dev_only@localhost:5432/scoring_db';

export const pool = new pg.Pool({ connectionString });

export async function checkDbReady(): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
