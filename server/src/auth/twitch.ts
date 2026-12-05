export interface TwitchUser {
  id: string;
  login: string;
  displayName: string;
}

export function buildAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const u = new URL('https://id.twitch.tv/oauth2/authorize');
  u.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: '', // без scope: нужен только user id
    state,
  }).toString();
  return u.toString();
}

/** Обмен кода на токен и получение профиля. Токен Twitch нигде не сохраняется. */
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
  const tok = (await tokRes.json()) as { access_token?: string };
  if (!tok.access_token) throw new Error('Twitch token: нет access_token');

  const meRes = await fetch('https://api.twitch.tv/helix/users', {
    headers: { authorization: `Bearer ${tok.access_token}`, 'client-id': clientId },
  });
  if (!meRes.ok) throw new Error(`Twitch users: HTTP ${meRes.status}`);
  const me = (await meRes.json()) as { data?: { id: string; login: string; display_name: string }[] };
  const u = me.data?.[0];
  if (!u) throw new Error('Twitch users: пустой ответ');
  return { id: u.id, login: u.login, displayName: u.display_name };
}
