import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BLACKLIST_LIMIT, blacklistKey, matchesBlacklist, parseBlacklistTarget, type BlacklistEntry, type BlacklistTarget, type ChatBadge, type ChatRole, type FeedbackItem } from '@chatscene/shared';

interface UserRecord {
  userId: string;
  login: string;
  displayName: string;
  skin: string | null;
  lastLogin: number;
}

interface FlagRecord {
  userId: string;
  login: string;
  hidden: boolean;
  bot: boolean | null;
}

export interface TwitchChatTokenRecord {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface EncryptedTokenEnvelope {
  v: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

export interface StoreOptions {
  /** Серверный секрет для шифрования токенов на диске (при отсутствии используется эфемерный ключ в памяти). */
  tokenSecret?: string;
}

interface PersistedStoreState {
  version: 1;
  users: UserRecord[];
  flags: FlagRecord[];
  settings: Record<string, string>;
  grants: Record<string, string[]>;
  chatTokens: Record<string, EncryptedTokenEnvelope>;
  userColors: Record<string, string>;
  userRoles: Record<string, ChatRole>;
  userBadges: Record<string, ChatBadge[]>;
  hiddenSkins: string[];
  feedbackCounter: number;
  feedbackItems: FeedbackItem[];
}

interface AccountBlacklist {
  readonly entries: BlacklistEntry[];
  readonly imported: boolean;
}

const EMPTY_BLACKLIST: AccountBlacklist = { entries: [], imported: false };

const VALID_ROLES = new Set<ChatRole>(['broadcaster', 'mod', 'vip']);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function badgesEqual(a: readonly ChatBadge[] | undefined, b: readonly ChatBadge[] | null): boolean {
  if (!a || a.length === 0) return !b || b.length === 0;
  if (!b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.id !== b[i]!.id || a[i]!.version !== b[i]!.version) return false;
  }
  return true;
}

function deriveTokenKey(secret?: string): Buffer {
  const trimmed = secret?.trim();
  if (!trimmed) return randomBytes(32);
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(trimmed, 'utf8'),
      Buffer.from('chatscene.store.chatTokens.v1', 'utf8'),
      Buffer.from('aes-256-gcm', 'utf8'),
      32,
    ),
  );
}

export class Store {
  private readonly persistPath: string | null;
  private readonly tokenKey: Buffer;
  private readonly users = new Map<string, UserRecord>();
  private readonly flags = new Map<string, FlagRecord>();
  private readonly settings = new Map<string, string>();
  private readonly blacklists = new Map<string, AccountBlacklist>();
  private readonly grants = new Map<string, Set<string>>();
  private readonly chatTokens = new Map<string, TwitchChatTokenRecord>();
  private readonly userColors = new Map<string, string>();
  private readonly userRoles = new Map<string, ChatRole>();
  private readonly userBadges = new Map<string, ChatBadge[]>();
  private readonly hiddenSkinsSet = new Set<string>();
  private readonly feedbackItems: FeedbackItem[] = [];
  private feedbackCounter = 0;

  constructor(file: string, options?: StoreOptions) {
    this.tokenKey = deriveTokenKey(options?.tokenSecret);
    this.persistPath = !file || file === ':memory:'
      ? null
      : path.resolve(file.endsWith('.json') ? file : `${file}.json`);
    if (this.persistPath) {
      mkdirSync(path.dirname(this.persistPath), { recursive: true });
      this.loadFromDisk();
    }
  }

