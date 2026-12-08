import { existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { PERSONAL_SKINS, PROTOCOL_VERSION, validateLocation, type BadgeCatalogEntry, type ChatHistoryItem, type EmoteCatalogItem, type Location } from '@chatscene/shared';
import { loadConfig, loadSecrets } from './config.js';
import { createAuthHandler } from './auth/http.js';
import { refreshTwitchToken, sendTwitchChatMessage } from './auth/twitch.js';
import { ClientHandler } from './net/clientHandler.js';
import { HelixClient } from './auth/helix.js';
import { Store } from './store/store.js';
import { SceneServer } from './net/wsServer.js';
import { startChatReader } from './net/twitch.js';
import { createEmoteProxyHandler } from './emotes/http.js';
import { ThirdPartyEmotes } from './emotes/providers.js';
import { createImageCheckHandler } from './preview/imageCheck.js';
import { createTelegramMetaHandler, createTweetMetaHandler } from './preview/social.js';
import { createYouTubeMetaHandler } from './preview/youtube.js';
import { createBucket, tryConsume, type Bucket } from './sim/ratelimit.js';
import { World } from './sim/world.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function createStaticHandler(distDir: string): (req: IncomingMessage, res: ServerResponse) => boolean {
  const root = path.resolve(distDir);
  if (!existsSync(root)) return () => false;
  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const rawPath = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (rawPath === '/healthz') return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      res.writeHead(400).end();
      return true;
    }
    const rel = decoded.replace(/^\/+/, '');
    let target = path.resolve(root, rel || 'index.html');
    if (target !== root && !target.startsWith(root + path.sep)) {
      res.writeHead(403).end();
      return true;
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      const indexFile = path.join(root, 'index.html');
      if (!existsSync(indexFile)) return false;
      target = indexFile;
    }
    const ext = path.extname(target).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const body = readFileSync(target);
    res.writeHead(200, { 'content-type': contentType, 'content-length': body.length });
    if (req.method === 'HEAD') res.end();
    else res.end(body);
    return true;
  };
}

function loadLocation(dir: string, id: string): Location {
  if (!/^[a-z0-9_-]+$/i.test(id)) throw new Error(`Недопустимый id локации: ${id}`);
  const loc = JSON.parse(readFileSync(path.join(dir, `${id}.json`), 'utf8')) as Location;
  const errors = validateLocation(loc);
  if (errors.length > 0) throw new Error(`Локация ${id} некорректна:\n  ${errors.join('\n  ')}`);
  return loc;
}

