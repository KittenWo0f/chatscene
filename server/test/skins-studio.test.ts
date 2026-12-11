import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SKIN_SLOT_ORDER,
  defaultSkinFor,
  isAllowedSkinAtlasUrl,
  isDefaultSkinSlotOrder,
  migrateSkinDocument,
  missingRequiredSkinParts,
  normalizeSkinSlotOrder,
  parseSkinBundleJson,
  parseTwitchLoginList,
  resolveSkinSlotsOrdered,
  skinDocToManifest,
  slotForSkinPart,
} from '@chatscene/shared';
import { createSessionToken } from '../src/auth/token.js';
import { createSceneHttpHandler } from '../src/scenes/http.js';
import { SceneStore } from '../src/scenes/sceneStore.js';
import { createSkinHttpHandler } from '../src/skins/http.js';
import { SkinStore, makeBlankTransparentPng } from '../src/skins/skinStore.js';
import { makeWorld, say } from './helpers.js';

const SECRET = 'test-secret-for-skin-studio-012345';
const PUBLIC_SKINS_DIR = path.resolve(process.cwd(), '..', 'client', 'public', 'skins');
const ALT_PUBLIC_SKINS_DIR = path.resolve(process.cwd(), 'client', 'public', 'skins');

function resolveTestBuiltinDir(): string | null {
  try {
    return SkinStore ? (process.cwd().endsWith('server') ? PUBLIC_SKINS_DIR : ALT_PUBLIC_SKINS_DIR) : null;
  } catch {
    return null;
  }
}

async function reqJson(
  server: http.Server,
  method: string,
  urlPath: string,
  options: { token?: string; body?: unknown } = {},
): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method,
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: payload,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = {};
  }
  return { status: res.status, json, text };
}

describe('схема скинов, миграции и валидация', () => {
  it('мигрирует v0 SkinManifest в SkinDocument v1 и отклоняет недопустимые atlasUrl', () => {
    const v0 = {
      id: 'hero',
      name: 'Герой',
      atlas: 'atlas.png',
      rigScale: 0.25,
      height: 32,
      parts: {
        head: { x: 0, y: 0, w: 32, h: 32, ax: 16, ay: 28 },
        torso: { x: 34, y: 0, w: 30, h: 24, ax: 15, ay: 20 },
      },
    };
    const res = migrateSkinDocument(v0);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.doc.schemaVersion).toBe(1);
      expect(res.doc.meta.id).toBe('hero');
      expect(res.doc.rigScale).toBe(0.25);
      expect(missingRequiredSkinParts(res.doc)).toEqual(['legL', 'legR']);
    }

    expect(isAllowedSkinAtlasUrl('atlas.png')).toBe(true);
    expect(isAllowedSkinAtlasUrl('/api/skins/hero/atlas.png?v=3')).toBe(true);
    expect(isAllowedSkinAtlasUrl('../secret.png')).toBe(false);
    expect(isAllowedSkinAtlasUrl('https://evil.test/atlas.png')).toBe(false);
  });

  it('нормализует список Twitch-логинов и парсит экспорт-бандл', () => {
    expect(parseTwitchLoginList(['@Streamer_1', 'streamer_1', 'bad login!', 'user2'])).toEqual([
      'streamer_1',
      'user2',
    ]);

    const badBundle = parseSkinBundleJson('{broken');
    expect(badBundle.ok).toBe(false);
  });

  it('сохраняет и применяет порядок слоёв глубины (slotOrder) и масштаб частей (sx, sy)', () => {
    expect(slotForSkinPart('headBlink')).toBe('head');
    expect(slotForSkinPart('head_laugh')).toBe('head');
    expect(slotForSkinPart('hat')).toBe('hat');

    const normalized = normalizeSkinSlotOrder(['hat', 'head', 'hat', 'invalid_slot']);
    expect(normalized).toHaveLength(DEFAULT_SKIN_SLOT_ORDER.length);
    expect(normalized[0]).toBe('hat');
    expect(normalized[1]).toBe('head');
    expect(isDefaultSkinSlotOrder(normalized)).toBe(false);
    expect(isDefaultSkinSlotOrder([...DEFAULT_SKIN_SLOT_ORDER])).toBe(true);

    const slots = DEFAULT_SKIN_SLOT_ORDER.map((name) => ({ name, bone: name === 'shadow' ? 'root' as const : name, part: name }));
    const reordered = resolveSkinSlotsOrdered(slots, ['torso', 'hat', 'head']);
    expect(reordered.slice(0, 3).map((s) => s.name)).toEqual(['torso', 'hat', 'head']);

    const v0 = {
      id: 'scaled_hero',
      name: 'Scaled Hero',
      atlas: 'atlas.png',
      rigScale: 0.5,
      height: 30,
      slotOrder: ['shadow', 'legL', 'legR', 'torso', 'head', 'hat', 'armL', 'armR', 'backAcc', 'faceAcc'],
      parts: {
        head: { x: 0, y: 0, w: 32, h: 34, ax: 16, ay: 29, sx: 1.35, sy: 0.85 },
        torso: { x: 34, y: 0, w: 32, h: 26, ax: 16, ay: 21, sx: 1, sy: 1 },
        legL: { x: 0, y: 36, w: 14, h: 22, ax: 7, ay: 4, sx: 20, sy: 0.01 },
        legR: { x: 16, y: 36, w: 14, h: 22, ax: 7, ay: 4 },
      },
    };
    const res = migrateSkinDocument(v0);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.doc.parts.head?.sx).toBe(1.35);
      expect(res.doc.parts.head?.sy).toBe(0.85);
      expect(res.doc.parts.torso?.sx).toBeUndefined();
      expect(res.doc.parts.legL?.sx).toBe(8);
      expect(res.doc.parts.legL?.sy).toBe(0.05);
      expect(res.doc.slotOrder?.slice(-2)).toEqual(['backAcc', 'faceAcc']);

      const manifest = skinDocToManifest(res.doc);
      expect(manifest.parts.head?.sx).toBe(1.35);
      expect(manifest.parts.head?.sy).toBe(0.85);
      expect(manifest.slotOrder).toEqual(res.doc.slotOrder);
    }
  });
});

