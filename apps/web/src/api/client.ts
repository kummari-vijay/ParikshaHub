export type ServiceName = 'payments' | 'allocation' | 'scoring';

const SERVICE_BASE_URLS: Record<ServiceName, string> = {
  payments: import.meta.env['VITE_PAYMENTS_URL'] ?? 'http://localhost:3001',
  allocation: import.meta.env['VITE_ALLOCATION_URL'] ?? 'http://localhost:3002',
  scoring: import.meta.env['VITE_SCORING_URL'] ?? 'http://localhost:3003',
};

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly traceId: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface AuthSession {
  role: 'CANDIDATE' | 'ADMIN' | 'SCAN_HUB' | 'DEPARTMENT';
  userId: string;
  token: string;
}

let currentSession: AuthSession | null = null;
export function setApiAuthSession(session: AuthSession | null): void {
  currentSession = session;
}

function generateTraceId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export async function apiRequest<T>(
  service: ServiceName,
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT';
    body?: unknown;
    idempotencyKey?: string;
    timeoutMs?: number;
    maxGetRetries?: number;
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const traceId = generateTraceId();
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxAttempts = method === 'GET' ? (options.maxGetRetries ?? 3) : 1;

  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'x-trace-id': traceId,
      };
      if (options.idempotencyKey) {
        headers['idempotency-key'] = options.idempotencyKey;
      }
      if (currentSession) {
        headers['authorization'] = `Bearer ${currentSession.token}`;
        headers['x-role'] = currentSession.role;
        headers['x-candidate-id'] = currentSession.userId;
      }

      const res = await fetch(`${SERVICE_BASE_URLS[service]}${path}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });

      clearTimeout(timer);
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;

      if (!res.ok) {
        const errObj = (json['error'] ?? {}) as { code?: string; message?: string };
        throw new ApiError(
          errObj.message ?? `HTTP ${res.status}`,
          res.status,
          errObj.code ?? 'HTTP_ERROR',
          traceId,
        );
      }

      return json as T;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      const isRetryable =
        method === 'GET' && attempt < maxAttempts && (!(err instanceof ApiError) || err.status >= 500);
      if (!isRetryable) throw err;
      await new Promise((r) => setTimeout(r, 100 * Math.pow(2, attempt - 1)));
    }
  }

  throw lastErr;
}
