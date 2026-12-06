import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { pgTable, text, integer, jsonb, timestamp } from 'drizzle-orm/pg-core';
import type { Clock } from './clock.js';
import { ConflictError, ValidationError } from './errors.js';
import type { SqlExecutor } from './outbox.js';

export const idempotencyKeys = pgTable('idempotency_keys', {
  idempotencyKey: text('idempotency_key').primaryKey(),
  method: text('method').notNull(),
  path: text('path').notNull(),
  requestHash: text('request_hash').notNull(),
  statusCode: integer('status_code').notNull(),
  responseBody: jsonb('response_body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});

export const IDEMPOTENCY_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS idempotency_keys (
  idempotency_key TEXT PRIMARY KEY,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
`;

export interface StoredIdempotencyRecord extends Record<string, unknown> {
  idempotency_key: string;
  method: string;
  path: string;
  request_hash: string;
  status_code: number;
  response_body: unknown;
}

function hashRequest(method: string, path: string, body: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ method, path, body: body ?? null }))
    .digest('hex');
}

export function createIdempotencyMiddleware(
  db: SqlExecutor,
  clock: Clock,
  options: { required?: boolean } = {},
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const key = req.header('idempotency-key')?.trim();
    if (!key) {
      if (options.required) {
        next(new ValidationError('Missing Idempotency-Key header'));
        return;
      }
      next();
      return;
    }

    const reqHash = hashRequest(req.method, req.path, req.body);

    try {
      const existing = await db.query<StoredIdempotencyRecord>(
        `SELECT idempotency_key, method, path, request_hash, status_code, response_body
         FROM idempotency_keys
         WHERE idempotency_key = $1`,
        [key],
      );

      const record = existing.rows[0];
      if (record) {
        if (record.request_hash !== reqHash) {
          next(new ConflictError('Idempotency-Key reused with a different request payload'));
          return;
        }
        res.setHeader('x-idempotent-replay', 'true');
        res.status(record.status_code).json(record.response_body);
        return;
      }

      const originalJson = res.json.bind(res);
      let persisted = false;

      res.json = ((body: unknown) => {
        if (!persisted && res.statusCode < 500) {
          persisted = true;
          void db
            .query(
              `INSERT INTO idempotency_keys (
                idempotency_key, method, path, request_hash, status_code, response_body, created_at
              ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
              ON CONFLICT (idempotency_key) DO NOTHING`,
              [
                key,
                req.method,
                req.path,
                reqHash,
                res.statusCode,
                JSON.stringify(body ?? null),
                clock.now().toISOString(),
              ],
            )
            .catch(() => undefined);
        }
        return originalJson(body);
      }) as Response['json'];

      next();
    } catch (err) {
      next(err);
    }
  };
}
