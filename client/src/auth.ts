const KEY = 'chatscene.token';

/**
 * Забирает токен из фрагмента URL (#token=…, после редиректа с сервера) и сохраняет в localStorage.
 * Сторонние cookie между github.io и сервером не используются. Фрагмент сразу стирается из адреса.
 * Возвращает код ошибки входа, если она была.
 */
export function consumeAuthHash(): string | null {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const token = params.get('token');
  const error = params.get('auth_error');
  if (token === null && error === null) return null;
  if (token) {
    try {
      localStorage.setItem(KEY, token);
    } catch {
      /* localStorage недоступен — вход будет только на эту сессию страницы */
    }
  }
  history.replaceState(null, '', window.location.pathname + window.location.search);
  return error;
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

/** HTTP(S)-адрес сервера из WebSocket-адреса. */
export function httpBase(wsUrl: string): string {
  return wsUrl.replace(/^ws(s?):\/\//, 'http$1://').replace(/\/$/, '');
}

export function loginUrl(wsUrl: string, withChat = false): string {
  const ret = window.location.origin + window.location.pathname;
  const chat = withChat ? '&chat=1' : '';
  return `${httpBase(wsUrl)}/auth/login?return=${encodeURIComponent(ret)}${chat}`;
}
