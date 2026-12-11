import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PARK_SCENE,
  BUILTIN_TOWN_SCENE,
  BUILTIN_WINTER_SCENE,
  convertAssetUnit,
  deriveAssetInteraction,
  migrateSceneDocument,
  parseSceneDocumentJson,
  resolveAssetRect,
  resolveAssetWorldZIndex,
  sceneToLocation,
  validateLocation,
  type SceneAssetInstance,
} from '@chatscene/shared';
import { createSessionToken } from '../src/auth/token.js';
import { createSceneHttpHandler } from '../src/scenes/http.js';
import {
  sanitizeSvgText,
  validateJpegBuffer,
  validatePngBuffer,
  validateWebpBuffer,
} from '../src/scenes/sanitize.js';
import { SceneStore } from '../src/scenes/sceneStore.js';

function makeMinimalPng(width = 2, height = 2): Buffer {
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const ihdrChunk = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x0d]),
    Buffer.from('IHDR', 'ascii'),
    ihdrData,
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
  ]);
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([magic, ihdrChunk, iend]);
}

function makeMinimalJpeg(width = 640, height = 360): Buffer {
  // SOI + SOF0 segment (len=11, precision=8, H, W, 3 components) + EOI
  const sof = Buffer.alloc(13);
  sof[0] = 0xff;
  sof[1] = 0xc0;
  sof.writeUInt16BE(11, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9])]);
}

function makeMinimalWebp(width = 640, height = 360): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf[23] = 0x9d;
  buf[24] = 0x01;
  buf[25] = 0x2a;
  buf.writeUInt16LE(width & 0x3fff, 26);
  buf.writeUInt16LE(height & 0x3fff, 28);
  return buf;
}

describe('единая схема сцен и миграция', () => {
  it('базовые сцены town, park, winter валидны и корректно преобразуются в Location', () => {
    for (const doc of [BUILTIN_TOWN_SCENE, BUILTIN_PARK_SCENE, BUILTIN_WINTER_SCENE]) {
      const migrated = migrateSceneDocument(doc);
      expect(migrated.ok).toBe(true);
      const loc = sceneToLocation(doc);
      expect(validateLocation(loc)).toEqual([]);
    }
    expect(sceneToLocation(BUILTIN_WINTER_SCENE).enableSnowballs).toBe(true);
    expect(sceneToLocation(BUILTIN_TOWN_SCENE).enableSnowballs).toBe(false);
  });

  it('мигрирует устаревший v0 Location в SceneDocument v1 и отклоняет мусорный JSON', () => {
    const v0 = {
      id: 'old_square',
      name: 'Старая площадь',
      width: 640,
      height: 360,
      background: 'locations/town/bg.png',
      walkable: [{ x: 0, y: 180, w: 640, h: 180 }],
      obstacles: [],
      entrance: { x: 16, y: 260 },
      exit: { x: 624, y: 260 },
      idleSpots: [{ x: 200, y: 260 }],
      gatherSpots: [{ x: 300, y: 260 }],
    };
    const res = migrateSceneDocument(v0);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.doc.schemaVersion).toBe(1);
      expect(res.doc.meta.id).toBe('old_square');
      expect(res.doc.background).toMatchObject({ kind: 'image', src: 'locations/town/bg.png' });
    }

    const badJson = parseSceneDocumentJson('{broken');
    expect(badJson.ok).toBe(false);

    const badMedia = parseSceneDocumentJson(
      JSON.stringify({
        schemaVersion: 1,
        meta: { id: 'bad', name: 'Bad' },
        background: { kind: 'image', src: 'https://evil.example/a.png' },
        navigation: { walkable: [], obstacles: [], entrance: { x: 0, y: 0 }, exit: { x: 0, y: 0 }, idleSpots: [], gatherSpots: [] },
      }),
    );
    expect(badMedia.ok).toBe(false);
  });

  it('конвертирует px <-> % и вычисляет прямоугольники со всеми якорями', () => {
    const baseAsset: SceneAssetInstance = {
      id: 'a1',
      name: 'Фонарь',
      kind: 'preset',
      assetKey: 'street_lamp',
      unit: 'px',
      anchor: 'bottom-center',
      x: 320,
      y: 270,
      width: 32,
      height: 90,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      flipX: false,
      flipY: false,
      hidden: false,
      locked: false,
      zOrder: 10,
    };

    const pct = convertAssetUnit(baseAsset, '%', 640, 360);
    expect(pct.unit).toBe('%');
    expect(pct.x).toBe(50);
    expect(pct.y).toBe(75);
    expect(pct.width).toBe(5);
    expect(pct.height).toBe(25);

    const backPx = convertAssetUnit(pct, 'px', 640, 360);
    expect(backPx.x).toBe(320);
    expect(backPx.y).toBe(270);

    const rectBottomCenter = resolveAssetRect(baseAsset, 640, 360);
    expect(rectBottomCenter.left).toBe(304);
    expect(rectBottomCenter.top).toBe(180);

    const rectTopLeft = resolveAssetRect({ ...baseAsset, anchor: 'top-left' }, 640, 360);
    expect(rectTopLeft.left).toBe(320);
    expect(rectTopLeft.top).toBe(270);

    const rectBottomRight = resolveAssetRect({ ...baseAsset, anchor: 'bottom-right' }, 640, 360);
    expect(rectBottomRight.left).toBe(288);
    expect(rectBottomRight.top).toBe(180);
  });
});

