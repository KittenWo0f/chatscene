export interface BlacklistEntry {
  key: string;
  id?: string;
  name: string;
  addedAt: number;
}

const STORAGE_KEY = 'chatscene.blacklist.v1';

export function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

export function cleanDisplayName(raw: string): string {
  return raw.trim().replace(/^@+/, '');
}

export class BlacklistStore {
  private entries: BlacklistEntry[] = [];
  private blockedIds = new Set<string>();
  private blockedNames = new Set<string>();

  constructor(private readonly storageKey = STORAGE_KEY) {
    this.load();
  }

  private rebuildSets(): void {
    this.blockedIds.clear();
    this.blockedNames.clear();
    for (const e of this.entries) {
      if (e.id) this.blockedIds.add(e.id);
      const norm = normalizeHandle(e.name);
      if (norm) this.blockedNames.add(norm);
    }
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      const valid: BlacklistEntry[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const r = item as { key?: unknown; id?: unknown; name?: unknown; addedAt?: unknown };
        if (typeof r.key !== 'string' || typeof r.name !== 'string') continue;
        const name = cleanDisplayName(r.name);
        if (!name) continue;
        valid.push({
          key: r.key,
          ...(typeof r.id === 'string' && r.id ? { id: r.id } : {}),
          name,
          addedAt: typeof r.addedAt === 'number' && Number.isFinite(r.addedAt) ? r.addedAt : Date.now(),
        });
      }
      this.entries = valid;
      this.rebuildSets();
    } catch {
      /* localStorage может быть недоступен */
    }
  }

  private save(): void {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.entries));
    } catch {
      /* игнорируем ошибки квоты */
    }
  }

  list(): readonly BlacklistEntry[] {
    return this.entries;
  }

  count(): number {
    return this.entries.length;
  }

  isBlocked(target: { id?: string; name: string }): boolean {
    if (target.id && this.blockedIds.has(target.id)) return true;
    const norm = normalizeHandle(target.name);
    return norm !== '' && this.blockedNames.has(norm);
  }

  findKey(target: { id?: string; name: string }): string | null {
    const norm = normalizeHandle(target.name);
    for (const e of this.entries) {
      if (target.id && e.id === target.id) return e.key;
      if (norm && normalizeHandle(e.name) === norm) return e.key;
    }
    return null;
  }

  add(target: { id?: string; name: string }): { added: boolean; entry?: BlacklistEntry } {
    const name = cleanDisplayName(target.name);
    const norm = normalizeHandle(name);
    if (!norm) return { added: false };

    const existingIdx = this.entries.findIndex(
      (e) => (target.id && e.id === target.id) || normalizeHandle(e.name) === norm,
    );
    if (existingIdx >= 0) {
      const existing = this.entries[existingIdx]!;
      // Обогащаем старую запись по имени точным userId, если он стал известен.
      if (target.id && !existing.id) {
        const updated: BlacklistEntry = { ...existing, key: `id:${target.id}`, id: target.id, name };
        this.entries[existingIdx] = updated;
        this.rebuildSets();
        this.save();
        return { added: false, entry: updated };
      }
      return { added: false, entry: existing };
    }

    const entry: BlacklistEntry = {
      key: target.id ? `id:${target.id}` : `name:${norm}`,
      ...(target.id ? { id: target.id } : {}),
      name,
      addedAt: Date.now(),
    };
    this.entries.unshift(entry);
    this.rebuildSets();
    this.save();
    return { added: true, entry };
  }

  remove(key: string): boolean {
    const next = this.entries.filter((e) => e.key !== key);
    if (next.length === this.entries.length) return false;
    this.entries = next;
    this.rebuildSets();
    this.save();
    return true;
  }

  clear(): boolean {
    if (this.entries.length === 0) return false;
    this.entries = [];
    this.rebuildSets();
    this.save();
    return true;
  }
}