async function main(): Promise<void> {
  const config = loadConfig(process.env.CONFIG_PATH ?? 'config.yaml');
  if (config.channel === 'your_channel') {
    console.warn('[config] Укажите логин вашего канала Twitch в channel (config.yaml) или TWITCH_CHANNEL — сейчас используется заглушка your_channel');
  }
  const locationsDir = process.env.LOCATIONS_DIR ?? path.resolve('shared/locations');
  const locationIds = [...new Set([config.location, ...(config.locations ?? [])])];
  const locations = new Map(locationIds.map((id) => [id, loadLocation(locationsDir, id)] as const));
  if (config.allowed_origins.length === 0) {
    console.warn('[warn] allowed_origins пуст: будут разрешены только same-origin подключения');
  }

  const secrets = loadSecrets();
  const store = new Store(config.db_path);
  const personalSkinIds = [...new Set(Object.values(PERSONAL_SKINS))];
  const catalog = {
    defaults: config.skins.default,
    selectable: [...new Set([...(config.skins.selectable ?? config.skins.default), ...personalSkinIds])],
    private: config.skins.private,
    bot: config.skins.bot,
  };
  const helixEnabled = Boolean(secrets.twitchClientId && secrets.twitchClientSecret);
  const authEnabled = Boolean(helixEnabled && secrets.sessionSecret && config.public_url);
  if (!authEnabled) console.warn('[warn] вход через Twitch отключён: нужны TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, SESSION_SECRET и public_url');

  // Текущая локация: выбор админа (хранится в SQLite) либо `location` из конфига.
  const savedLocation = store.getSetting('location');
  const location = locations.get(savedLocation ?? '') ?? locations.get(config.location)!;

  const chatHistory: ChatHistoryItem[] = [];
  const MAX_CHAT_HISTORY = 100;
  let server: SceneServer | null = null;
  let twitchEmotes: EmoteCatalogItem[] = [];
  let twitchBadges: BadgeCatalogEntry[] = [];

  const buildEmoteCatalog = (): EmoteCatalogItem[] => {
    const map = new Map<string, EmoteCatalogItem>();
    for (const [name, url] of thirdParty.words) {
      const source: EmoteCatalogItem['source'] = url.includes('cdn.7tv.app') ? '7tv' : url.includes('cdn.betterttv.net') ? 'bttv' : undefined;
      map.set(name, source ? { name, url, source } : { name, url });
    }
    for (const e of twitchEmotes) {
      if (!map.has(e.name)) map.set(e.name, e);
    }
    return [...map.values()].slice(0, 1200);
  };

  const broadcastEmoteCatalog = (): void => {
    server?.broadcast({ type: 'emoteCatalog', emotes: buildEmoteCatalog() });
  };

  const thirdParty = new ThirdPartyEmotes({
    seventv: config.emotes.seventv,
    bttv: config.emotes.bttv,
    onUpdate: broadcastEmoteCatalog,
  });
  void thirdParty.refresh();
  const refreshTimer = setInterval(() => void thirdParty.refresh(), config.emotes.refresh_min * 60_000);

  const world = new World({
    wordEmotes: () => thirdParty.words,
    skinLookup: (id) => store.getSkin(id),
    colorLookup: (id) => store.getColor(id),
    roleLookup: (id) => store.getRole(id),
    badgesLookup: (id) => store.getBadges(id),
    broadcasterLogin: config.channel,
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
    bubbleMaxChars: 0,
    bubble: { ...config.bubble_duration, max_sec: Math.max(config.bubble_duration.max_sec, 24) },
    rng: Math.random,
    onChatMessage: (entry) => {
      chatHistory.push(entry);
      while (chatHistory.length > MAX_CHAT_HISTORY) chatHistory.shift();
      server?.broadcast({ type: 'chatMessage', message: entry });
    },
  });

  const helix = new HelixClient(secrets.twitchClientId ?? '', secrets.twitchClientSecret ?? '');
  let broadcasterId: string | null = null;
  let twitchEmotesChannelId: string | null = null;
  let twitchBadgesChannelId: string | null = null;
  const refreshTwitchEmotes = async (channelId?: string | null): Promise<void> => {
    if (!helixEnabled || !config.emotes.twitch) return;
    if (channelId && twitchEmotesChannelId === channelId) return;
    if (!channelId && twitchEmotes.length > 0) return;
    try {
      const list = await helix.getChatEmotes(channelId);
      if (channelId) twitchEmotesChannelId = channelId;
      if (list.length > 0) {
        twitchEmotes = list.map((e) => ({ name: e.name, url: e.url, source: 'twitch' as const }));
        broadcastEmoteCatalog();
      }
    } catch {
      /* ignore Helix emote fetch error */
    }
  };
  const refreshTwitchBadges = async (channelId?: string | null): Promise<void> => {
    if (!helixEnabled) return;
    if (channelId && twitchBadgesChannelId === channelId) return;
    if (!channelId && twitchBadges.length > 0) return;
    try {
      const list = await helix.getChatBadges(channelId);
      if (channelId) twitchBadgesChannelId = channelId;
      if (list.length > 0) {
        twitchBadges = list;
        server?.broadcast({ type: 'badgeCatalog', badges: twitchBadges });
      }
    } catch {
      /* ignore Helix badge fetch error */
    }
  };
  if (helixEnabled) {
    void refreshTwitchEmotes(null);
    void refreshTwitchBadges(null);
    void helix
      .byLogin(config.channel)
      .then(async (u) => {
        if (!u) return;
        broadcasterId = u.id;
        await Promise.all([refreshTwitchEmotes(u.id), refreshTwitchBadges(u.id)]);
        if (thirdParty.enabled) await thirdParty.setChannelId(u.id);
      })
      .catch(() => undefined);
  }

  const pendingSiteMsgs = new Map<string, ReturnType<typeof setTimeout>>();

  const tickMs = Math.round(1000 / config.tick_hz);
  const handler = new ClientHandler({
    store,
    catalog,
    adminIds: new Set(config.admin_ids),
    sessionSecret: authEnabled ? secrets.sessionSecret : undefined,
    applySkin: (id, skin) => world.setSkin(id, skin),
    onAuthenticated: (uid) => {
      if (!helixEnabled || store.getColor(uid)) return;
      void helix
        .getUserColor(uid)
        .then((col) => {
          if (!col) return;
          store.setColor(uid, col);
          world.setColor(uid, col);
        })
        .catch(() => undefined);
    },
    move: (user, x, y) => world.moveCharacter({ userId: user.userId, login: user.login, displayName: user.name, x, y, now: Date.now() }),
    moveDirection: (user, x, y) => world.moveCharacterInDirection({
      userId: user.userId, login: user.login, displayName: user.name, x, y, now: Date.now(),
    }),
    throwSnowball: (user, x, y) => world.throwSnowball({ userId: user.userId, login: user.login, displayName: user.name, x, y, now: Date.now() }),
    playAnim: (user, anim) => world.playAnimation({ userId: user.userId, login: user.login, displayName: user.name, anim, now: Date.now() }),
    chatMsgsPer10s: config.limits.user_msgs_per_10s,
    ...(authEnabled
      ? {
          sendChat: async (user, text, reply) => {
            let tok = store.getChatToken(user.userId);
            if (!tok) return { ok: false, error: 'Отправка в чат не подключена', revoked: true };
            if (!broadcasterId) {
              try {
                const b = await helix.byLogin(config.channel);
                if (b) broadcasterId = b.id;
              } catch {
                /* ignore */
              }
            }
            if (!broadcasterId) return { ok: false, error: 'Не удалось определить ID канала Twitch' };

            const tryRefresh = async (): Promise<typeof tok> => {
              if (!tok?.refreshToken) return null;
              const next = await refreshTwitchToken(secrets.twitchClientId!, secrets.twitchClientSecret!, tok.refreshToken);
              if (next) store.setChatToken(user.userId, next);
              return next;
            };

            if (tok.expiresAt <= Date.now() + 30_000) {
              const refreshed = await tryRefresh();
              if (!refreshed) return { ok: false, error: 'Сессия чата Twitch истекла — войдите заново', revoked: true };
              tok = refreshed;
            }

            const parentMessageId = reply?.twitchId;
            const outboundText =
              !parentMessageId && reply?.name && !text.trimStart().toLowerCase().startsWith(`@${reply.name.toLowerCase()}`)
                ? `@${reply.name} ${text}`.slice(0, 500)
                : text;

            let out = await sendTwitchChatMessage({
              clientId: secrets.twitchClientId!,
              accessToken: tok.accessToken,
              broadcasterId,
              senderId: user.userId,
              message: outboundText,
              ...(parentMessageId ? { replyParentMessageId: parentMessageId } : {}),
            });
            if (out.status === 'unauthorized') {
              const refreshed = await tryRefresh();
              if (!refreshed) return { ok: false, error: 'Нет прав на чат Twitch — разрешите доступ при входе', revoked: true };
              tok = refreshed;
              out = await sendTwitchChatMessage({
                clientId: secrets.twitchClientId!,
                accessToken: tok.accessToken,
                broadcasterId,
                senderId: user.userId,
                message: outboundText,
                ...(parentMessageId ? { replyParentMessageId: parentMessageId } : {}),
              });
              if (out.status === 'unauthorized') {
                return { ok: false, error: 'Доступ к чату Twitch отозван — войдите заново', revoked: true };
              }
            }
            if (out.status === 'rejected') return { ok: false, error: out.reason };

            const emitLocal = (messageId?: string): void => {
              world.onChat({
                ...(messageId ? { messageId } : {}),
                userId: user.userId,
                login: user.login,
                displayName: user.name,
                text: outboundText,
                ...(reply
                  ? {
                      replyToId: reply.twitchId ?? reply.id ?? null,
                      replyToLogin: reply.name,
                      replyToName: reply.name,
                      replyToText: reply.text ?? null,
                    }
                  : {}),
                now: Date.now(),
              });
            };

            if (out.messageId) {
              const msgId = out.messageId;
              if (!chatHistory.some((entry) => entry.twitchId === msgId)) {
                const fallback = setTimeout(() => {
                  pendingSiteMsgs.delete(msgId);
                  emitLocal(msgId);
                }, 3000);
                pendingSiteMsgs.set(msgId, fallback);
              }
            } else {
              emitLocal();
            }
            return { ok: true };
          },
        }
      : {}),
    scene: {
      find: (t) => world.find(t),
      setHidden: (id, h) => {
        world.setHidden(id, h);
        if (h) {
          for (let i = chatHistory.length - 1; i >= 0; i--) {
            if (chatHistory[i]!.userId === id) chatHistory.splice(i, 1);
          }
        }
      },
      kick: (id) => world.kick(id),
      setBot: (id, b) => world.setBotOverride(id, b),
    },
    locations: {
      ids: locationIds,
      current: () => world.locationId,
      switchTo: (id) => {
        world.setLocation(locations.get(id)!);
        store.setSetting('location', id);
        server?.broadcast({ type: 'hello', protocol: PROTOCOL_VERSION, location: id, tickMs });
      },
    },
    ...(helixEnabled
      ? { resolveLogin: async (login: string) => helix.byLogin(login) }
      : {}),
  });
  // Восстанавливаем скрытых и ручные пометки ботов.
  for (const u of store.hiddenUsers()) world.setHidden(u.id, true);
  for (const b of store.botOverrides()) world.setBotOverride(b.id, b.bot);
  const publicOrigin = config.public_url ? new URL(config.public_url).origin : null;
  const authAllowedOrigins =
    publicOrigin && !config.allowed_origins.includes(publicOrigin)
      ? [...config.allowed_origins, publicOrigin]
      : config.allowed_origins;
  const authHandler = authEnabled
    ? createAuthHandler({
        clientId: secrets.twitchClientId!,
        clientSecret: secrets.twitchClientSecret!,
        sessionSecret: secrets.sessionSecret!,
        publicUrl: config.public_url!.replace(/\/$/, ''),
        allowedOrigins: authAllowedOrigins,
        sessionTtlMs: config.session_ttl_days * 86_400_000,
        onLogin: (u, chatRequested) => {
          if (chatRequested && u.chatToken) store.setChatToken(u.id, u.chatToken);
          else store.deleteChatToken(u.id);
        },
      })
    : undefined;
  const emoteProxyHandler = createEmoteProxyHandler();
  const imageCheckHandler = createImageCheckHandler();
  const youtubeMetaHandler = createYouTubeMetaHandler();
  const tweetMetaHandler = createTweetMetaHandler();
  const telegramMetaHandler = createTelegramMetaHandler();
  const staticHandler = createStaticHandler(process.env.CLIENT_DIST_DIR ?? 'client/dist');
  const httpHandler = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (authHandler?.(req, res)) return true;
    if (emoteProxyHandler(req, res)) return true;
    if (imageCheckHandler(req, res)) return true;
    if (youtubeMetaHandler(req, res)) return true;
    if (tweetMetaHandler(req, res)) return true;
    if (telegramMetaHandler(req, res)) return true;
    return staticHandler(req, res);
  };

  server = new SceneServer({
    allowedOrigins: config.allowed_origins,
    allowSameOrigin: true,
    trustProxy: config.trust_proxy,
    connectionsPerIp: config.limits.connections_per_ip,
    connectsPerMinPerIp: config.limits.connects_per_min_per_ip,
    hello: () => ({ type: 'hello', protocol: PROTOCOL_VERSION, location: world.locationId, tickMs }),
    httpHandler,
    onClientMessage: (conn, msg) => {
      void Promise.resolve(handler.handle(conn, msg)).catch((err: unknown) => console.error('[handler]', err));
    },
    currentSnapshot: () => ({ type: 'snapshot', t: Date.now(), ...world.snapshotFrame(Date.now()) }),
    currentChatHistory: () => ({ type: 'chatHistory', messages: [...chatHistory] }),
    currentEmoteCatalog: () => ({ type: 'emoteCatalog', emotes: buildEmoteCatalog() }),
    currentBadgeCatalog: () => ({ type: 'badgeCatalog', badges: twitchBadges }),
  });
  const port = Number(process.env.PORT) || config.port || 3000;
  server.http.on('error', (err) => {
    console.error('[http] ошибка сервера:', err instanceof Error ? err.message : err);
  });
  server.listen(port, '0.0.0.0');

  // Ограничение частоты сообщений одного пользователя, попадающих в симуляцию.
  const userBuckets = new Map<string, Bucket>();
  let stopChat = (): void => {};
  try {
    stopChat = await startChatReader(config.channel, async (m) => {
      const fromSite = m.messageId ? pendingSiteMsgs.get(m.messageId) : undefined;
      if (fromSite) {
        clearTimeout(fromSite);
        pendingSiteMsgs.delete(m.messageId!);
      }
      if (m.channelId) {
        broadcasterId ??= m.channelId;
        void refreshTwitchEmotes(m.channelId);
        void refreshTwitchBadges(m.channelId);
        try {
          await thirdParty.setChannelId(m.channelId);
        } catch (err) {
          console.warn('[emotes] ошибка загрузки эмоутов канала:', err instanceof Error ? err.message : err);
        }
      }
      if (!fromSite) {
        const now = Date.now();
        let b = userBuckets.get(m.userId);
        if (!b) {
          b = createBucket(config.limits.user_msgs_per_10s, config.limits.user_msgs_per_10s / 10, now);
          userBuckets.set(m.userId, b);
        }
        if (!tryConsume(b, now)) return;
      }
      if (m.color) store.setColor(m.userId, m.color);
      store.setRole(m.userId, m.role);
      store.setBadges(m.userId, m.badges);
      world.onChat({ ...m, now: Date.now() });
    }, config.emotes.twitch);
  } catch (err) {
    console.warn('[twitch] не удалось запустить чтение чата:', err instanceof Error ? err.message : err);
  }

  const timer = setInterval(() => {
    const now = Date.now();
    world.tick(now);
    server?.broadcast({ type: 'snapshot', t: now, ...world.snapshotFrame(now) });
  }, tickMs);

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [id, b] of userBuckets) if (now - b.last > 120_000) userBuckets.delete(id);
  }, 60_000);

  const shutdown = (): void => {
    clearInterval(timer);
    clearInterval(cleanup);
    clearInterval(refreshTimer);
    for (const t of pendingSiteMsgs.values()) clearTimeout(t);
    pendingSiteMsgs.clear();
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