describe('санитайзер загружаемых изображений (PNG и SVG)', () => {
  it('проверяет сигнатуру и IHDR у PNG', () => {
    const invalid = validatePngBuffer(Buffer.from('not a png file at all'));
    expect(invalid.ok).toBe(false);

    const valid = validatePngBuffer(makeMinimalPng(48, 32));
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.width).toBe(48);
      expect(valid.height).toBe(32);
    }
  });

  it('удаляет опасные теги и обработчики из SVG и отклоняет DOCTYPE', () => {
    const withDoctype = sanitizeSvgText('<!DOCTYPE svg><svg viewBox="0 0 24 24"></svg>');
    expect(withDoctype.ok).toBe(false);

    const dirtySvg = `
      <svg viewBox="0 0 64 64" onload="alert(1)">
        <script>fetch('https://evil.test')</script>
        <foreignObject><div>xss</div></foreignObject>
        <use href="https://evil.test/x.svg#a" />
        <rect x="4" y="4" width="56" height="56" fill="#ff5500" onclick="evil()" />
        <a href="javascript:alert(2)"><circle cx="32" cy="32" r="10" fill="#ffffff" /></a>
      </svg>
    `;
    const clean = sanitizeSvgText(dirtySvg);
    expect(clean.ok).toBe(true);
    if (clean.ok) {
      const text = clean.buffer.toString('utf8');
      expect(text).not.toMatch(/script|foreignObject|onload|onclick|javascript:|<use\b/i);
      expect(text).toContain('<rect');
      expect(text).toContain('fill="#ff5500"');
      expect(clean.width).toBe(64);
      expect(clean.height).toBe(64);
    }
  });

  it('проверяет заголовки и размеры JPEG и WebP', () => {
    expect(validateJpegBuffer(Buffer.from('bad')).ok).toBe(false);
    const jpg = validateJpegBuffer(makeMinimalJpeg(1280, 720));
    expect(jpg.ok).toBe(true);
    if (jpg.ok) {
      expect(jpg.mime).toBe('image/jpeg');
      expect(jpg.width).toBe(1280);
      expect(jpg.height).toBe(720);
    }

    expect(validateWebpBuffer(Buffer.from('RIFF0000XXXX')).ok).toBe(false);
    const webp = validateWebpBuffer(makeMinimalWebp(800, 450));
    expect(webp.ok).toBe(true);
    if (webp.ok) {
      expect(webp.mime).toBe('image/webp');
      expect(webp.width).toBe(800);
      expect(webp.height).toBe(450);
    }
  });
});

