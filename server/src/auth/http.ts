import type { IncomingMessage, ServerResponse } from 'node:http';
import { createSessionToken, createState, safeReturnUrl, verifyState } from './token.js';
import { buildAuthorizeUrl, fetchUserByCode, type TwitchUser } from './twitch.js';

export interface AuthHttpOptions {
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  /** Публичный адрес сервера без завершающего слэша. */
  publicUrl: string;
  allowedOrigins: readonly string[];
  sessionTtlMs: number;
  onLogin?: (u: TwitchUser, chatRequested: boolean) => void;
  /** Подмена обмена кода (тесты). */
  fetchUser?: (code: string, redirectUri: string) => Promise<TwitchUser>;
}

function redirect(res: ServerResponse, url: string): void {
  res.writeHead(302, { location: url, 'cache-control': 'no-store' }).end();
}

function fail(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(text);
}

/**
 * Обработчик /auth/login и /auth/callback. Возвращает true, если запрос обработан.
 * Токен сессии отдаётся во фрагменте URL (#token=…): он не попадает в логи серверов и Referer.
 */
export function createAuthHandler(o: AuthHttpOptions): (req: IncomingMessage, res: ServerResponse) => boolean {
  const redirectUri = `${o.publicUrl}/auth/callback`;
  return (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method !== 'GET') return false;

    if (url.pathname === '/auth/login') {
      const ret = safeReturnUrl(url.searchParams.get('return') ?? '', o.allowedOrigins);
      if (!ret) return fail(res, 400, 'Недопустимый адрес возврата'), true;
      const chat = url.searchParams.get('chat') === '1';
      redirect(res, buildAuthorizeUrl(o.clientId, redirectUri, createState(ret, o.sessionSecret, Date.now(), chat), chat));
      return true;
    }

    if (url.pathname === '/auth/callback') {
      const state = verifyState(url.searchParams.get('state') ?? '', o.sessionSecret, Date.now());
      const code = url.searchParams.get('code');
      const ret = state ? safeReturnUrl(state.ret, o.allowedOrigins) : null;
      if (!state || !ret) return fail(res, 400, 'Неверный или просроченный state'), true;
      if (!code) {
        redirect(res, `${ret}#auth_error=denied`);
        return true;
      }
      const getUser = o.fetchUser ?? ((c, r) => fetchUserByCode(o.clientId, o.clientSecret, r, c));
      getUser(code, redirectUri)
        .then((u) => {
          o.onLogin?.(u, Boolean(state.chat));
          const token = createSessionToken({ uid: u.id, login: u.login, name: u.displayName }, o.sessionSecret, Date.now(), o.sessionTtlMs);
          redirect(res, `${ret}#token=${token}`);
        })
        .catch((err: unknown) => {
          console.warn('[auth] ошибка входа:', err instanceof Error ? err.message : err);
          redirect(res, `${ret}#auth_error=failed`);
        });
      return true;
    }
    return false;
  };
}
