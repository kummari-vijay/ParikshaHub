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
