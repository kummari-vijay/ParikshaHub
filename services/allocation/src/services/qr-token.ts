import crypto from 'node:crypto';

export interface QrTokenPayload {
  cid: string;
  v: number;
}

const DEFAULT_DEV_SECRET = 'dev-qr-signing-secret-change-in-prod';

export function getQrSecret(): string {
  return process.env['QR_SIGNING_SECRET'] ?? DEFAULT_DEV_SECRET;
}

export function signQrToken(payload: QrTokenPayload, secret = getQrSecret()): string {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyQrToken(
  token: string,
  secret = getQrSecret(),
): QrTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  if (!data || !sig) return null;

  const expected = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as QrTokenPayload;
    if (typeof parsed.cid !== 'string' || typeof parsed.v !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}
