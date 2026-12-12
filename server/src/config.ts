import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';

/** Схема config.yaml. Секреты сюда не попадают — только через переменные окружения. */
const ConfigSchema = z.object({
  channel: z.string().min(1).transform((s) => s.replace(/^#/, '').toLowerCase()),
  /** Локация по умолчанию (если админ не выбрал другую). */
  location: z.string().default('town'),
  /** Доступные локации (id файлов в shared/locations); по умолчанию — только `location`. */
  locations: z.array(z.string()).optional(),
  port: z.number().int().default(3000),
  /** Доверять X-Forwarded-For (за обратным прокси / туннелем). */
  trust_proxy: z.boolean().default(false),
  /** Публичный https-адрес сервера (для redirect_uri Twitch: <public_url>/auth/callback). */
  public_url: z.string().url().optional(),
  /** Файл SQLite. */
  db_path: z.string().default('data/chatscene.db'),
  session_ttl_days: z.number().positive().default(30),
  tick_hz: z.number().positive().default(5),
  walk_speed: z.number().positive().default(70),
  presence_ttl_min: z.number().positive().default(10),
  bubble_max_chars: z.number().int().nonnegative().default(0),
  bubble_duration: z
    .object({
      base_sec: z.number().positive().default(2.5),
      per_char_ms: z.number().nonnegative().default(55),
      max_sec: z.number().positive().default(24),
    })
    .default({}),
  max_characters: z.number().int().positive().default(60),
  tag_link_ttl_sec: z.number().positive().default(120),
  max_group_size: z.number().int().min(2).default(8),
  group_rebalance_sec: z.number().nonnegative().default(4),
  bots: z.array(z.string()).default([]),
  admin_ids: z.array(z.string()).default([]),
  allowed_origins: z.array(z.string()).default([]),
  skins: z
    .object({
      default: z.array(z.string()).min(1).default(['person1', 'person2', 'person3', 'person4']),
      bot: z.string().default('robot'),
      /** Скины, которые может выбрать любой вошедший пользователь (по умолчанию — как `default`). */
      selectable: z.array(z.string()).optional(),
      /** Закрытые скины: только админам и тем, кому выдан доступ. */
      private: z.array(z.string()).default([]),
    })
    .default({}),
  emotes: z
    .object({
      twitch: z.boolean().default(true),
      seventv: z.boolean().default(false),
      bttv: z.boolean().default(false),
      refresh_min: z.number().positive().default(30),
    })
    .default({}),
  limits: z
    .object({
      connections_per_ip: z.number().int().positive().default(5),
      connects_per_min_per_ip: z.number().int().positive().default(20),
      /** Сообщений чата от одного пользователя за 10 с, принимаемых в симуляцию. */
      user_msgs_per_10s: z.number().int().positive().default(6),
    })
    .default({}),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Секреты — только из окружения. На этапе 1 не требуются. */
export interface Secrets {
  twitchClientId: string | undefined;
  twitchClientSecret: string | undefined;
  sessionSecret: string | undefined;
  tokenEncryptionKey: string | undefined;
}

export function loadSecrets(env: NodeJS.ProcessEnv = process.env): Secrets {
  return {
    twitchClientId: env.TWITCH_CLIENT_ID,
    twitchClientSecret: env.TWITCH_CLIENT_SECRET,
    sessionSecret: env.SESSION_SECRET,
    tokenEncryptionKey: env.TOKEN_ENCRYPTION_KEY?.trim() || undefined,
  };
}

export function parseConfig(yamlText: string, env: NodeJS.ProcessEnv = process.env): Config {
  const raw = (parse(yamlText) ?? {}) as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...raw };
  if (env.TWITCH_CHANNEL?.trim()) merged.channel = env.TWITCH_CHANNEL.trim();
  if (env.PUBLIC_URL?.trim()) merged.public_url = env.PUBLIC_URL.trim().replace(/\/$/, '');
  if (env.TRUST_PROXY === 'true' || env.TRUST_PROXY === '1') merged.trust_proxy = true;
  if (env.ADMIN_IDS?.trim()) {
    merged.admin_ids = env.ADMIN_IDS.split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (env.DB_PATH?.trim()) merged.db_path = env.DB_PATH.trim();
  if (env.ALLOWED_ORIGINS?.trim()) {
    merged.allowed_origins = env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  }
  const result = ConfigSchema.safeParse(merged);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join('.') || '(корень)'}: ${i.message}`).join('\n');
    throw new Error(`Ошибка в config.yaml:\n${issues}`);
  }
  return result.data;
}

export function loadConfig(path: string, env: NodeJS.ProcessEnv = process.env): Config {
  const candidates = path === 'config.yaml' ? [path, 'server/config.yaml', 'server/config.example.yaml'] : [path];
  let text: string | undefined;
  for (const candidate of candidates) {
    try {
      text = readFileSync(candidate, 'utf8');
      if (candidate !== path) {
        console.warn(`[config] Использую ${candidate} (файл ${path} не найден)`);
      }
      break;
    } catch {
      /* try next candidate */
    }
  }
  if (text === undefined) {
    throw new Error(`Не найден конфиг ${path}. Скопируйте config.example.yaml в config.yaml.`);
  }
  return parseConfig(text, env);
}
