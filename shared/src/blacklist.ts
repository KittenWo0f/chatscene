export interface BlacklistTarget {
  id?: string;
  name: string;
}

export interface BlacklistEntry extends BlacklistTarget {
  key: string;
  addedAt: number;
}

export const BLACKLIST_LIMIT = 200;
// Keep imports below the WebSocket server's 4 KiB input limit.
export const BLACKLIST_IMPORT_BATCH = 12;

export type BlacklistAction =
  | { kind: 'add'; target: BlacklistTarget }
  | { kind: 'remove'; key: string }
  | { kind: 'clear' }
  | { kind: 'import'; targets: BlacklistTarget[]; final: boolean };

export function cleanDisplayName(raw: string): string {
  return raw.trim().replace(/^@+/, '').trim();
}

export function normalizeHandle(raw: string): string {
  return cleanDisplayName(raw).toLowerCase();
}

export function matchesBlacklist(entry: BlacklistTarget, target: BlacklistTarget & { login?: string }): boolean {
  if (entry.id && target.id) return entry.id === target.id;
  const name = normalizeHandle(entry.name);
  return Boolean(name && (name === normalizeHandle(target.name) || name === normalizeHandle(target.login ?? '')));
}

export function parseBlacklistTarget(raw: unknown): BlacklistTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, name } = raw as { id?: unknown; name?: unknown };
  if (typeof name !== 'string' || name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) return null;
  if (id !== undefined && (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id))) return null;
  const clean = cleanDisplayName(name);
  if (!clean) return null;
  return { ...(id ? { id } : {}), name: clean };
}

export function parseBlacklistAction(raw: unknown): BlacklistAction | null {
  if (!raw || typeof raw !== 'object') return null;
  const { kind, target, key, targets, final } = raw as Record<string, unknown>;
  if (kind === 'clear') return { kind };
  if (kind === 'remove' && typeof key === 'string' && key.length <= 69) return { kind, key };
  if (kind === 'add') {
    const parsed = parseBlacklistTarget(target);
    return parsed && { kind, target: parsed };
  }
  if (kind === 'import' && Array.isArray(targets) && targets.length <= BLACKLIST_IMPORT_BATCH && typeof final === 'boolean') {
    const parsed = targets.map(parseBlacklistTarget);
    if (parsed.every((item) => item !== null)) return { kind, targets: parsed, final };
  }
  return null;
}

export function blacklistKey(target: BlacklistTarget): string {
  return target.id ? `id:${target.id}` : `name:${normalizeHandle(target.name)}`;
}
