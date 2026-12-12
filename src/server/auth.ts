import crypto from 'node:crypto';
import type { UserRole } from '../types.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

export function getSigningSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length > 0) {
    return crypto.createHash('sha256').update(`session-secret:${configured}`).digest('hex');
  }

  const serverEntropy = [
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '',
    process.env.ADMIN_PASSCODE?.trim() || '',
    process.env.APPS_SCRIPT_SECRET?.trim() || '',
    process.env.GEMINI_API_KEY?.trim() || '',
  ].filter(Boolean);

  if (serverEntropy.length > 0) {
    return crypto
      .createHash('sha256')
      .update(`exam-centre-derived-v1:${serverEntropy.join('|')}`)
      .digest('hex');
  }

  return EPHEMERAL_SECRET;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export interface SessionTokenPayload {
  userId: string;
  role: UserRole;
  sessionToken: string;
  exp: number;
}

export function signAuthToken(payload: Omit<SessionTokenPayload, 'exp'>): string {
  const full: SessionTokenPayload = {
    ...payload,
    exp: Date.now() + 1000 * 60 * 60 * 24, // 24h
  };
  const encoded = Buffer.from(JSON.stringify(full), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAuthToken(token: string): SessionTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    if (!encoded || !sig) return null;

    const expectedSig = crypto
      .createHmac('sha256', getSigningSecret())
      .update(encoded)
      .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }

    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as SessionTokenPayload;
    if (!decoded.userId || !decoded.sessionToken || typeof decoded.exp !== 'number') {
      return null;
    }
    if (Date.now() > decoded.exp) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function generateSessionToken(): string {
  return crypto.randomUUID();
}
