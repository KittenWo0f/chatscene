/** Безопасные хосты для картинок беджей Twitch и вспомогательные функции. */

export const BADGE_HOSTS: readonly string[] = ['static-cdn.jtvnw.net'];

export interface ChatBadge {
  id: string;
  version: string;
}

export interface BadgeCatalogEntry {
  id: string;
  version: string;
  url: string;
  title: string;
}

const BADGE_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const BADGE_VER_RE = /^[A-Za-z0-9_-]{0,40}$/;

export function isValidBadgeId(id: unknown): id is string {
  return typeof id === 'string' && BADGE_ID_RE.test(id);
}

export function isValidBadgeVersion(version: unknown): version is string {
  return typeof version === 'string' && BADGE_VER_RE.test(version);
}

export function isAllowedBadgeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && BADGE_HOSTS.includes(u.hostname);
  } catch {
    return false;
  }
}

export function badgeKey(id: string, version: string): string {
  return `${id}/${version}`;
}
