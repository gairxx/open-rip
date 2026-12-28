import type { AppConfig } from './env.ts';
import type { UserRole } from './types.ts';

// Cloudflare Workers WebCrypto rejects PBKDF2 iteration counts above 100,000 in deployed
// isolates (throws NotSupportedError), whereas local Miniflare/Node allow higher counts.
export const PBKDF2_ITERATIONS = 100_000;
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;
export const COLLECTOR_COOKIE = 'gr_collector_session';
export const MERCHANT_COOKIE = 'gr_merchant_session';

export interface SessionPayload {
  sid: string;
  sub: string;
  email: string;
  role: UserRole;
  exp: number;
}

export interface AuthContext {
  sid: string;
  sub: string;
  email: string;
  role: UserRole;
  cookieName: string;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function constantTimeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  const max = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < max; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

export async function hashPassword(password: string): Promise<string> {
  const salt: Uint8Array<ArrayBuffer> = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 2_000_000) return false;
  if (!salt || !expected || expected.length !== 32) return false;

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  let derived: Uint8Array;
  try {
    derived = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
        key,
        256
      )
    );
  } catch {
    // Legacy hashes above the Workers PBKDF2 iteration cap fail closed instead of 500ing.
    return false;
  }
  let diff = derived.length ^ expected.length;
  for (let i = 0; i < derived.length; i++) diff |= derived[i] ^ expected[i];
  return diff === 0;
}

async function hmacKey(config: AppConfig): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(config.sessionSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function signData(config: AppConfig, body: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(config), new TextEncoder().encode(body));
  return toBase64Url(new Uint8Array(sig));
}

export function randomId(prefix = ''): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `${prefix}${bytesToHex(bytes)}`;
}

export function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

export function buildCookieHeader(
  config: AppConfig,
  name: string,
  value: string,
  maxAgeSeconds: number
): string {
  const secure = config.origin.startsWith('https:') ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

export function clearCookieHeader(config: AppConfig, name: string): string {
  const secure = config.origin.startsWith('https:') ? '; Secure' : '';
  return `${name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

export async function createSession(
  db: D1Database,
  config: AppConfig,
  user: { id: string; email: string; role: UserRole }
): Promise<{ token: string; payload: SessionPayload }> {
  const sid = randomId('ses_');
  const now = Date.now();
  const payload: SessionPayload = {
    sid,
    sub: user.id,
    email: user.email,
    role: user.role,
    exp: now + SESSION_TTL_MS,
  };
  await db
    .prepare(
      'INSERT INTO sessions (id, user_id, role, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
    )
    .bind(sid, user.id, user.role, new Date(now).toISOString(), new Date(payload.exp).toISOString())
    .run();

  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await signData(config, body);
  return { token: `${body}.${sig}`, payload };
}

export async function verifySessionToken(
  db: D1Database,
  config: AppConfig,
  token: string | null
): Promise<SessionPayload | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = await signData(config, body);
  if (!constantTimeEqual(sig, expected)) return null;

  try {
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(body))) as SessionPayload;
    if (!payload.sid || !payload.sub || !payload.role || !payload.exp || payload.exp < Date.now()) {
      return null;
    }
    const row = await db
      .prepare('SELECT id, user_id, role FROM sessions WHERE id = ? AND expires_at > ?')
      .bind(payload.sid, new Date().toISOString())
      .first<{ id: string; user_id: string; role: UserRole }>();
    if (!row || row.user_id !== payload.sub || row.role !== payload.role) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function deleteSession(db: D1Database, sid: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE id = ?').bind(sid).run();
}

export async function getAuth(
  request: Request,
  db: D1Database,
  config: AppConfig,
  prefer: 'collector' | 'merchant' = 'collector'
): Promise<AuthContext | null> {
  // Strictly bind each cookie to its role: a merchant session must never
  // authenticate a collector endpoint (or vice versa).
  const order = [prefer === 'merchant' ? MERCHANT_COOKIE : COLLECTOR_COOKIE];
  for (const cookieName of order) {
    const payload = await verifySessionToken(db, config, getCookie(request, cookieName));
    if (payload) {
      return {
        sid: payload.sid,
        sub: payload.sub,
        email: payload.email,
        role: payload.role,
        cookieName,
      };
    }
  }
  return null;
}
