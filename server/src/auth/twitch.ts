export interface TwitchChatCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface TwitchUser {
  id: string;
  login: string;
  displayName: string;
  /** Выдаётся только если пользователь разрешил отправку сообщений в чат (`user:write:chat`). */
  chatToken?: TwitchChatCredentials;
}

export function buildAuthorizeUrl(clientId: string, redirectUri: string, state: string, withChat = false): string {
  const u = new URL('https://id.twitch.tv/oauth2/authorize');
  u.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: withChat ? 'user:write:chat' : '',
    state,
  }).toString();
  return u.toString();
}

/** Обмен кода на токен и получение профиля. Токен сохраняется только в памяти сервера, если выдан scope `user:write:chat`. */
export async function fetchUserByCode(
  clientId: string,
  clientSecret: string,
  redirectUri: string,
  code: string,
): Promise<TwitchUser> {
  const tokRes = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }),
  });
  if (!tokRes.ok) throw new Error(`Twitch token: HTTP ${tokRes.status}`);
  const tok = (await tokRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string[] | string;
  };
  if (!tok.access_token) throw new Error('Twitch token: нет access_token');

  const meRes = await fetch('https://api.twitch.tv/helix/users', {
    headers: { authorization: `Bearer ${tok.access_token}`, 'client-id': clientId },
  });
  if (!meRes.ok) throw new Error(`Twitch users: HTTP ${meRes.status}`);
  const me = (await meRes.json()) as { data?: { id: string; login: string; display_name: string }[] };
  const u = me.data?.[0];
  if (!u) throw new Error('Twitch users: пустой ответ');

  const scopes = Array.isArray(tok.scope) ? tok.scope : typeof tok.scope === 'string' ? tok.scope.split(/\s+/) : [];
  const hasWriteChat = scopes.includes('user:write:chat');
  const chatToken =
    hasWriteChat && tok.access_token
      ? {
          accessToken: tok.access_token,
          refreshToken: tok.refresh_token ?? '',
          expiresAt: Date.now() + Math.max(60, Number(tok.expires_in) || 3600) * 1000,
        }
      : undefined;

  return { id: u.id, login: u.login, displayName: u.display_name, ...(chatToken ? { chatToken } : {}) };
}

export async function refreshTwitchToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<TwitchChatCredentials | null> {
  if (!refreshToken) return null;
  const res = await fetchFn('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) return null;
  const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!j.access_token) return null;
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token ?? refreshToken,
    expiresAt: Date.now() + Math.max(60, Number(j.expires_in) || 3600) * 1000,
  };
}

export type SendChatOutcome =
  | { status: 'ok'; messageId: string }
  | { status: 'unauthorized' }
  | { status: 'rejected'; reason: string };

export async function sendTwitchChatMessage(opts: {
  clientId: string;
  accessToken: string;
  broadcasterId: string;
  senderId: string;
  message: string;
  replyParentMessageId?: string;
  fetchFn?: typeof fetch;
}): Promise<SendChatOutcome> {
  const fetchFn = opts.fetchFn ?? fetch;
  const res = await fetchFn('https://api.twitch.tv/helix/chat/messages', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${opts.accessToken}`,
      'client-id': opts.clientId,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      broadcaster_id: opts.broadcasterId,
      sender_id: opts.senderId,
      message: opts.message,
      ...(opts.replyParentMessageId ? { reply_parent_message_id: opts.replyParentMessageId } : {}),
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (res.status === 401 || res.status === 403) return { status: 'unauthorized' };
  if (!res.ok) {
    let reason = `Twitch chat: HTTP ${res.status}`;
    try {
      const err = (await res.json()) as { message?: string };
      if (err.message) reason = err.message;
    } catch {
      /* ignore */
    }
    return { status: 'rejected', reason };
  }
  const j = (await res.json()) as {
    data?: { message_id?: string; is_sent?: boolean; drop_reason?: { message?: string } | null }[];
  };
  const item = j.data?.[0];
  if (!item) return { status: 'rejected', reason: 'Пустой ответ от Twitch' };
  if (item.is_sent === false) {
    return { status: 'rejected', reason: item.drop_reason?.message ?? 'Сообщение отклонено модерацией чата' };
  }
  return { status: 'ok', messageId: item.message_id ?? '' };
}
