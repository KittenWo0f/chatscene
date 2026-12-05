import { isHexColor } from '@chatscene/shared';

export interface ResolvedUser {
  id: string;
  login: string;
  displayName: string;
}

/** Определение пользователя по логину через Helix (app-токен, client credentials). */
export class HelixClient {
  private token: { value: string; exp: number } | null = null;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async appToken(now: number): Promise<string> {
    if (this.token && this.token.exp > now + 60_000) return this.token.value;
    const res = await this.fetchFn('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, grant_type: 'client_credentials' }),
    });
    if (!res.ok) throw new Error(`Twitch app token: HTTP ${res.status}`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: j.access_token, exp: now + j.expires_in * 1000 };
    return j.access_token;
  }

  async byLogin(login: string): Promise<ResolvedUser | null> {
    if (!/^\w{1,25}$/.test(login)) return null;
    const token = await this.appToken(Date.now());
    const res = await this.fetchFn(`https://api.twitch.tv/helix/users?${new URLSearchParams({ login })}`, {
      headers: { authorization: `Bearer ${token}`, 'client-id': this.clientId },
    });
    if (!res.ok) throw new Error(`Helix users: HTTP ${res.status}`);
    const j = (await res.json()) as { data?: { id: string; login: string; display_name: string }[] };
    const u = j.data?.[0];
    return u ? { id: u.id, login: u.login, displayName: u.display_name } : null;
  }

  async getUserColor(userId: string): Promise<string | null> {
    if (!/^\d{1,20}$/.test(userId)) return null;
    const token = await this.appToken(Date.now());
    const res = await this.fetchFn(`https://api.twitch.tv/helix/chat/color?${new URLSearchParams({ user_id: userId })}`, {
      headers: { authorization: `Bearer ${token}`, 'client-id': this.clientId },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { data?: { color?: string }[] };
    const c = j.data?.[0]?.color;
    return isHexColor(c) ? c : null;
  }
}
