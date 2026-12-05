import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PROTOCOL_VERSION, validateLocation, type Location } from '@chatscene/shared';
import { loadConfig, loadSecrets } from './config.js';
import { createAuthHandler } from './auth/http.js';
import { ClientHandler } from './net/clientHandler.js';
import { HelixClient } from './auth/helix.js';
import { Store } from './store/store.js';
import { SceneServer } from './net/wsServer.js';
import { startChatReader } from './net/twitch.js';
import { ThirdPartyEmotes } from './emotes/providers.js';
import { createBucket, tryConsume, type Bucket } from './sim/ratelimit.js';
import { World } from './sim/world.js';

function loadLocation(dir: string, id: string): Location {
  if (!/^[a-z0-9_-]+$/i.test(id)) throw new Error(`Недопустимый id локации: ${id}`);
  const loc = JSON.parse(readFileSync(path.join(dir, `${id}.json`), 'utf8')) as Location;
  const errors = validateLocation(loc);
  if (errors.length > 0) throw new Error(`Локация ${id} некорректна:\n  ${errors.join('\n  ')}`);
  return loc;
}

async function main(): Promise<void> {
  const config = loadConfig(process.env.CONFIG_PATH ?? 'config.yaml');
  const locationsDir = process.env.LOCATIONS_DIR ?? path.resolve('shared/locations');
  const locationIds = [...new Set([config.location, ...(config.locations ?? [])])];
  const locations = new Map(locationIds.map((id) => [id, loadLocation(locationsDir, id)] as const));
  if (config.allowed_origins.length === 0) {
    console.warn('[warn] allowed_origins пуст: все WebSocket-подключения будут отклонены');
  }

  const secrets = loadSecrets();
  const store = new Store(config.db_path);
  const catalog = {
    defaults: config.skins.default,
    selectable: config.skins.selectable ?? config.skins.default,
    private: config.skins.private,
    bot: config.skins.bot,
  };
  const authEnabled = Boolean(secrets.twitchClientId && secrets.twitchClientSecret && secrets.sessionSecret && config.public_url);
  if (!authEnabled) console.warn('[warn] вход через Twitch отключён: нужны TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, SESSION_SECRET и public_url');

  // Текущая локация: выбор админа (хранится в SQLite) либо `location` из конфига.
  const savedLocation = store.getSetting('location');
  const location = locations.get(savedLocation ?? '') ?? locations.get(config.location)!;

  const thirdParty = new ThirdPartyEmotes({ seventv: config.emotes.seventv, bttv: config.emotes.bttv });
  void thirdParty.refresh();
  const refreshTimer = setInterval(() => void thirdParty.refresh(), config.emotes.refresh_min * 60_000);

  const world = new World({
    wordEmotes: () => thirdParty.words,
    skinLookup: (id) => store.getSkin(id),
    location,
    humanSkins: config.skins.default,
    botSkin: config.skins.bot,
    botLogins: new Set(config.bots.map((b) => b.toLowerCase())),
    presenceTtlMs: config.presence_ttl_min * 60_000,
    maxCharacters: config.max_characters,
    maxGroupSize: config.max_group_size,
    tagLinkTtlMs: config.tag_link_ttl_sec * 1000,
    groupRebalanceMs: config.group_rebalance_sec * 1000,
    walkSpeed: config.walk_speed,
    bubbleMaxChars: config.bubble_max_chars,
    bubble: config.bubble_duration,
    rng: Math.random,
  });

  const helix = new HelixClient(secrets.twitchClientId ?? '', secrets.twitchClientSecret ?? '');
  const tickMs = Math.round(1000 / config.tick_hz);
  const handler = new ClientHandler({
    store,
    catalog,
    adminIds: new Set(config.admin_ids),
    sessionSecret: authEnabled ? secrets.sessionSecret : undefined,
    applySkin: (id, skin) => world.setSkin(id, skin),
    scene: {
      find: (t) => world.find(t),
      setHidden: (id, h) => world.setHidden(id, h),
      kick: (id) => world.kick(id),
      setBot: (id, b) => world.setBotOverride(id, b),
    },
    locations: {
      ids: locationIds,
      current: () => world.locationId,
      switchTo: (id) => {
        world.setLocation(locations.get(id)!);
        store.setSetting('location', id);
        server.broadcast({ type: 'hello', protocol: PROTOCOL_VERSION, location: id, tickMs });
      },
    },
    ...(authEnabled
      ? { resolveLogin: async (login: string) => helix.byLogin(login) }
      : {}),
  });
  // Восстанавливаем скрытых и ручные пометки ботов.
  for (const u of store.hiddenUsers()) world.setHidden(u.id, true);
  for (const b of store.botOverrides()) world.setBotOverride(b.id, b.bot);
  const httpHandler = authEnabled
    ? createAuthHandler({
        clientId: secrets.twitchClientId!,
        clientSecret: secrets.twitchClientSecret!,
        sessionSecret: secrets.sessionSecret!,
        publicUrl: config.public_url!.replace(/\/$/, ''),
        allowedOrigins: config.allowed_origins,
        sessionTtlMs: config.session_ttl_days * 86_400_000,
      })
    : undefined;

  const server = new SceneServer({
    allowedOrigins: config.allowed_origins,
    trustProxy: config.trust_proxy,
    connectionsPerIp: config.limits.connections_per_ip,
    connectsPerMinPerIp: config.limits.connects_per_min_per_ip,
    hello: () => ({ type: 'hello', protocol: PROTOCOL_VERSION, location: world.locationId, tickMs }),
    ...(httpHandler ? { httpHandler } : {}),
    onClientMessage: (conn, msg) => {
      void Promise.resolve(handler.handle(conn, msg)).catch((err: unknown) => console.error('[handler]', err));
    },
    currentSnapshot: () => ({ type: 'snapshot', t: Date.now(), characters: world.snapshot() }),
  });
  server.listen(config.port);

  // Ограничение частоты сообщений одного пользователя, попадающих в симуляцию.
  const userBuckets = new Map<string, Bucket>();
  const stopChat = await startChatReader(config.channel, (m) => {
    const now = Date.now();
    let b = userBuckets.get(m.userId);
    if (!b) {
      b = createBucket(config.limits.user_msgs_per_10s, config.limits.user_msgs_per_10s / 10, now);
      userBuckets.set(m.userId, b);
    }
    if (!tryConsume(b, now)) return;
    if (m.channelId) void thirdParty.setChannelId(m.channelId);
    world.onChat({ ...m, now });
  }, config.emotes.twitch);

  const timer = setInterval(() => {
    const now = Date.now();
    world.tick(now);
    server.broadcast({ type: 'snapshot', t: now, characters: world.snapshot() });
  }, tickMs);

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [id, b] of userBuckets) if (now - b.last > 120_000) userBuckets.delete(id);
  }, 60_000);

  const shutdown = (): void => {
    clearInterval(timer);
    clearInterval(cleanup);
    clearInterval(refreshTimer);
    stopChat();
    store.close();
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
