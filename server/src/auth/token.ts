import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Подписанный токен: base64url(JSON).base64url(HMAC-SHA256). Без внешних зависимостей. */
export function signToken(payload: Record<string, unknown>, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

/** Проверяет подпись и срок (`exp`, мс). Возвращает payload или null. */
export function verifyToken<T extends { exp: number }>(token: string, secret: string, now: number): T | null {
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const expected = createHmac('sha256', secret).update(body).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
    if (typeof payload.exp !== 'number' || payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

export interface SessionPayload {
  /** Twitch user id. */
  uid: string;
  login: string;
  name: string;
  exp: number;
}

export function createSessionToken(u: { uid: string; login: string; name: string }, secret: string, now: number, ttlMs: number): string {
  return signToken({ ...u, exp: now + ttlMs }, secret);
}

export function verifySessionToken(token: string, secret: string, now: number): SessionPayload | null {
  const p = verifyToken<SessionPayload>(token, secret, now);
  if (!p || typeof p.uid !== 'string' || typeof p.login !== 'string' || typeof p.name !== 'string') return null;
  return p;
}

export interface StatePayload {
  /** Куда вернуть пользователя после входа. */
  ret: string;
  /** Запрошено ли право писать в чат Twitch с сайта. */
  chat?: boolean;
  nonce: string;
  exp: number;
}

export function createState(ret: string, secret: string, now: number, chat = false): string {
  return signToken({ ret, ...(chat ? { chat: true } : {}), nonce: randomBytes(12).toString('base64url'), exp: now + 10 * 60_000 }, secret);
}

export function verifyState(state: string, secret: string, now: number): StatePayload | null {
  const p = verifyToken<StatePayload>(state, secret, now);
  return p && typeof p.ret === 'string' ? p : null;
}

/** Адрес возврата допустим, только если его origin входит в allowed_origins (защита от open redirect). */
export function safeReturnUrl(ret: string, allowedOrigins: readonly string[]): string | null {
  try {
    const u = new URL(ret);
    if (!allowedOrigins.includes(u.origin)) return null;
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}