describe('SkinStore, RBAC HTTP API и живое обновление каталога', () => {
  it('блокирует не-админов, санитайзит части, разрешает редактировать базовые скины и сбрасывать их', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'chatscene-skins-test-'));
    const store = new SkinStore({
      dataDir: dir,
      builtinSkinsDir: resolveTestBuiltinDir(),
    });
    const events: Array<{ skinId: string; version: number; action: string }> = [];
    const handler = createSkinHttpHandler({
      store,
      adminIds: new Set(['admin1']),
      sessionSecret: SECRET,
      onCatalogChanged: (e) => events.push(e),
    });

    const server = http.createServer((req, res) => {
      if (!handler(req, res)) {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    const now = Date.now();
    const adminToken = createSessionToken({ uid: 'admin1', login: 'admin', name: 'Admin' }, SECRET, now, 3600_000);
    const userToken = createSessionToken({ uid: 'user99', login: 'viewer', name: 'Viewer' }, SECRET, now, 3600_000);

    try {
      // 1. RBAC проверки
      const unauth = await reqJson(server, 'GET', '/api/admin/skins');
      expect(unauth.status).toBe(401);

      const nonAdmin = await reqJson(server, 'GET', '/api/admin/skins', { token: userToken });
      expect(nonAdmin.status).toBe(403);

      const adminList = await reqJson(server, 'GET', '/api/admin/skins', { token: adminToken });
      expect(adminList.status).toBe(200);
      const skins = adminList.json.skins as Array<{ id: string; atlasUrl: string }>;
      const person1Summary = skins.find((s) => s.id === 'person1');
      expect(person1Summary).toBeDefined();
      expect(person1Summary!.atlasUrl).toMatch(/^\/api\/skins\/person1\/atlas\.png/);

      // 2. Валидация PNG и санитайз SVG при загрузке детали
      const pngB64 = makeBlankTransparentPng(32, 32).toString('base64');
      const pngCheck = await reqJson(server, 'POST', '/api/admin/skins/validate-part', {
        token: adminToken,
        body: { mime: 'image/png', dataBase64: pngB64 },
      });
      expect(pngCheck.status).toBe(200);
      expect(pngCheck.json.mime).toBe('image/png');

      const dirtySvg = '<svg viewBox="0 0 32 32" onload="alert(1)"><script>evil()</script><rect x="0" y="0" width="32" height="32" fill="#ff0000" onclick="xss()" /></svg>';
      const svgCheck = await reqJson(server, 'POST', '/api/admin/skins/validate-part', {
        token: adminToken,
        body: { mime: 'image/svg+xml', dataBase64: Buffer.from(dirtySvg, 'utf8').toString('base64') },
      });
      expect(svgCheck.status).toBe(200);
      const cleanSvg = Buffer.from(String(svgCheck.json.dataBase64), 'base64').toString('utf8');
      expect(cleanSvg).not.toContain('<script');
      expect(cleanSvg).not.toContain('onload');
      expect(cleanSvg).not.toContain('onclick');
      expect(cleanSvg).toContain('<rect');

      // 3. Черновик базового скина person1 не ломает опубликованный до publish, затем публикуется и сбрасывается
      const origPub = await reqJson(server, 'GET', '/api/skins/person1/manifest.json');
      expect(origPub.status).toBe(200);
      const origName = String(origPub.json.name);

      const getBuiltin = await reqJson(server, 'GET', '/api/admin/skins/person1', { token: adminToken });
      expect(getBuiltin.status).toBe(200);
      expect(getBuiltin.json.id).toBe('person1');
      expect(getBuiltin.json.isBuiltin).toBe(true);
      expect(getBuiltin.json.hasOverride).toBe(false);
      expect(typeof getBuiltin.json.draftAtlasUrl).toBe('string');
      expect(String(getBuiltin.json.draftAtlasUrl)).toContain('/api/admin/skins/person1/draft-atlas.png');
      expect(String(getBuiltin.json.publishedAtlasUrl)).toContain('/api/skins/person1/atlas.png');

      const addr = server.address() as { port: number };
      const draftAtlasRes = await fetch(`http://127.0.0.1:${addr.port}${String(getBuiltin.json.draftAtlasUrl)}`, {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(draftAtlasRes.status).toBe(200);
      expect(draftAtlasRes.headers.get('content-type')).toBe('image/png');

      const pubAtlasRes = await fetch(`http://127.0.0.1:${addr.port}${String(getBuiltin.json.publishedAtlasUrl)}`);
      expect(pubAtlasRes.status).toBe(200);
      expect(pubAtlasRes.headers.get('content-type')).toBe('image/png');

      const draftDoc = getBuiltin.json.draft as Record<string, unknown>;
      const draftMeta = draftDoc.meta as Record<string, unknown>;
      draftMeta.name = 'Персонаж 1 (тест)';

      const saveBuiltin = await reqJson(server, 'PUT', '/api/admin/skins/person1/draft', {
        token: adminToken,
        body: { doc: draftDoc },
      });
      expect(saveBuiltin.status).toBe(200);

      // До публикации публичный манифест остаётся прежним
      const beforePub = await reqJson(server, 'GET', '/api/skins/person1/manifest.json');
      expect(beforePub.json.name).toBe(origName);

      // Публикация обновляет публичный манифест
      const pubBuiltin = await reqJson(server, 'POST', '/api/admin/skins/person1/publish', { token: adminToken });
      expect(pubBuiltin.status).toBe(200);
      const afterPub = await reqJson(server, 'GET', '/api/skins/person1/manifest.json');
      expect(afterPub.json.name).toBe('Персонаж 1 (тест)');

      // Базовый скин нельзя удалить (403), но можно сбросить к исходному
      const delBuiltin = await reqJson(server, 'DELETE', '/api/admin/skins/person1', { token: adminToken });
      expect(delBuiltin.status).toBe(403);

      const resetBuiltin = await reqJson(server, 'POST', '/api/admin/skins/person1/reset', { token: adminToken });
      expect(resetBuiltin.status).toBe(200);
      expect(resetBuiltin.json.draft).toBeDefined();
      expect(resetBuiltin.json.published).toBeDefined();
      const afterReset = await reqJson(server, 'GET', '/api/skins/person1/manifest.json');
      expect(afterReset.json.name).toBe(origName);

      // 4. Создание пользовательского скина, проверка обязательных частей, Twitch-привязка, экспорт/импорт и удаление
      const created = await reqJson(server, 'POST', '/api/admin/skins', {
        token: adminToken,
        body: { mode: 'blank', name: 'Тест Герой' },
      });
      expect(created.status).toBe(201);
      const customId = String((created.json.skin as { id: string }).id);

      // Неполный скин (без head/torso/legL/legR) нельзя опубликовать
      const badPub = await reqJson(server, 'POST', `/api/admin/skins/${customId}/publish`, { token: adminToken });
      expect(badPub.status).toBe(400);

      // Сохраняем с 128x128 атласом, 4 обязательными частями и привязкой Twitch-логина
      const fetchedCustom = await reqJson(server, 'GET', `/api/admin/skins/${customId}`, { token: adminToken });
      expect(fetchedCustom.status).toBe(200);
      const customDoc = fetchedCustom.json.draft as Record<string, unknown>;
      customDoc.parts = {
        head: { x: 2, y: 2, w: 32, h: 32, ax: 16, ay: 28 },
        torso: { x: 36, y: 2, w: 30, h: 24, ax: 15, ay: 20 },
        legL: { x: 68, y: 2, w: 12, h: 20, ax: 6, ay: 4 },
        legR: { x: 82, y: 2, w: 12, h: 20, ax: 6, ay: 4 },
      };
      customDoc.access = { visibility: 'private', inDefaults: false, twitchLogins: ['special_viewer'] };

      const atlas128 = makeBlankTransparentPng(128, 128).toString('base64');
      const saveCustom = await reqJson(server, 'PUT', `/api/admin/skins/${customId}/draft`, {
        token: adminToken,
        body: { doc: customDoc, atlasPngBase64: atlas128 },
      });
      expect(saveCustom.status).toBe(200);

      const pubCustom = await reqJson(server, 'POST', `/api/admin/skins/${customId}/publish`, { token: adminToken });
      expect(pubCustom.status).toBe(200);

      const live = store.getLiveCatalogState();
      expect(live.personalSkins.special_viewer).toBe(customId);
      expect(live.catalog.private).toContain(customId);

      // Экспорт и импорт
      const exported = await reqJson(server, 'GET', `/api/admin/skins/${customId}/export`, { token: adminToken });
      expect(exported.status).toBe(200);
      expect(exported.json.format).toBe('chatscene-skin-bundle');

      const imported = await reqJson(server, 'POST', '/api/admin/skins', {
        token: adminToken,
        body: { mode: 'import', rawJson: JSON.stringify(exported.json), name: 'Импорт Копия' },
      });
      expect(imported.status).toBe(201);
      const importedId = String((imported.json.skin as { id: string }).id);
      expect(importedId).not.toBe(customId);

      const delCustom = await reqJson(server, 'DELETE', `/api/admin/skins/${customId}`, { token: adminToken });
      expect(delCustom.status).toBe(200);
      const delImp = await reqJson(server, 'DELETE', `/api/admin/skins/${importedId}`, { token: adminToken });
      expect(delImp.status).toBe(200);
      expect(events.length).toBeGreaterThanOrEqual(4);
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('World.updateSkinConfig переназначает именной или дефолтный скин активным персонажам на лету', () => {
    let currentDefaults = ['person1', 'person2'];
    let personal: Record<string, string> = {};
    const world = makeWorld({
      humanSkins: currentDefaults,
      personalSkinLookup: (login) => (login ? personal[login] ?? null : null),
    });
    say(world, 'u1', 'привет', 0);
    expect(world.snapshot()[0]!.skin).toBe(defaultSkinFor('u1', currentDefaults, 'u1'));

    personal = { useru1: 'alice_vip' };
    currentDefaults = ['person2'];
    world.updateSkinConfig({
      humanSkins: currentDefaults,
      botSkin: 'robot',
      personalSkinLookup: (login) => (login ? personal[login] ?? null : null),
    });
    expect(world.snapshot()[0]!.skin).toBe('alice_vip');
  });

  it('не перекрывает /api/admin/skins при подключении после sceneHttpHandler и корректно отдаёт CORS/OPTIONS', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'chatscene-skins-chain-'));
    const sceneStore = new SceneStore({ dataDir: dir });
    const skinStore = new SkinStore({
      dataDir: dir,
      builtinSkinsDir: resolveTestBuiltinDir(),
    });
    const allowedOrigins = ['https://example.github.io'];
    const sceneHandler = createSceneHttpHandler({
      store: sceneStore,
      adminIds: new Set(['admin1']),
      sessionSecret: SECRET,
      allowedOrigins,
      allowSameOrigin: true,
    });
    const skinHandler = createSkinHttpHandler({
      store: skinStore,
      adminIds: new Set(['admin1']),
      sessionSecret: SECRET,
      allowedOrigins,
      allowSameOrigin: true,
    });
    const server = http.createServer((req, res) => {
      if (sceneHandler(req, res)) return;
      if (skinHandler(req, res)) return;
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;
      const adminToken = createSessionToken({ uid: 'admin1', login: 'admin', name: 'Admin' }, SECRET, Date.now(), 3600_000);

      const opt = await fetch(`${base}/api/admin/skins`, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://example.github.io',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'authorization',
        },
      });
      expect(opt.status).toBe(204);
      expect(opt.headers.get('access-control-allow-origin')).toBe('https://example.github.io');

      const res = await fetch(`${base}/api/admin/skins`, {
        headers: {
          origin: 'https://example.github.io',
          authorization: `Bearer ${adminToken}`,
        },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBe('https://example.github.io');
      const data = (await res.json()) as { skins: unknown[] };
      expect(Array.isArray(data.skins)).toBe(true);
      expect(data.skins.length).toBeGreaterThan(0);

      const pubCatalog = await fetch(`${base}/api/skins/catalog`, {
        headers: { origin: 'https://example.github.io' },
      });
      expect(pubCatalog.status).toBe(200);
      expect(pubCatalog.headers.get('access-control-allow-origin')).toBe('*');
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
