import {
  BEER_TOAST_RANGE,
  BLACKLIST_IMPORT_BATCH,
  BLACKLIST_LIMIT,
  parseBlacklistTarget,
  type BlacklistAction,
  SNOWBALL_COOLDOWN_MS,
  SWORD_COOLDOWN_MS,
  isManualAnim,
  type CharacterView,
  type ChatRole,
  type Location,
  type SceneDocument,
  type SceneRouteConfig,
} from '@chatscene/shared';
import { clearToken, consumeAuthHash, getToken, httpBase, loginUrl } from './auth.js';
import { BlacklistStore, normalizeHandle } from './blacklist.js';
import { SceneApiClient } from './editor/api.js';
import { SceneStudioController } from './editor/studio.js';
import { connect, type ConnState } from './net.js';
import { Scene } from './scene.js';
import { SkinStudioController } from './skinEditor/studio.js';
import { invalidateSkin, setSkinVersions } from './skins.js';
import { Panel, type SceneUserInfo } from './ui.js';
import { invalidateSkinThumb } from './ui/skinPreview.js';
import { keepScreenAwake } from './wakeLock.js';

const locations = Object.fromEntries(
  Object.values(import.meta.glob<Location>('../../shared/locations/*.json', { eager: true, import: 'default' })).map((l) => [l.id, l]),
);

