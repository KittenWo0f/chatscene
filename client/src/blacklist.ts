import { blacklistKey, cleanDisplayName, matchesBlacklist, normalizeHandle, type BlacklistEntry } from '@chatscene/shared';
export { normalizeHandle, type BlacklistEntry } from '@chatscene/shared';

const STORAGE_KEY = 'chatscene.blacklist.v1';

export class BlacklistStore {
  private entries: BlacklistEntry[] = [];

  constructor(private readonly storageKey: string | null = STORAGE_KEY) {
    this.load();
  }

  private load(): void {
    if (!this.storageKey) return;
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
    } catch {
      /* localStorage может быть недоступен */
    }
  }

  private save(): void {
    if (!this.storageKey) return;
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
    return this.entries.some((entry) => matchesBlacklist(entry, target));
  }

  replace(entries: readonly BlacklistEntry[]): void {
    this.entries = [...entries];
  }

  add(target: { id?: string; name: string }): { added: boolean; entry?: BlacklistEntry } {
    const name = cleanDisplayName(target.name);
    const norm = normalizeHandle(name);
    if (!norm) return { added: false };

    const existingIdx = this.entries.findIndex(
      (entry) => matchesBlacklist(entry, target),
    );
    if (existingIdx >= 0) {
      const existing = this.entries[existingIdx]!;
      // Обогащаем старую запись по имени точным userId, если он стал известен.
      if (target.id && !existing.id) {
        const updated: BlacklistEntry = { ...existing, key: `id:${target.id}`, id: target.id, name };
        this.entries[existingIdx] = updated;
          this.save();
        return { added: false, entry: updated };
      }
      return { added: false, entry: existing };
    }

    const entry: BlacklistEntry = {
      key: blacklistKey(target),
      ...(target.id ? { id: target.id } : {}),
      name,
      addedAt: Date.now(),
    };
    this.entries.unshift(entry);
    this.save();
    return { added: true, entry };
  }

  remove(key: string): boolean {
    const next = this.entries.filter((e) => e.key !== key);
    if (next.length === this.entries.length) return false;
    this.entries = next;
    this.save();
    return true;
  }

  clear(): boolean {
    if (this.entries.length === 0) return false;
    this.entries = [];
    this.save();
    return true;
  }
}
