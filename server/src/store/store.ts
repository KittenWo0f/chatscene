import type { ChatBadge, ChatRole, FeedbackItem } from '@chatscene/shared';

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

/** MOCKED — in-memory Store replacing better-sqlite3 (data is lost on container sleep). */
export class Store {
  private readonly users = new Map<string, UserRecord>();
  private readonly flags = new Map<string, FlagRecord>();
  private readonly settings = new Map<string, string>();
  private readonly grants = new Map<string, Set<string>>();
  private readonly chatTokens = new Map<string, TwitchChatTokenRecord>();
  private readonly userColors = new Map<string, string>();
  private readonly userRoles = new Map<string, ChatRole>();
  private readonly userBadges = new Map<string, ChatBadge[]>();
  private readonly hiddenSkinsSet = new Set<string>();
  private readonly feedbackItems: FeedbackItem[] = [];
  private feedbackCounter = 0;

  constructor(file: string) {
    if (file !== ':memory:') {
      console.warn('[AI Studio] SQLite mocked in-memory (better-sqlite3 stripped) — data will not persist across restarts');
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
  }

  /** Создаёт запись пользователя, если её нет (для админских действий над не входившими). */
  ensureUser(userId: string, login: string, displayName: string): void {
    if (!this.users.has(userId)) {
      this.users.set(userId, { userId, login, displayName, skin: null, lastLogin: 0 });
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

  private touchFlags(userId: string, login: string): FlagRecord {
    let f = this.flags.get(userId);
    if (!f) {
      f = { userId, login, hidden: false, bot: null };
      this.flags.set(userId, f);
    } else if (login !== '') {
      f.login = login;
    }
    return f;
  }

  setHidden(userId: string, login: string, hidden: boolean): void {
    const f = this.touchFlags(userId, login);
    f.hidden = hidden;
  }

  /** Ручная пометка бота: true/false — поверх конфига, null — снять пометку. */
  setBotOverride(userId: string, login: string, bot: boolean | null): void {
    const f = this.touchFlags(userId, login);
    f.bot = bot;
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
    if (u) u.skin = skin;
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
    set.add(skinId);
  }

  revokeSkin(userId: string, skinId: string): void {
    this.grants.get(userId)?.delete(skinId);
  }

  getSetting(key: string): string | null {
    return this.settings.get(key) ?? null;
  }

  setSetting(key: string, value: string): void {
    this.settings.set(key, value);
  }

  getChatToken(userId: string): TwitchChatTokenRecord | null {
    return this.chatTokens.get(userId) ?? null;
  }

  setChatToken(userId: string, token: TwitchChatTokenRecord): void {
    this.chatTokens.set(userId, token);
  }

  deleteChatToken(userId: string): void {
    this.chatTokens.delete(userId);
  }

  getColor(userId: string): string | null {
    return this.userColors.get(userId) ?? null;
  }

  setColor(userId: string, color: string | null): void {
    if (color === null) this.userColors.delete(userId);
    else this.userColors.set(userId, color);
  }

  getRole(userId: string): ChatRole | null {
    return this.userRoles.get(userId) ?? null;
  }

  setRole(userId: string, role: ChatRole | null): void {
    if (role === null) this.userRoles.delete(userId);
    else this.userRoles.set(userId, role);
  }

  getBadges(userId: string): ChatBadge[] | null {
    return this.userBadges.get(userId) ?? null;
  }

  setBadges(userId: string, badges: readonly ChatBadge[] | null): void {
    if (!badges || badges.length === 0) this.userBadges.delete(userId);
    else this.userBadges.set(userId, badges.map((b) => ({ id: b.id, version: b.version })));
  }

  hiddenSkins(): string[] {
    return [...this.hiddenSkinsSet].sort();
  }

  setSkinHidden(skinId: string, hidden: boolean): void {
    if (hidden) this.hiddenSkinsSet.add(skinId);
    else this.hiddenSkinsSet.delete(skinId);
  }

  addFeedback(entry: Omit<FeedbackItem, 'id'>): FeedbackItem {
    const item: FeedbackItem = { id: `fb${++this.feedbackCounter}`, ...entry };
    this.feedbackItems.unshift(item);
    while (this.feedbackItems.length > 200) this.feedbackItems.pop();
    return item;
  }

  listFeedback(): FeedbackItem[] {
    return this.feedbackItems.map((item) => ({ ...item }));
  }

  deleteFeedback(id: string): boolean {
    const idx = this.feedbackItems.findIndex((item) => item.id === id);
    if (idx < 0) return false;
    this.feedbackItems.splice(idx, 1);
    return true;
  }

  clearFeedback(): void {
    this.feedbackItems.length = 0;
  }

  close(): void {
    // no-op for in-memory store
  }
}