  private encryptChatToken(userId: string, token: TwitchChatTokenRecord): EncryptedTokenEnvelope {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.tokenKey, iv);
    cipher.setAAD(Buffer.from(`chat-token:${userId}`, 'utf8'));
    const plaintext = JSON.stringify({
      accessToken: token.accessToken,
      refreshToken: token.refreshToken,
      expiresAt: token.expiresAt,
    });
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      v: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('base64url'),
      tag: tag.toString('base64url'),
      data: encrypted.toString('base64url'),
    };
  }

  private decryptChatToken(userId: string, raw: unknown): TwitchChatTokenRecord | null {
    if (
      !isRecord(raw) ||
      raw.v !== 1 ||
      raw.alg !== 'aes-256-gcm' ||
      typeof raw.iv !== 'string' ||
      typeof raw.tag !== 'string' ||
      typeof raw.data !== 'string'
    ) {
      return null;
    }
    try {
      const iv = Buffer.from(raw.iv, 'base64url');
      const tag = Buffer.from(raw.tag, 'base64url');
      const ciphertext = Buffer.from(raw.data, 'base64url');
      if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) return null;
      const decipher = createDecipheriv('aes-256-gcm', this.tokenKey, iv);
      decipher.setAAD(Buffer.from(`chat-token:${userId}`, 'utf8'));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(plaintext) as unknown;
      if (
        !isRecord(parsed) ||
        typeof parsed.accessToken !== 'string' ||
        typeof parsed.refreshToken !== 'string' ||
        typeof parsed.expiresAt !== 'number' ||
        !Number.isFinite(parsed.expiresAt)
      ) {
        return null;
      }
      return {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        expiresAt: parsed.expiresAt,
      };
    } catch {
      return null;
    }
  }

  private loadFromDisk(): void {
    if (!this.persistPath || !existsSync(this.persistPath)) return;
    let prunedUnreadableTokens = false;
    try {
      const raw = JSON.parse(readFileSync(this.persistPath, 'utf8')) as Partial<PersistedStoreState>;
      if (!isRecord(raw)) return;

      if (Array.isArray(raw.users)) {
        for (const u of raw.users) {
          if (!isRecord(u) || typeof u.userId !== 'string' || !u.userId) continue;
          this.users.set(u.userId, {
            userId: u.userId,
            login: typeof u.login === 'string' ? u.login : '',
            displayName: typeof u.displayName === 'string' ? u.displayName : '',
            skin: typeof u.skin === 'string' && u.skin ? u.skin : null,
            lastLogin: typeof u.lastLogin === 'number' && Number.isFinite(u.lastLogin) ? u.lastLogin : 0,
          });
        }
      }

      if (Array.isArray(raw.flags)) {
        for (const f of raw.flags) {
          if (!isRecord(f) || typeof f.userId !== 'string' || !f.userId) continue;
          this.flags.set(f.userId, {
            userId: f.userId,
            login: typeof f.login === 'string' ? f.login : '',
            hidden: Boolean(f.hidden),
            bot: typeof f.bot === 'boolean' ? f.bot : null,
          });
        }
      }

      if (isRecord(raw.settings)) {
        for (const [k, v] of Object.entries(raw.settings)) {
          if (typeof v === 'string') this.settings.set(k, v);
        }
      }

      if (isRecord(raw.grants)) {
        for (const [uid, list] of Object.entries(raw.grants)) {
          if (!Array.isArray(list)) continue;
          const clean = list.filter((s): s is string => typeof s === 'string' && s.length > 0);
          if (clean.length > 0) this.grants.set(uid, new Set(clean));
        }
      }

      if (isRecord(raw.chatTokens)) {
        for (const [uid, tok] of Object.entries(raw.chatTokens)) {
          const decrypted = this.decryptChatToken(uid, tok);
          if (decrypted) {
            this.chatTokens.set(uid, decrypted);
          } else {
            prunedUnreadableTokens = true;
          }
        }
      }

      if (isRecord(raw.userColors)) {
        for (const [uid, col] of Object.entries(raw.userColors)) {
          if (typeof col === 'string' && col) this.userColors.set(uid, col);
        }
      }

      if (isRecord(raw.userRoles)) {
        for (const [uid, role] of Object.entries(raw.userRoles)) {
          if (typeof role === 'string' && VALID_ROLES.has(role as ChatRole)) {
            this.userRoles.set(uid, role as ChatRole);
          }
        }
      }

      if (isRecord(raw.userBadges)) {
        for (const [uid, list] of Object.entries(raw.userBadges)) {
          if (!Array.isArray(list)) continue;
          const badges = list
            .filter((b): b is ChatBadge => isRecord(b) && typeof b.id === 'string' && typeof b.version === 'string')
            .map((b) => ({ id: b.id, version: b.version }));
          if (badges.length > 0) this.userBadges.set(uid, badges);
        }
      }

      if (Array.isArray(raw.hiddenSkins)) {
        for (const s of raw.hiddenSkins) {
          if (typeof s === 'string' && s) this.hiddenSkinsSet.add(s);
        }
      }

      let maxFbNum = typeof raw.feedbackCounter === 'number' && Number.isFinite(raw.feedbackCounter) && raw.feedbackCounter >= 0
        ? Math.floor(raw.feedbackCounter)
        : 0;
      if (Array.isArray(raw.feedbackItems)) {
        for (const item of raw.feedbackItems.slice(0, 200)) {
          if (
            !isRecord(item) ||
            typeof item.id !== 'string' ||
            !item.id ||
            typeof item.userId !== 'string' ||
            typeof item.name !== 'string' ||
            typeof item.text !== 'string' ||
            typeof item.ts !== 'number' ||
            !Number.isFinite(item.ts)
          ) {
            continue;
          }
          const clean: FeedbackItem = {
            id: item.id,
            userId: item.userId,
            login: typeof item.login === 'string' ? item.login : '',
            name: item.name,
            text: item.text,
            ts: item.ts,
          };
          this.feedbackItems.push(clean);
          const m = /^fb(\d+)$/.exec(clean.id);
          if (m) {
            const n = Number(m[1]);
            if (Number.isFinite(n) && n > maxFbNum) maxFbNum = n;
          }
        }
      }
      this.feedbackCounter = maxFbNum;
    } catch (err) {
      console.warn('[store] ошибка чтения сохранённого состояния:', err instanceof Error ? err.message : err);
    }
    if (prunedUnreadableTokens) {
      this.saveToDisk();
    }
  }

  private saveToDisk(): void {
    if (!this.persistPath) return;
    const grants: Record<string, string[]> = {};
    for (const [uid, set] of this.grants) {
      if (set.size > 0) grants[uid] = [...set].sort();
    }
    const userBadges: Record<string, ChatBadge[]> = {};
    for (const [uid, list] of this.userBadges) {
      if (list.length > 0) userBadges[uid] = list;
    }
    const encryptedChatTokens: Record<string, EncryptedTokenEnvelope> = {};
    for (const [uid, tok] of this.chatTokens) {
      encryptedChatTokens[uid] = this.encryptChatToken(uid, tok);
    }
    const payload: PersistedStoreState = {
      version: 1,
      users: [...this.users.values()],
      flags: [...this.flags.values()],
      settings: Object.fromEntries(this.settings),
      grants,
      chatTokens: encryptedChatTokens,
      userColors: Object.fromEntries(this.userColors),
      userRoles: Object.fromEntries(this.userRoles),
      userBadges,
      hiddenSkins: [...this.hiddenSkinsSet].sort(),
      feedbackCounter: this.feedbackCounter,
      feedbackItems: this.feedbackItems,
    };
    const dir = path.dirname(this.persistPath);
    mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.persistPath}.tmp-${process.pid}`;
    try {
      writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(tmpPath, this.persistPath);
    } catch (err) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        /* ignore cleanup error */
      }
      console.warn('[store] ошибка записи состояния:', err instanceof Error ? err.message : err);
    }
  }

  upsertUser(userId: string, login: string, displayName: string, now: number): void {
    const existing = this.users.get(userId);
    if (existing) {
      existing.login = login;
      existing.displayName = displayName;
      existing.lastLogin = now;
    } else {
      this.users.set(userId, { userId, login, displayName, skin: null, lastLogin: now });
    }
    this.saveToDisk();
  }

  /** Создаёт запись пользователя, если её нет (для админских действий над не входившими). */
  ensureUser(userId: string, login: string, displayName: string): void {
    if (!this.users.has(userId)) {
      this.users.set(userId, { userId, login, displayName, skin: null, lastLogin: 0 });
      this.saveToDisk();
    }
  }

  findUserByLogin(login: string): { id: string; login: string; name: string } | null {
    const lower = login.toLowerCase();
    for (const u of this.users.values()) {
      if (u.login === lower) return { id: u.userId, login: u.login, name: u.displayName };
    }
    return null;
  }

  findUserById(userId: string): { id: string; login: string; name: string } | null {
    const u = this.users.get(userId);
    return u ? { id: u.userId, login: u.login, name: u.displayName } : null;
  }

  private touchFlags(userId: string, login: string): { flag: FlagRecord; createdOrUpdatedLogin: boolean } {
    let f = this.flags.get(userId);
    let createdOrUpdatedLogin = false;
    if (!f) {
      f = { userId, login, hidden: false, bot: null };
      this.flags.set(userId, f);
      createdOrUpdatedLogin = true;
    } else if (login !== '' && f.login !== login) {
      f.login = login;
      createdOrUpdatedLogin = true;
    }
    return { flag: f, createdOrUpdatedLogin };
  }

  setHidden(userId: string, login: string, hidden: boolean): void {
    const { flag, createdOrUpdatedLogin } = this.touchFlags(userId, login);
    if (flag.hidden !== hidden || createdOrUpdatedLogin) {
      flag.hidden = hidden;
      this.saveToDisk();
    }
  }

  /** Ручная пометка бота: true/false — поверх конфига, null — снять пометку. */
  setBotOverride(userId: string, login: string, bot: boolean | null): void {
    const { flag, createdOrUpdatedLogin } = this.touchFlags(userId, login);
    if (flag.bot !== bot || createdOrUpdatedLogin) {
      flag.bot = bot;
      this.saveToDisk();
    }
  }

  hiddenUsers(): { id: string; login: string }[] {
    return [...this.flags.values()]
      .filter((f) => f.hidden)
      .sort((a, b) => a.login.localeCompare(b.login))
      .map((f) => ({ id: f.userId, login: f.login }));
  }

  botOverrides(): { id: string; login: string; bot: boolean }[] {
    return [...this.flags.values()]
      .filter((f) => f.bot !== null)
      .sort((a, b) => a.login.localeCompare(b.login))
      .map((f) => ({ id: f.userId, login: f.login, bot: f.bot! }));
  }

  getSkin(userId: string): string | null {
    return this.users.get(userId)?.skin ?? null;
  }

  /** Сохраняет выбор скина (null — сброс). Пользователь должен существовать (вошёл хотя бы раз). */
  setSkin(userId: string, skin: string | null): void {
    const u = this.users.get(userId);
    if (u && u.skin !== skin) {
      u.skin = skin;
      this.saveToDisk();
    }
  }

  grantedSkins(userId: string): string[] {
    return [...(this.grants.get(userId) ?? [])].sort();
  }

  grantSkin(userId: string, skinId: string): void {
    let set = this.grants.get(userId);
    if (!set) {
      set = new Set();
      this.grants.set(userId, set);
    }
    if (!set.has(skinId)) {
      set.add(skinId);
      this.saveToDisk();
    }
  }

  revokeSkin(userId: string, skinId: string): void {
    if (this.grants.get(userId)?.delete(skinId)) {
      this.saveToDisk();
    }
  }

  getSetting(key: string): string | null {
    return this.settings.get(key) ?? null;
  }

  setSetting(key: string, value: string): void {
    if (this.settings.get(key) !== value) {
      this.settings.set(key, value);
      this.saveToDisk();
    }
  }

  getBlacklist(userId: string): AccountBlacklist {
    const cached = this.blacklists.get(userId);
    if (cached) return cached;
    const raw = this.getSetting(`personalBlacklist:${userId}`);
    if (raw === null) return EMPTY_BLACKLIST;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return EMPTY_BLACKLIST;
      const entries: BlacklistEntry[] = [];
      for (const rawEntry of parsed.entries.slice(0, BLACKLIST_LIMIT)) {
        const target = parseBlacklistTarget(rawEntry);
        if (!target || !isRecord(rawEntry)) continue;
        entries.push({
          ...target,
          key: blacklistKey(target),
          addedAt: typeof rawEntry.addedAt === 'number' && Number.isFinite(rawEntry.addedAt) ? rawEntry.addedAt : 0,
        });
      }
      const state = { entries, imported: parsed.imported === true };
      this.blacklists.set(userId, state);
      return state;
    } catch {
      return EMPTY_BLACKLIST;
    }
  }

  isBlacklisted(ownerId: string, target: BlacklistTarget & { login?: string }): boolean {
    return this.getBlacklist(ownerId).entries.some((entry) => matchesBlacklist(entry, target));
  }

  saveBlacklist(userId: string, entries: BlacklistEntry[], imported: boolean): void {
    const state = { entries, imported };
    this.blacklists.set(userId, state);
    this.setSetting(`personalBlacklist:${userId}`, JSON.stringify(state));
  }

  getChatToken(userId: string): TwitchChatTokenRecord | null {
    const tok = this.chatTokens.get(userId);
    return tok ? { ...tok } : null;
  }

  setChatToken(userId: string, token: TwitchChatTokenRecord): void {
    const prev = this.chatTokens.get(userId);
    if (
      prev &&
      prev.accessToken === token.accessToken &&
      prev.refreshToken === token.refreshToken &&
      prev.expiresAt === token.expiresAt
    ) {
      return;
    }
    this.chatTokens.set(userId, { ...token });
    this.saveToDisk();
  }

  deleteChatToken(userId: string): void {
    if (this.chatTokens.delete(userId)) {
      this.saveToDisk();
    }
  }

  getColor(userId: string): string | null {
    return this.userColors.get(userId) ?? null;
  }

  setColor(userId: string, color: string | null): void {
    const prev = this.userColors.get(userId) ?? null;
    if (prev === color) return;
    if (color === null) this.userColors.delete(userId);
    else this.userColors.set(userId, color);
    this.saveToDisk();
  }

  getRole(userId: string): ChatRole | null {
    return this.userRoles.get(userId) ?? null;
  }

  setRole(userId: string, role: ChatRole | null): void {
    const prev = this.userRoles.get(userId) ?? null;
    if (prev === role) return;
    if (role === null) this.userRoles.delete(userId);
    else this.userRoles.set(userId, role);
    this.saveToDisk();
  }

  getBadges(userId: string): ChatBadge[] | null {
    return this.userBadges.get(userId) ?? null;
  }

  setBadges(userId: string, badges: readonly ChatBadge[] | null): void {
    const prev = this.userBadges.get(userId);
    if (badgesEqual(prev, badges)) return;
    if (!badges || badges.length === 0) this.userBadges.delete(userId);
    else this.userBadges.set(userId, badges.map((b) => ({ id: b.id, version: b.version })));
    this.saveToDisk();
  }

  hiddenSkins(): string[] {
    return [...this.hiddenSkinsSet].sort();
  }

  setSkinHidden(skinId: string, hidden: boolean): void {
    const changed = hidden
      ? !this.hiddenSkinsSet.has(skinId) && (this.hiddenSkinsSet.add(skinId), true)
      : this.hiddenSkinsSet.delete(skinId);
    if (changed) this.saveToDisk();
  }

  addFeedback(entry: Omit<FeedbackItem, 'id'>): FeedbackItem {
    const item: FeedbackItem = { id: `fb${++this.feedbackCounter}`, ...entry };
    this.feedbackItems.unshift(item);
    while (this.feedbackItems.length > 200) this.feedbackItems.pop();
    this.saveToDisk();
    return item;
  }

  listFeedback(): FeedbackItem[] {
    return this.feedbackItems.map((item) => ({ ...item }));
  }

  deleteFeedback(id: string): boolean {
    const idx = this.feedbackItems.findIndex((item) => item.id === id);
    if (idx < 0) return false;
    this.feedbackItems.splice(idx, 1);
    this.saveToDisk();
    return true;
  }

  clearFeedback(): void {
    if (this.feedbackItems.length === 0) return;
    this.feedbackItems.length = 0;
    this.saveToDisk();
  }

  close(): void {
    this.saveToDisk();
  }
}