describe('многоэкземплярные интерактивные ассеты сцены', () => {
  it('преобразует несколько ёлок, скамеек и снеговиков из ассетов в Location', () => {
    const doc = structuredClone(BUILTIN_TOWN_SCENE);
    const makePreset = (id: string, assetKey: string, x: number, y: number): SceneAssetInstance => ({
      id,
      name: id,
      kind: 'preset',
      assetKey,
      unit: 'px',
      anchor: 'bottom-center',
      x,
      y,
      width: 60,
      height: 50,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      flipX: false,
      flipY: false,
      hidden: false,
      locked: false,
      zOrder: 50,
    });
    doc.assets.push(
      makePreset('bench-a', 'bench', 200, 315),
      makePreset('bench-b', 'bench', 490, 290),
      makePreset('snow-a', 'snowman', 220, 215),
      makePreset('snow-b', 'snowman', 380, 215),
      makePreset('tree-a', 'tree', 90, 230),
      makePreset('tree-b', 'tree', 540, 230),
      { ...makePreset('custom-bench', 'street_lamp', 360, 345), interactive: 'bench' },
    );

    const loc = sceneToLocation(doc);
    expect(validateLocation(loc)).toEqual([]);
    expect(loc.benches).toHaveLength(3);
    expect(loc.snowmen).toHaveLength(2);
    expect(loc.snowmen?.map((s) => s.id)).toEqual(['snow-a', 'snow-b']);
    expect(loc.christmasTrees).toHaveLength(2);
    expect(loc.enableSnowballs).toBe(true);
    // У всех интерактивных элементов сгенерированы препятствия
    expect(loc.obstacles.length).toBeGreaterThanOrEqual(7);
  });

  it('вычисляет Z-глубину так, чтобы сидящий персонаж был перед скамейкой, а идущий позади — за ней', () => {
    const makeAsset = (overrides: Partial<SceneAssetInstance>): SceneAssetInstance => ({
      id: 'b-test',
      name: 'Скамейка',
      kind: 'preset',
      assetKey: 'bench',
      unit: 'px',
      anchor: 'bottom-center',
      x: 320,
      y: 280,
      width: 48,
      height: 28,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      flipX: false,
      flipY: false,
      hidden: false,
      locked: false,
      zOrder: 358,
      ...overrides,
    });

    const variants: SceneAssetInstance[] = [
      makeAsset({ id: 'bench-norm', width: 48, height: 28, y: 280, zOrder: 358 }),
      makeAsset({ id: 'bench-large', width: 120, height: 70, y: 310, zOrder: 900 }),
      makeAsset({ id: 'bench-bottom', width: 48, height: 28, y: 358, zOrder: 400 }),
      makeAsset({
        id: 'bench-upload',
        kind: 'upload',
        assetKey: '/api/scene-assets/uploads/custom-bench.png',
        interactive: 'bench',
        width: 80,
        height: 44,
        y: 260,
        zOrder: 500,
      }),
    ];

    for (const bench of variants) {
      const z = resolveAssetWorldZIndex(bench, 640, 360);
      const derived = deriveAssetInteraction(bench, 640, 360);
      expect(derived?.kind).toBe('bench');
      if (derived?.kind === 'bench') {
        for (const seat of derived.bench.seats) {
          expect(z).toBeLessThan(seat.y);
        }
        expect(derived.obstacle).not.toBeNull();
        if (derived.obstacle) {
          expect(z).toBeGreaterThan(derived.obstacle.y);
        }
      }
    }

    const winterTree = BUILTIN_WINTER_SCENE.assets.find((a) => a.id === 'winter-tree-sprite')!;
    const treeZ = resolveAssetWorldZIndex(winterTree, 640, 360);
    expect(treeZ).toBeCloseTo(256 + 256 * 0.0001, 4);

    const pond = makeAsset({ id: 'pond-1', assetKey: 'pond', x: 320, y: 260, width: 100, height: 50, zOrder: 20 });
    expect(resolveAssetWorldZIndex(pond, 640, 360)).toBeLessThan(210);

    const bgDecal = makeAsset({ id: 'bg-1', assetKey: 'bush', x: 100, y: 300, width: 40, height: 30, zOrder: -10 });
    expect(resolveAssetWorldZIndex(bgDecal, 640, 360)).toBe(-10);
  });
});

