import type { IncomingMessage, ServerResponse } from 'node:http';
import { verifySessionToken } from '../auth/token.js';
import { applyAdminCors, applyPublicCors, handleAdminPreflight } from '../net/cors.js';
import type { SkinStore } from './skinStore.js';

export interface SkinHttpOptions {
  store: SkinStore;
  adminIds: ReadonlySet<string>;
  sessionSecret: string | undefined;
  allowedOrigins?: readonly string[];
  allowSameOrigin?: boolean;
  trustProxy?: boolean;
  onCatalogChanged?: (event: { skinId: string; version: number; action: 'published' | 'reset' | 'deleted' }) => void;
  now?: () => number;
}

const MAX_SKIN_JSON_BODY = 6 * 1024 * 1024;
const MAX_PART_UPLOAD_BODY = 3 * 1024 * 1024;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  }).end(payload);
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('BODY_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function extractBearerToken(req: IncomingMessage): string | null {
  const raw = req.headers.authorization;
  if (typeof raw !== 'string') return null;
  const m = /^Bearer\s+([^\s]+)$/i.exec(raw.trim());
  return m ? m[1]! : null;
}

export function createSkinHttpHandler(opt: SkinHttpOptions): (req: IncomingMessage, res: ServerResponse) => boolean {
  const requireAdmin = (req: IncomingMessage, res: ServerResponse): boolean => {
    const token = extractBearerToken(req);
    if (!token || !opt.sessionSecret) {
      sendJson(res, 401, { error: 'Требуется авторизация' });
      return false;
    }
    const now = (opt.now ?? Date.now)();
    const session = verifySessionToken(token, opt.sessionSecret, now);
    if (!session) {
      sendJson(res, 401, { error: 'Сессия недействительна или истекла' });
      return false;
    }
    if (!opt.adminIds.has(session.uid)) {
      sendJson(res, 403, { error: 'Доступ запрещён: требуются права администратора' });
      return false;
    }
    return true;
  };

  return (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;
    const method = req.method ?? 'GET';

    // Публичная раздача метаданных каталога скинов (имена, версии, без черновиков)
    if (pathname === '/api/skins/catalog') {
      applyPublicCors(res);
      if (method === 'OPTIONS') {
        res.writeHead(204).end();
        return true;
      }
      if (method === 'GET') {
        const live = opt.store.getLiveCatalogState();
        sendJson(res, 200, {
          catalog: live.catalog,
          versions: live.versions,
          skinMeta: live.skinMeta,
        });
        return true;
      }
    }

    // Публичный опубликованный манифест скина
    const pubManifestMatch = /^\/api\/skins\/([^/]+)\/manifest\.json$/.exec(pathname);
    if (pubManifestMatch) {
      applyPublicCors(res);
      if (method === 'OPTIONS') {
        res.writeHead(204).end();
        return true;
      }
      if (method === 'GET' || method === 'HEAD') {
        let id: string;
        try {
          id = decodeURIComponent(pubManifestMatch[1]!);
        } catch {
          res.writeHead(400).end();
          return true;
        }
        const manifest = opt.store.getPublishedManifest(id);
        if (!manifest) {
          sendJson(res, 404, { error: 'Опубликованный скин не найден' });
          return true;
        }
        const payload = JSON.stringify(manifest);
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-cache',
        });
        if (method === 'HEAD') res.end();
        else res.end(payload);
        return true;
      }
    }

    // Публичный опубликованный PNG-атлас скина
    const pubAtlasMatch = /^\/api\/skins\/([^/]+)\/atlas\.png$/.exec(pathname);
    if (pubAtlasMatch) {
      applyPublicCors(res);
      if (method === 'OPTIONS') {
        res.writeHead(204).end();
        return true;
      }
      if (method === 'GET' || method === 'HEAD') {
        let id: string;
        try {
          id = decodeURIComponent(pubAtlasMatch[1]!);
        } catch {
          res.writeHead(400).end();
          return true;
        }
        const buf = opt.store.getPublishedAtlas(id);
        if (!buf) {
          res.writeHead(404).end();
          return true;
        }
        const hasVer = url.searchParams.has('v');
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': buf.length,
          'x-content-type-options': 'nosniff',
          'cache-control': hasVer ? 'public, max-age=31536000, immutable' : 'no-cache',
        });
        if (method === 'HEAD') res.end();
        else res.end(buf);
        return true;
      }
    }

    // Все административные маршруты /api/admin/skins/* требуют прав администратора
    const isSkinAdminPath = pathname === '/api/admin/skins' || pathname.startsWith('/api/admin/skins/');
    if (!isSkinAdminPath) return false;

    const cors = applyAdminCors(req, res, {
      ...(opt.allowedOrigins ? { allowedOrigins: opt.allowedOrigins } : {}),
      ...(opt.allowSameOrigin !== undefined ? { allowSameOrigin: opt.allowSameOrigin } : {}),
      ...(opt.trustProxy !== undefined ? { trustProxy: opt.trustProxy } : {}),
    });
    if (handleAdminPreflight(req, res, cors)) return true;

    if (!requireAdmin(req, res)) return true;

    if (pathname === '/api/admin/skins' && method === 'GET') {
      sendJson(res, 200, { skins: opt.store.listAllSummaries() });
      return true;
    }

    if (pathname === '/api/admin/skins' && method === 'POST') {
      void readJsonBody(req, MAX_SKIN_JSON_BODY)
        .then((body) => {
          const b = (body ?? {}) as { mode?: unknown; name?: unknown; id?: unknown; sourceId?: unknown; rawJson?: unknown };
          const name = typeof b.name === 'string' ? b.name : undefined;
          let outcome;
          if (b.mode === 'duplicate' && typeof b.sourceId === 'string') {
            outcome = opt.store.duplicateSkin(b.sourceId, name);
          } else if (b.mode === 'import' && typeof b.rawJson === 'string') {
            outcome = opt.store.importBundle(b.rawJson, name);
          } else if (b.mode === 'blank' || !b.mode) {
            outcome = opt.store.createBlank(name ?? 'Новый скин', typeof b.id === 'string' ? b.id : undefined);
          } else {
            sendJson(res, 400, { error: 'Некорректный режим создания скина' });
            return;
          }
          if (!outcome.ok) {
            sendJson(res, outcome.status, { error: outcome.error, details: outcome.details });
            return;
          }
          sendJson(res, 201, { skin: outcome.data });
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error && err.message === 'BODY_TOO_LARGE' ? 'Слишком большой файл скина' : 'Некорректный JSON';
          sendJson(res, 400, { error: msg });
        });
      return true;
    }

    if (pathname === '/api/admin/skins/validate-part' && method === 'POST') {
      void readJsonBody(req, MAX_PART_UPLOAD_BODY)
        .then((body) => {
          const b = (body ?? {}) as { mime?: string; dataBase64?: string };
          const outcome = opt.store.validatePartUpload({ mime: b.mime ?? '', dataBase64: b.dataBase64 ?? '' });
          if (!outcome.ok) {
            sendJson(res, outcome.status, { error: outcome.error });
            return;
          }
          sendJson(res, 200, outcome.data);
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error && err.message === 'BODY_TOO_LARGE' ? 'Файл слишком большой' : 'Ошибка чтения файла';
          sendJson(res, 400, { error: msg });
        });
      return true;
    }

    const draftAtlasMatch = /^\/api\/admin\/skins\/([^/]+)\/draft-atlas\.png$/.exec(pathname);
    if (draftAtlasMatch && (method === 'GET' || method === 'HEAD')) {
      const id = decodeURIComponent(draftAtlasMatch[1]!);
      const buf = opt.store.getDraftAtlas(id);
      if (!buf) {
        res.writeHead(404).end();
        return true;
      }
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': buf.length,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      });
      if (method === 'HEAD') res.end();
      else res.end(buf);
      return true;
    }

    const exportMatch = /^\/api\/admin\/skins\/([^/]+)\/export$/.exec(pathname);
    if (exportMatch && method === 'GET') {
      const id = decodeURIComponent(exportMatch[1]!);
      const outcome = opt.store.exportBundle(id);
      if (!outcome.ok) {
        sendJson(res, outcome.status, { error: outcome.error });
        return true;
      }
      sendJson(res, 200, outcome.data);
      return true;
    }

    const draftSaveMatch = /^\/api\/admin\/skins\/([^/]+)\/draft$/.exec(pathname);
    if (draftSaveMatch && method === 'PUT') {
      const id = decodeURIComponent(draftSaveMatch[1]!);
      void readJsonBody(req, MAX_SKIN_JSON_BODY)
        .then((body) => {
          const b = (body ?? {}) as { doc?: unknown; atlasPngBase64?: string };
          const outcome = opt.store.saveDraft(id, { doc: b.doc ?? body, atlasPngBase64: b.atlasPngBase64 });
          if (!outcome.ok) {
            sendJson(res, outcome.status, { error: outcome.error, details: outcome.details });
            return;
          }
          sendJson(res, 200, outcome.data);
        })
        .catch(() => sendJson(res, 400, { error: 'Некорректный JSON или слишком большой атлас' }));
      return true;
    }

    const publishMatch = /^\/api\/admin\/skins\/([^/]+)\/publish$/.exec(pathname);
    if (publishMatch && method === 'POST') {
      const id = decodeURIComponent(publishMatch[1]!);
      const outcome = opt.store.publishSkin(id);
      if (!outcome.ok) {
        sendJson(res, outcome.status, { error: outcome.error, details: outcome.details });
        return true;
      }
      opt.onCatalogChanged?.({ skinId: id, version: outcome.data.version, action: 'published' });
      sendJson(res, 200, outcome.data);
      return true;
    }

    const resetMatch = /^\/api\/admin\/skins\/([^/]+)\/reset$/.exec(pathname);
    if (resetMatch && method === 'POST') {
      const id = decodeURIComponent(resetMatch[1]!);
      const outcome = opt.store.resetBuiltinSkin(id);
      if (!outcome.ok) {
        sendJson(res, outcome.status, { error: outcome.error });
        return true;
      }
      opt.onCatalogChanged?.({ skinId: id, version: outcome.data.version, action: 'reset' });
      sendJson(res, 200, outcome.data);
      return true;
    }

    const renameMatch = /^\/api\/admin\/skins\/([^/]+)\/rename$/.exec(pathname);
    if (renameMatch && method === 'POST') {
      const id = decodeURIComponent(renameMatch[1]!);
      void readJsonBody(req, 16 * 1024)
        .then((body) => {
          const b = (body ?? {}) as { name?: unknown };
          const outcome = opt.store.renameSkin(id, typeof b.name === 'string' ? b.name : '');
          if (!outcome.ok) {
            sendJson(res, outcome.status, { error: outcome.error });
            return;
          }
          sendJson(res, 200, { summary: outcome.data });
        })
        .catch(() => sendJson(res, 400, { error: 'Некорректный JSON' }));
      return true;
    }

    const skinMatch = /^\/api\/admin\/skins\/([^/]+)$/.exec(pathname);
    if (skinMatch && method === 'GET') {
      const id = decodeURIComponent(skinMatch[1]!);
      const data = opt.store.getDraftOrBuiltin(id);
      if (!data) {
        sendJson(res, 404, { error: 'Скин не найден' });
        return true;
      }
      sendJson(res, 200, data);
      return true;
    }
    if (skinMatch && method === 'DELETE') {
      const id = decodeURIComponent(skinMatch[1]!);
      const outcome = opt.store.deleteSkin(id);
      if (!outcome.ok) {
        sendJson(res, outcome.status, { error: outcome.error });
        return true;
      }
      opt.onCatalogChanged?.({ skinId: id, version: outcome.data.version, action: 'deleted' });
      sendJson(res, 200, { ok: true });
      return true;
    }

    sendJson(res, 404, { error: 'Маршрут не найден' });
    return true;
  };
}
