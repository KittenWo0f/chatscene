import {
  badgeKey,
  isAllowedBadgeUrl,
  isHexColor,
  isValidBadgeId,
  isValidBadgeVersion,
  twitchEmoteUrl,
  type BadgeCatalogEntry,
} from '@chatscene/shared';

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

  async getChatEmotes(broadcasterId?: string | null): Promise<{ name: string; url: string }[]> {
    if (!this.clientId || !this.clientSecret) return [];
    const token = await this.appToken(Date.now());
    const headers = { authorization: `Bearer ${token}`, 'client-id': this.clientId };
    const urls = ['https://api.twitch.tv/helix/chat/emotes/global'];
    if (broadcasterId && /^\d{1,20}$/.test(broadcasterId)) {
      urls.push(`https://api.twitch.tv/helix/chat/emotes?${new URLSearchParams({ broadcaster_id: broadcasterId })}`);
    }
    const byName = new Map<string, string>();
    for (const url of urls) {
      try {
        const res = await this.fetchFn(url, { headers, signal: AbortSignal.timeout(6_000) });
        if (!res.ok) continue;
        const j = (await res.json()) as { data?: { id?: unknown; name?: unknown }[] };
        for (const item of j.data ?? []) {
          if (typeof item.id !== 'string' || typeof item.name !== 'string' || /\s/.test(item.name)) continue;
          const imgUrl = twitchEmoteUrl(item.id);
          if (imgUrl) byName.set(item.name, imgUrl);
        }
      } catch {
        /* ignore single endpoint failure */
      }
    }
    return [...byName.entries()].map(([name, url]) => ({ name, url }));
  }

  async getChatBadges(broadcasterId?: string | null): Promise<BadgeCatalogEntry[]> {
    if (!this.clientId || !this.clientSecret) return [];
    const token = await this.appToken(Date.now());
    const headers = { authorization: `Bearer ${token}`, 'client-id': this.clientId };
    const urls = ['https://api.twitch.tv/helix/chat/badges/global'];
    if (broadcasterId && /^\d{1,20}$/.test(broadcasterId)) {
      urls.push(`https://api.twitch.tv/helix/chat/badges?${new URLSearchParams({ broadcaster_id: broadcasterId })}`);
    }
    const byKey = new Map<string, BadgeCatalogEntry>();
    for (const url of urls) {
      try {
        const res = await this.fetchFn(url, { headers, signal: AbortSignal.timeout(6_000) });
        if (!res.ok) continue;
        const j = (await res.json()) as {
          data?: {
            set_id?: unknown;
            versions?: { id?: unknown; image_url_1x?: unknown; image_url_2x?: unknown; image_url_4x?: unknown; title?: unknown }[];
          }[];
        };
        for (const set of j.data ?? []) {
          if (!isValidBadgeId(set.set_id)) continue;
          for (const ver of set.versions ?? []) {
            if (!isValidBadgeVersion(ver.id)) continue;
            const rawUrl =
              typeof ver.image_url_2x === 'string'
                ? ver.image_url_2x
                : typeof ver.image_url_1x === 'string'
                  ? ver.image_url_1x
                  : typeof ver.image_url_4x === 'string'
                    ? ver.image_url_4x
                    : '';
            if (!rawUrl || !isAllowedBadgeUrl(rawUrl)) continue;
            const title = typeof ver.title === 'string' && ver.title.trim() ? ver.title.trim().slice(0, 120) : set.set_id;
            byKey.set(badgeKey(set.set_id, ver.id), { id: set.set_id, version: ver.id, url: rawUrl, title });
          }
        }
      } catch {
        /* ignore single endpoint failure */
      }
    }
    return [...byKey.values()];
  }
}
