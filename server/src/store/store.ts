import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

/** Хранилище на SQLite: выбранные скины и права на закрытые скины (ключ — Twitch user id). */
export class Store {
  private readonly db: Database.Database;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        user_id TEXT PRIMARY KEY,
        login TEXT NOT NULL,
        display_name TEXT NOT NULL,
        skin TEXT,
        last_login INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_flags (
        user_id TEXT PRIMARY KEY,
        login TEXT NOT NULL DEFAULT '',
        hidden INTEGER NOT NULL DEFAULT 0,
        bot INTEGER
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS skin_grants (
        user_id TEXT NOT NULL,
        skin_id TEXT NOT NULL,
        PRIMARY KEY (user_id, skin_id)
      );
    `);
  }

  upsertUser(userId: string, login: string, displayName: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO users (user_id, login, display_name, last_login) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET login = excluded.login, display_name = excluded.display_name, last_login = excluded.last_login`,
      )
      .run(userId, login, displayName, now);
  }

  /** Создаёт запись пользователя, если её нет (для админских действий над не входившими). */
  ensureUser(userId: string, login: string, displayName: string): void {
    this.db.prepare('INSERT OR IGNORE INTO users (user_id, login, display_name, last_login) VALUES (?, ?, ?, 0)').run(userId, login, displayName);
  }

  findUserByLogin(login: string): { id: string; login: string; name: string } | null {
    const r = this.db.prepare('SELECT user_id, login, display_name FROM users WHERE login = ?').get(login.toLowerCase()) as
      | { user_id: string; login: string; display_name: string }
      | undefined;
    return r ? { id: r.user_id, login: r.login, name: r.display_name } : null;
  }

  findUserById(userId: string): { id: string; login: string; name: string } | null {
    const r = this.db.prepare('SELECT user_id, login, display_name FROM users WHERE user_id = ?').get(userId) as
      | { user_id: string; login: string; display_name: string }
      | undefined;
    return r ? { id: r.user_id, login: r.login, name: r.display_name } : null;
  }

  private touchFlags(userId: string, login: string): void {
    this.db
      .prepare(`INSERT INTO user_flags (user_id, login) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET login = CASE WHEN excluded.login <> '' THEN excluded.login ELSE login END`)
      .run(userId, login);
  }

  setHidden(userId: string, login: string, hidden: boolean): void {
    this.touchFlags(userId, login);
    this.db.prepare('UPDATE user_flags SET hidden = ? WHERE user_id = ?').run(hidden ? 1 : 0, userId);
  }

  /** Ручная пометка бота: true/false — поверх конфига, null — снять пометку. */
  setBotOverride(userId: string, login: string, bot: boolean | null): void {
    this.touchFlags(userId, login);
    this.db.prepare('UPDATE user_flags SET bot = ? WHERE user_id = ?').run(bot === null ? null : bot ? 1 : 0, userId);
  }

  hiddenUsers(): { id: string; login: string }[] {
    const rows = this.db.prepare('SELECT user_id, login FROM user_flags WHERE hidden = 1 ORDER BY login').all() as { user_id: string; login: string }[];
    return rows.map((r) => ({ id: r.user_id, login: r.login }));
  }

  botOverrides(): { id: string; login: string; bot: boolean }[] {
    const rows = this.db.prepare('SELECT user_id, login, bot FROM user_flags WHERE bot IS NOT NULL ORDER BY login').all() as {
      user_id: string;
      login: string;
      bot: number;
    }[];
    return rows.map((r) => ({ id: r.user_id, login: r.login, bot: r.bot === 1 }));
  }

  getSkin(userId: string): string | null {
    const row = this.db.prepare('SELECT skin FROM users WHERE user_id = ?').get(userId) as { skin: string | null } | undefined;
    return row?.skin ?? null;
  }

  /** Сохраняет выбор скина (null — сброс). Пользователь должен существовать (вошёл хотя бы раз). */
  setSkin(userId: string, skin: string | null): void {
    this.db.prepare('UPDATE users SET skin = ? WHERE user_id = ?').run(skin, userId);
  }

  grantedSkins(userId: string): string[] {
    const rows = this.db.prepare('SELECT skin_id FROM skin_grants WHERE user_id = ? ORDER BY skin_id').all(userId) as { skin_id: string }[];
    return rows.map((r) => r.skin_id);
  }

  grantSkin(userId: string, skinId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO skin_grants (user_id, skin_id) VALUES (?, ?)').run(userId, skinId);
  }

  revokeSkin(userId: string, skinId: string): void {
    this.db.prepare('DELETE FROM skin_grants WHERE user_id = ? AND skin_id = ?').run(userId, skinId);
  }

  getSetting(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  close(): void {
    this.db.close();
  }
}
