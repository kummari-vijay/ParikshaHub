import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

export const TRACE_HEADER = 'x-trace-id';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      traceId: string;
    }
  }
}

export function traceMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header(TRACE_HEADER);
  const traceId = incoming && incoming.trim().length > 0 ? incoming.trim() : crypto.randomUUID();
  req.traceId = traceId;
  res.setHeader(TRACE_HEADER, traceId);
  next();
}

export function getTraceHeaders(traceId: string): Record<string, string> {
  return { [TRACE_HEADER]: traceId };
}

export function attachTraceToJobData<T extends Record<string, unknown>>(
  data: T,
  traceId: string,
): T & { traceId: string } {
  return { ...data, traceId };
}

export function extractTraceIdFromJob(
  data: Record<string, unknown> | null | undefined,
): string {
  const raw = data?.['traceId'];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : crypto.randomUUID();
}