describe('HTTP API и RBAC редактора сцен', () => {
  async function startServer() {
    const dir = mkdtempSync(path.join(tmpdir(), 'chatscene-scenes-'));
    const store = new SceneStore({ dataDir: dir });
    const secret = 's'.repeat(32);
    const adminToken = createSessionToken({ uid: '1', login: 'admin', name: 'Admin' }, secret, Date.now(), 60_000);
    const userToken = createSessionToken({ uid: '2', login: 'user', name: 'User' }, secret, Date.now(), 60_000);

    const handler = createSceneHttpHandler({
      store,
      adminIds: new Set(['1']),
      sessionSecret: secret,
      allowedOrigins: ['https://example.github.io'],
      allowSameOrigin: true,
    });
    const server = http.createServer((req, res) => {
      if (!handler(req, res)) {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    return {
      baseUrl,
      adminToken,
      userToken,
      close: async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  it('проверяет права админа, защиту базовых сцен, черновики/публикацию, маршруты и удаление ассетов', async () => {
    const ctx = await startServer();
    try {
      // 1. Публичная активная сцена по умолчанию — town
      const activeRes = await fetch(`${ctx.baseUrl}/api/scenes/active?route=/`);
      expect(activeRes.status).toBe(200);
      const activeJson = (await activeRes.json()) as { scene: { meta: { id: string } } };
      expect(activeJson.scene.meta.id).toBe('town');

      // 2. Без токена и с обычным пользователем /api/admin/scenes запрещён
      const unauth = await fetch(`${ctx.baseUrl}/api/admin/scenes`);
      expect(unauth.status).toBe(401);

      const nonAdmin = await fetch(`${ctx.baseUrl}/api/admin/scenes`, {
        headers: { authorization: `Bearer ${ctx.userToken}` },
      });
      expect(nonAdmin.status).toBe(403);

      // 3. Базовые сцены защищены от изменения и удаления на сервере
      const editBuiltin = await fetch(`${ctx.baseUrl}/api/admin/scenes/winter/draft`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(BUILTIN_WINTER_SCENE),
      });
      expect(editBuiltin.status).toBe(403);

      const delBuiltin = await fetch(`${ctx.baseUrl}/api/admin/scenes/winter`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${ctx.adminToken}` },
      });
      expect(delBuiltin.status).toBe(403);

      // 4. Загрузка ассета (SVG)
      const uploadRes = await fetch(`${ctx.baseUrl}/api/admin/assets/upload`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'custom-sign.svg',
          mime: 'image/svg+xml',
          dataBase64: Buffer.from('<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="12" fill="#ff0000" /><script>alert(1)</script></svg>').toString('base64'),
        }),
      });
      expect(uploadRes.status).toBe(201);
      const { asset } = (await uploadRes.json()) as { asset: { id: string; url: string } };
      expect(asset.url).toMatch(/^\/api\/scene-assets\/uploads\/.+\.svg$/);

      // Проверка CSP заголовка для SVG
      const assetFileRes = await fetch(`${ctx.baseUrl}${asset.url}`);
      expect(assetFileRes.status).toBe(200);
      expect(assetFileRes.headers.get('content-security-policy')).toContain('sandbox');
      expect(await assetFileRes.text()).not.toContain('<script>');

      // 5. Дублирование winter, редактирование черновика (вставляем загруженный ассет)
      const dupRes = await fetch(`${ctx.baseUrl}/api/admin/scenes`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'duplicate', sourceId: 'winter', name: 'Зима 2' }),
      });
      expect(dupRes.status).toBe(201);
      const { scene: copySummary } = (await dupRes.json()) as { scene: { id: string } };

      const draftGet = await fetch(`${ctx.baseUrl}/api/admin/scenes/${copySummary.id}`, {
        headers: { authorization: `Bearer ${ctx.adminToken}` },
      });
      const { draft } = (await draftGet.json()) as { draft: typeof BUILTIN_WINTER_SCENE };
      draft.assets.push({
        id: 'uploaded-1',
        name: 'Вывеска',
        kind: 'upload',
        assetKey: asset.url,
        unit: 'px',
        anchor: 'center',
        x: 160,
        y: 120,
        width: 32,
        height: 32,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        opacity: 1,
        flipX: false,
        flipY: false,
        hidden: false,
        locked: false,
        zOrder: 300,
      });

      const saveDraftRes = await fetch(`${ctx.baseUrl}/api/admin/scenes/${copySummary.id}/draft`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(draft),
      });
      expect(saveDraftRes.status).toBe(200);

      // До публикации копия не доступна публично и не может быть назначена на маршрут
      const pubBefore = await fetch(`${ctx.baseUrl}/api/scenes/${copySummary.id}/published`);
      expect(pubBefore.status).toBe(404);

      const routeUnpub = await fetch(`${ctx.baseUrl}/api/admin/scene-routes`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          defaultSceneId: 'town',
          routes: [{ route: '/winter2', label: 'Зима 2', sceneId: copySummary.id }],
        }),
      });
      expect(routeUnpub.status).toBe(400);

      // Удаление используемого ассета без force -> 409; с ?force=1 -> 200
      const delAssetConflict = await fetch(`${ctx.baseUrl}/api/admin/assets/${asset.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${ctx.adminToken}` },
      });
      expect(delAssetConflict.status).toBe(409);

      // 6. Публикация сцены и назначение на маршрут /winter2
      const pubRes = await fetch(`${ctx.baseUrl}/api/admin/scenes/${copySummary.id}/publish`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ctx.adminToken}` },
      });
      expect(pubRes.status).toBe(200);

      const pubAfter = await fetch(`${ctx.baseUrl}/api/scenes/${copySummary.id}/published`);
      expect(pubAfter.status).toBe(200);

      const routeOk = await fetch(`${ctx.baseUrl}/api/admin/scene-routes`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          defaultSceneId: 'town',
          routes: [{ route: '/winter2', label: 'Зима 2', sceneId: copySummary.id }],
        }),
      });
      expect(routeOk.status).toBe(200);

      const resolved = await fetch(`${ctx.baseUrl}/api/scenes/active?route=/winter2`);
      const resolvedJson = (await resolved.json()) as { scene: { meta: { id: string } } };
      expect(resolvedJson.scene.meta.id).toBe(copySummary.id);

      const delAssetForce = await fetch(`${ctx.baseUrl}/api/admin/assets/${asset.id}?force=1`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${ctx.adminToken}` },
      });
      expect(delAssetForce.status).toBe(200);
    } finally {
      await ctx.close();
    }
  });

  it('обрабатывает CORS и OPTIONS preflight для разрешённых и сторонних origin без wildcard на админке', async () => {
    const ctx = await startServer();
    try {
      // Публичный маршрут отдаёт * и поддерживает OPTIONS
      const pubOpt = await fetch(`${ctx.baseUrl}/api/scenes/active`, {
        method: 'OPTIONS',
        headers: { origin: 'https://any-client.example' },
      });
      expect(pubOpt.status).toBe(204);
      expect(pubOpt.headers.get('access-control-allow-origin')).toBe('*');

      // Разрешённый origin на админском preflight OPTIONS получает 204 без Authorization и точное совпадение Origin
      const adminPreflightOk = await fetch(`${ctx.baseUrl}/api/admin/scenes`, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://example.github.io',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'authorization',
        },
      });
      expect(adminPreflightOk.status).toBe(204);
      expect(adminPreflightOk.headers.get('access-control-allow-origin')).toBe('https://example.github.io');
      expect(adminPreflightOk.headers.get('access-control-allow-headers')).toContain('Authorization');

      // Запрос с разрешённым Origin и токеном возвращает 200 и Vary: Origin
      const adminGetOk = await fetch(`${ctx.baseUrl}/api/admin/scenes`, {
        headers: {
          origin: 'https://example.github.io',
          authorization: `Bearer ${ctx.adminToken}`,
        },
      });
      expect(adminGetOk.status).toBe(200);
      expect(adminGetOk.headers.get('access-control-allow-origin')).toBe('https://example.github.io');
      expect(adminGetOk.headers.get('vary')).toContain('Origin');

      // Неразрешённый сторонний Origin отклоняется на preflight и никогда не получает *
      const adminPreflightDenied = await fetch(`${ctx.baseUrl}/api/admin/scenes`, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://evil.example',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'authorization',
        },
      });
      expect(adminPreflightDenied.status).toBe(403);
      expect(adminPreflightDenied.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await ctx.close();
    }
  });

  it('загружает свой фон JPEG/WebP с usage=background и применяет его к сцене', async () => {
    const ctx = await startServer();
    try {
      const jpgRes = await fetch(`${ctx.baseUrl}/api/admin/assets/upload`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'bg-sky.jpg',
          mime: 'image/jpeg',
          usage: 'background',
          dataBase64: makeMinimalJpeg(1280, 720).toString('base64'),
        }),
      });
      expect(jpgRes.status).toBe(201);
      const { asset: bgAsset } = (await jpgRes.json()) as {
        asset: { id: string; url: string; usage?: string; width: number; height: number };
      };
      expect(bgAsset.url).toMatch(/^\/api\/scene-assets\/uploads\/.+\.jpg$/);
      expect(bgAsset.usage).toBe('background');
      expect(bgAsset.width).toBe(1280);
      expect(bgAsset.height).toBe(720);

      const fileRes = await fetch(`${ctx.baseUrl}${bgAsset.url}`);
      expect(fileRes.status).toBe(200);
      expect(fileRes.headers.get('content-type')).toBe('image/jpeg');

      // Создаём сцену и назначаем загруженный фон -> без force=1 удалить фон нельзя
      const createRes = await fetch(`${ctx.baseUrl}/api/admin/scenes`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'blank', name: 'Свой фон' }),
      });
      expect(createRes.status).toBe(201);
      const { scene: created } = (await createRes.json()) as { scene: { id: string } };
      const draftRes = await fetch(`${ctx.baseUrl}/api/admin/scenes/${created.id}`, {
        headers: { authorization: `Bearer ${ctx.adminToken}` },
      });
      const { draft } = (await draftRes.json()) as { draft: typeof BUILTIN_TOWN_SCENE };
      draft.background = { kind: 'image', src: bgAsset.url, fit: 'cover' };
      const putRes = await fetch(`${ctx.baseUrl}/api/admin/scenes/${created.id}/draft`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(draft),
      });
      expect(putRes.status).toBe(200);

      const conflictDel = await fetch(`${ctx.baseUrl}/api/admin/assets/${bgAsset.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${ctx.adminToken}` },
      });
      expect(conflictDel.status).toBe(409);
    } finally {
      await ctx.close();
    }
  });
});