/** Адрес сервера: VITE_SERVER_URL при сборке; параметр ?server= разрешён только в dev. */
function serverUrl(): string {
  if (import.meta.env.DEV) {
    const q = new URLSearchParams(window.location.search).get('server');
    if (q) return q;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const configured = (import.meta.env.VITE_SERVER_URL as string | undefined)?.trim();
  return configured || `${proto}//${window.location.host}`;
}

const statusEl = document.getElementById('status')!;
function setStatus(state: ConnState): void {
  statusEl.textContent = state === 'open' ? '' : state === 'connecting' ? 'Подключение…' : 'Нет связи, переподключаюсь…';
  statusEl.classList.toggle('hidden', state === 'open');
}

function toUserInfo(c: CharacterView): SceneUserInfo {
  return {
    id: c.id,
    name: c.name,
    skin: c.skin,
    color: c.c,
    role: c.role,
    ...(c.badges ? { badges: c.badges } : {}),
  };
}

async function main(): Promise<void> {
  keepScreenAwake();
  const url = serverUrl();
  const authError = consumeAuthHash();
  const apiBase = httpBase(url);
  const sceneApi = new SceneApiClient(apiBase);
  const activeRoute = window.location.pathname || '/';
  let latestRoutes: SceneRouteConfig | null = null;
  let currentSceneKey = '';
  let currentLocation = '';

  const scene = await Scene.create(document.getElementById('app')!, apiBase);
  const guestBlacklist = new BlacklistStore();
  const accountBlacklist = new BlacklistStore(null);
  let blacklist = guestBlacklist;
  let importingLegacyBlacklist = false;
  const legacyImportKey = 'chatscene.blacklist.migrated';


  let conn: ReturnType<typeof connect> | null = null;
  let noteTimer: number | null = null;
  let selfUser: { userId: string; login: string; name: string } | null = null;
  let selfRole: ChatRole | null = null;
  let latestSceneUsers: SceneUserInfo[] = [];
  let latestCharacters: CharacterView[] = [];
  const latestById = new Map<string, SceneUserInfo>();

  const syncBlacklist = (): void => {
    panel.setBlacklist(blacklist.list());
    scene.setFilter((c) => !blacklist.isBlocked(c));
  };

  const sendBlacklistAction = (action: BlacklistAction): boolean => {
    if (!getToken() && !selfUser) return false;
    if (selfUser && conn) conn.send({ type: 'blacklist', action });
    else showNote('Чёрный список можно изменить после подключения к серверу');
    return true;
  };

  const importLegacyBlacklist = (): void => {
    if (!conn || importingLegacyBlacklist) return;
    try {
      if (localStorage.getItem(legacyImportKey)) return;
    } catch {
      return;
    }
    const targets = guestBlacklist.list().slice(0, BLACKLIST_LIMIT)
      .map(parseBlacklistTarget).filter((target) => target !== null);
    if (!targets.length) return;
    importingLegacyBlacklist = true;
    for (let start = 0; start < targets.length; start += BLACKLIST_IMPORT_BATCH) {
      const end = start + BLACKLIST_IMPORT_BATCH;
      conn.send({ type: 'blacklist', action: { kind: 'import', targets: targets.slice(start, end), final: end >= targets.length } });
    }
  };

  let studio: SceneStudioController | null = null;
  let skinStudio: SkinStudioController | null = null;

  const syncStudioVisibility = (): void => {
    scene.setEffectsPaused(Boolean(studio?.isOpen() || skinStudio?.isOpen()));
  };

  const applySkinMutation = (skinId: string, version?: number): void => {
    invalidateSkin(skinId, version);
    invalidateSkinThumb(skinId);
    scene.reloadSkin(skinId);
    panel.refreshSkinViews();
  };

  const panel = new Panel({
    onLogin: (withChat) => window.location.assign(loginUrl(url, withChat)),
    onLogout: () => {
      scene.setMoveHandler(null);
      conn?.send({ type: 'logout' });
      clearToken();
      selfUser = null;
      selfRole = null;
      panel.setSelfAnim(null);
      panel.setSelfRole(null);
      panel.setSelfKo(false);
      panel.setMe(null);
      scene.setSelfId(null);
      scene.setSnowballHandler(null);
      scene.setSnowballMode(false);
      scene.setSwordHandler(null);
      scene.setSwordMode(false);
      // Даём кадру logout уйти в сокет перед закрытием вкладки/перезагрузкой.
      window.setTimeout(() => window.location.reload(), 50);
    },
    onPickSkin: (skin) => conn?.send({ type: 'setSkin', skin }),
    onAdmin: (target, action) => conn?.send({ type: 'admin', target, action }),
    onSendChat: (text, reply) => conn?.send({ type: 'chat', text, ...(reply ? { reply } : {}) }),
    onToggleSnowballMode: (enabled) => scene.setSnowballMode(enabled),
    onToggleSwordMode: (enabled) => scene.setSwordMode(enabled),
    onToggleSled: () => conn?.send({ type: 'sled', action: { kind: 'toggle' } }),
    onHoldBeer: (hold) => {
      conn?.send({ type: 'beer', action: { kind: 'hold', hold } });
      if (hold) showNote('Подойди к персонажу с кружкой и кликни по нему, чтобы чокнуться', 4500);
    },
    onPlayAnim: (anim) => conn?.send({ type: 'playAnim', anim }),
    onAddBlacklist: (target) => {
      const norm = normalizeHandle(target.name);
      if (
        selfUser &&
        ((target.id && target.id === selfUser.userId) ||
          norm === selfUser.login.toLowerCase() ||
          norm === selfUser.name.toLowerCase())
      ) {
        showNote('Нельзя добавить себя в чёрный список');
        return;
      }
      // Если ник введён вручную, но пользователь сейчас на сцене — привяжем и его Twitch userId.
      const matched =
        target.id !== undefined
          ? target
          : latestSceneUsers.find((u) => normalizeHandle(u.name) === norm) ?? target;
      const valid = parseBlacklistTarget(matched);
      if (!valid) {
        showNote('Введите корректный ник длиной до 64 символов');
        return;
      }
      if (sendBlacklistAction({ kind: 'add', target: valid })) return;
      const res = guestBlacklist.add(valid);
      syncBlacklist();
      if (res.entry) {
        showNote(res.added ? `${res.entry.name} добавлен(а) в ЧС` : `${res.entry.name} уже в ЧС`, 3500);
      }
    },
    onRemoveBlacklist: (key) => {
      if (sendBlacklistAction({ kind: 'remove', key })) return;
      const removed = blacklist.list().find((e) => e.key === key);
      if (blacklist.remove(key)) {
        syncBlacklist();
        if (removed) showNote(`${removed.name} убран(а) из ЧС`, 3000);
      }
    },
    onClearBlacklist: () => {
      if (sendBlacklistAction({ kind: 'clear' })) return;
      if (blacklist.clear()) {
        syncBlacklist();
        showNote('Чёрный список очищен', 3000);
      }
    },
    onSendFeedback: (text, name) => conn?.send({ type: 'feedback', text, ...(name ? { name } : {}) }),
    onOpenSceneStudio: () => {
      void studio?.open();
    },
    onOpenSkinStudio: () => {
      void skinStudio?.open();
    },
  }, { httpBase: apiBase });

  const showNote = (text: string, ms = 5000): void => {
    if (noteTimer !== null) window.clearTimeout(noteTimer);
    panel.setNote(text);
    noteTimer = text ? window.setTimeout(() => panel.setNote(''), ms) : null;
  };
  if (authError) showNote('Не удалось войти через Twitch');

  studio = new SceneStudioController({
    httpBase: apiBase,
    onNotify: (msg) => showNote(msg, 4500),
    onVisibilityChange: () => syncStudioVisibility(),
  });

  skinStudio = new SkinStudioController({
    httpBase: apiBase,
    onNotify: (msg) => showNote(msg, 4500),
    onVisibilityChange: () => syncStudioVisibility(),
    onCatalogMutated: (skinId, version) => applySkinMutation(skinId, version),
  });

  const applyActiveSceneDoc = (doc: SceneDocument): void => {
    const key = `${doc.meta.id}:${doc.meta.updatedAt}:${doc.meta.publishedAt ?? 0}`;
    panel.setLocation(doc.meta.id, doc.settings.enableSnowballs);
    currentLocation = doc.meta.id;
    if (currentSceneKey !== key) {
      currentSceneKey = key;
      void scene.setSceneDocument(doc);
    }
  };

  void sceneApi.getActiveScene(activeRoute).then((res) => {
    latestRoutes = res.routes;
    applyActiveSceneDoc(res.scene);
  }).catch(() => undefined);

  syncBlacklist();
  scene.setSledPickHandler((ownerId) => conn?.send({ type: 'sled', action: { kind: 'ride', ownerId } }));
  scene.setBeerPickHandler((id) => {
    const self = latestCharacters.find((c) => c.id === selfUser?.userId);
    const other = latestCharacters.find((c) => c.id === id);
    if (self?.beer === 'held' && other?.beer === 'held' && !self.ko && !other.ko) {
      if (Math.hypot(self.x - other.x, self.y - other.y) <= BEER_TOAST_RANGE) {
        conn?.send({ type: 'beer', action: { kind: 'toast', targetId: id } });
      } else {
        showNote('Подойди ближе, чтобы чокнуться', 2500);
      }
      return true;
    }
    return false;
  });
  scene.setPickHandler((id, name) => {
    panel.pickCharacter(latestById.get(id) ?? { id, name });
  });
  scene.setSnowballCooldownHandler((ms) => panel.triggerSnowballCooldown(ms));
  scene.setSwordCooldownHandler((ms) => panel.triggerSwordCooldown(ms));

  conn = connect(url, {
    onState: (s) => {
      setStatus(s);
      if (s === 'open') {
        const token = getToken();
        if (token) conn?.send({ type: 'auth', token });
      } else {
        selfUser = null;
        selfRole = null;
        importingLegacyBlacklist = false;
        panel.setSelfAnim(null);
        panel.setSelfRole(null);
        panel.setSelfKo(false);
        panel.setMe(null);
        panel.setAdminState(null);
        scene.setSelfId(null);
        scene.setMoveHandler(null);
        scene.setSnowballHandler(null);
        scene.setSnowballMode(false);
        scene.setSwordHandler(null);
        scene.setSwordMode(false);
      }
    },
    onMessage: (msg) => {
      if (msg.type === 'hello') {
        setSkinVersions(msg.skinVersions);
        const explicitRoute = activeRoute !== '/'
          ? latestRoutes?.routes.find((r) => r.route === activeRoute)
          : undefined;
        if (explicitRoute && explicitRoute.sceneId !== msg.location) {
          void sceneApi.getActiveScene(activeRoute).then((res) => {
            latestRoutes = res.routes;
            applyActiveSceneDoc(res.scene);
          }).catch(() => undefined);
          return;
        }
        if (msg.scene) {
          applyActiveSceneDoc(msg.scene);
          return;
        }
        const loc = locations[msg.location];
        if (!loc) return console.error('Неизвестная локация', msg.location);
        panel.setLocation(loc.id, loc.enableSnowballs);
        if (currentLocation !== loc.id) {
          currentLocation = loc.id;
          currentSceneKey = loc.id;
          void scene.setLocation(loc);
        }
      } else if (msg.type === 'skinUpdated') {
        applySkinMutation(msg.skinId, msg.version);
      } else if (msg.type === 'sceneUpdated') {
        const nextRoutes = msg.routes ?? latestRoutes;
        if (msg.routes) latestRoutes = msg.routes;
        const explicitRoute = activeRoute !== '/'
          ? nextRoutes?.routes.find((r) => r.route === activeRoute)
          : undefined;
        if (explicitRoute) {
          if (msg.scene && msg.sceneId === explicitRoute.sceneId) {
            applyActiveSceneDoc(msg.scene);
          } else {
            void sceneApi.getActiveScene(activeRoute).then((res) => applyActiveSceneDoc(res.scene)).catch(() => undefined);
          }
          return;
        }
        if (msg.scene && (msg.sceneId === currentLocation || msg.sceneId === nextRoutes?.defaultSceneId)) {
          applyActiveSceneDoc(msg.scene);
        } else if (msg.routes && msg.routes.defaultSceneId !== currentLocation) {
          void sceneApi.getActiveScene(activeRoute).then((res) => applyActiveSceneDoc(res.scene)).catch(() => undefined);
        }
      } else if (msg.type === 'snapshot') {
        latestCharacters = msg.characters;
        latestById.clear();
        latestSceneUsers = msg.characters.map((c) => {
          const info = toUserInfo(c);
          latestById.set(c.id, info);
          return info;
        });
        const selfChar = selfUser ? msg.characters.find((c) => c.id === selfUser!.userId) : undefined;
        const selfAnim = selfChar
          ? selfChar.ea && isManualAnim(selfChar.ea)
            ? selfChar.ea
            : isManualAnim(selfChar.a)
              ? selfChar.a
              : null
          : null;
        panel.setSelfAnim(selfAnim);
        panel.setSelfRole(selfChar?.role ?? selfRole);
        panel.setSelfSled(Boolean(selfChar?.sled));
        panel.setSelfBeer(selfChar?.beer !== undefined, typeof selfChar?.beer === 'object');
        panel.setSelfKo(Boolean(selfChar?.ko));
        panel.setSceneUsers(latestSceneUsers);
        scene.applySnapshot(msg.characters, msg.snowballs, msg.splashes, msg.snowman, msg.snowmen, msg.swordSlashes);
      } else if (msg.type === 'blacklistState') {
        if (!selfUser) return;
        accountBlacklist.replace(msg.entries);
        syncBlacklist();
        if (importingLegacyBlacklist && msg.imported) {
          importingLegacyBlacklist = false;
          try {
            localStorage.setItem(legacyImportKey, '1');
          } catch {
            // Сервер уже сохранил результат переноса.
          }
        }
        if (msg.notice) showNote(msg.notice, 3500);
      } else if (msg.type === 'me') {
        selfUser = { userId: msg.userId, login: msg.login, name: msg.name };
        selfRole = msg.role ?? null;
        blacklist = accountBlacklist;
        accountBlacklist.replace(msg.blacklist ?? []);
        syncBlacklist();
        if (msg.blacklistImported === false) importLegacyBlacklist();
        panel.setMe(msg);
        panel.setSelfRole(selfRole);
        scene.setSelfId(msg.userId);
        let lastMoveSent = 0;
        let lastSnowSent = 0;
        let lastSwordSent = 0;
        scene.setMoveHandler((x, y) => {
          const now = performance.now();
          if (now - lastMoveSent < 220) return;
          lastMoveSent = now;
          conn?.send({ type: 'move', x, y });
        }, (x, y) => conn?.send({ type: 'moveDirection', x, y }));
        scene.setSnowballHandler((x, y) => {
          const now = performance.now();
          if (now - lastSnowSent < SNOWBALL_COOLDOWN_MS - 60) return;
          lastSnowSent = now;
          conn?.send({ type: 'snowball', x, y });
        });
        scene.setSwordHandler((x, y) => {
          const now = performance.now();
          if (now - lastSwordSent < SWORD_COOLDOWN_MS - 60) return;
          lastSwordSent = now;
          conn?.send({ type: 'sword', x, y });
        });
      } else if (msg.type === 'chatHistory') {
        panel.setChatHistory(msg.messages);
      } else if (msg.type === 'chatMessage') {
        panel.addChatMessage(msg.message);
      } else if (msg.type === 'emoteCatalog') {
        panel.setEmoteCatalog(msg.emotes);
      } else if (msg.type === 'badgeCatalog') {
        panel.setBadgeCatalog(msg.badges);
      } else if (msg.type === 'adminState') {
        panel.setAdminState(msg);
      } else if (msg.type === 'adminResult') {
        showNote(msg.message, 6000);
      } else if (msg.type === 'feedbackResult') {
        panel.onFeedbackResult(msg.ok, msg.message);
      } else if (msg.type === 'error') {
        if (msg.code === 'auth') {
          clearToken(); // токен просрочен или недействителен
          blacklist = guestBlacklist;
          importingLegacyBlacklist = false;
          syncBlacklist();
          selfUser = null;
          selfRole = null;
          panel.setSelfAnim(null);
          panel.setSelfRole(null);
          panel.setSelfKo(false);
          panel.setMe(null);
          scene.setSelfId(null);
          scene.setMoveHandler(null);
          scene.setSnowballHandler(null);
          scene.setSnowballMode(false);
          scene.setSwordHandler(null);
          scene.setSwordMode(false);
        } else {
          showNote(msg.message, 5000);
        }
      }
    },
  });
}

void main();
