import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SceneDocument, SceneRouteConfig } from '@chatscene/shared';
import { verifySessionToken } from '../auth/token.js';
import { applyAdminCors, applyPublicCors, handleAdminPreflight } from '../net/cors.js';
import type { SceneStore } from './sceneStore.js';

export interface SceneHttpOptions {
  store: SceneStore;
  adminIds: ReadonlySet<string>;
  sessionSecret: string | undefined;
  allowedOrigins?: readonly string[];
  allowSameOrigin?: boolean;
  trustProxy?: boolean;
  onScenePublished?: (doc: SceneDocument, routes: SceneRouteConfig) => void;
  onRoutesUpdated?: (routes: SceneRouteConfig) => void;
  now?: () => number;
}

const MAX_JSON_BODY = 3 * 1024 * 1024;
const MAX_UPLOAD_BODY = 7.5 * 1024 * 1024;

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

export function createSceneHttpHandler(opt: SceneHttpOptions): (req: IncomingMessage, res: ServerResponse) => boolean {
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

    // Публичная раздача загруженных ассетов с безопасными заголовками
    const uploadMatch = /^\/api\/scene-assets\/uploads\/([^/]+)$/.exec(pathname);
    if (uploadMatch) {
      applyPublicCors(res);
      if (method === 'OPTIONS') {
        res.writeHead(204).end();
        return true;
      }
      if (method === 'GET' || method === 'HEAD') {
        let filename: string;
        try {
          filename = decodeURIComponent(uploadMatch[1]!);
        } catch {
          res.writeHead(400).end();
          return true;
        }
        const file = opt.store.readUploadedFile(filename);
        if (!file) {
          res.writeHead(404).end();
          return true;
        }
        const headers: Record<string, string | number> = {
          'content-type': file.mime,
          'content-length': file.buffer.length,
          'x-content-type-options': 'nosniff',
          'cache-control': 'public, max-age=86400',
        };
        if (file.mime.startsWith('image/svg+xml')) {
          headers['content-security-policy'] = "default-src 'none'; sandbox";
        }
        res.writeHead(200, headers);
        if (method === 'HEAD') res.end();
        else res.end(file.buffer);
        return true;
      }
    }

    // Публичные опубликованные сцены (черновики не возвращаются)
    if (pathname === '/api/scenes/active') {
      applyPublicCors(res);
      if (method === 'OPTIONS') {
        res.writeHead(204).end();
        return true;
      }
      if (method === 'GET') {
        const route = url.searchParams.get('route') ?? '/';
        const scene = opt.store.resolveSceneForRoute(route);
        sendJson(res, 200, { scene, routes: opt.store.getRoutes() });
        return true;
      }
    }

    if (pathname === '/api/scenes/published') {
      applyPublicCors(res);
      if (method === 'OPTIONS') {
        res.writeHead(204).end();
        return true;
      }
      if (method === 'GET') {
        sendJson(res, 200, { scenes: opt.store.listPublishedSummaries(), routes: opt.store.getRoutes() });
        return true;
      }
    }

    const pubMatch = /^\/api\/scenes\/([^/]+)\/published$/.exec(pathname);
    if (pubMatch) {
      applyPublicCors(res);
      if (method === 'OPTIONS') {
        res.writeHead(204).end();
        return true;
      }
      if (method === 'GET') {
        const id = decodeURIComponent(pubMatch[1]!);
        const scene = opt.store.getPublishedScene(id);
        if (!scene) {
          sendJson(res, 404, { error: 'Опубликованная сцена не найдена' });
          return true;
        }
        sendJson(res, 200, { scene });
        return true;
      }
    }

    // Все административные маршруты сцен/ассетов/маршрутов защищены строгой проверкой прав администратора
    const isSceneAdminPath =
      pathname === '/api/admin/scenes' ||
      pathname.startsWith('/api/admin/scenes/') ||
      pathname === '/api/admin/scene-routes' ||
      pathname === '/api/admin/assets' ||
      pathname.startsWith('/api/admin/assets/');
    if (!isSceneAdminPath) return false;

    const cors = applyAdminCors(req, res, {
      ...(opt.allowedOrigins ? { allowedOrigins: opt.allowedOrigins } : {}),
      ...(opt.allowSameOrigin !== undefined ? { allowSameOrigin: opt.allowSameOrigin } : {}),
      ...(opt.trustProxy !== undefined ? { trustProxy: opt.trustProxy } : {}),
    });
    if (handleAdminPreflight(req, res, cors)) return true;

    if (!requireAdmin(req, res)) return true;

    if (pathname === '/api/admin/scenes' && method === 'GET') {
      sendJson(res, 200, { scenes: opt.store.listAllSummaries(), routes: opt.store.getRoutes() });
      return true;
    }

    if (pathname === '/api/admin/scenes' && method === 'POST') {
      void readJsonBody(req, MAX_JSON_BODY)
        .then((body) => {
          const b = (body ?? {}) as { mode?: unknown; name?: unknown; sourceId?: unknown; rawJson?: unknown; doc?: unknown };
          const name = typeof b.name === 'string' ? b.name : undefined;
          let outcome;
          if (b.mode === 'duplicate' && typeof b.sourceId === 'string') {
            outcome = opt.store.duplicateScene(b.sourceId, name);
          } else if (b.mode === 'import' && (typeof b.rawJson === 'string' || (b.doc !== undefined && b.doc !== null))) {
            const rawJson = typeof b.rawJson === 'string' ? b.rawJson : JSON.stringify(b.doc);
            outcome = opt.store.importScene(rawJson, name);
          } else if (b.mode === 'blank' || !b.mode) {
            outcome = opt.store.createBlank(name ?? 'Новая сцена');
          } else {
            sendJson(res, 400, { error: 'Некорректный режим создания сцены' });
            return;
          }
          if (!outcome.ok) {
            sendJson(res, outcome.status, { error: outcome.error, details: outcome.details });
            return;
          }
          const created = opt.store.getDraftOrBuiltin(outcome.data.id);
          sendJson(res, 201, {
            scene: outcome.data,
            summary: outcome.data,
            draft: created?.draft ?? outcome.data.previewDoc,
          });
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error && err.message === 'BODY_TOO_LARGE' ? 'Слишком большой JSON' : 'Некорректный JSON';
          sendJson(res, 400, { error: msg });
        });
      return true;
    }

    if (pathname === '/api/admin/scene-routes' && method === 'GET') {
      sendJson(res, 200, { routes: opt.store.getRoutes() });
      return true;
    }

    if (pathname === '/api/admin/scene-routes' && method === 'PUT') {
      void readJsonBody(req, 256 * 1024)
        .then((body) => {
          const outcome = opt.store.updateRoutes(body as SceneRouteConfig);
          if (!outcome.ok) {
            sendJson(res, outcome.status, { error: outcome.error });
            return;
          }
          opt.onRoutesUpdated?.(outcome.data);
          sendJson(res, 200, { routes: outcome.data });
        })
        .catch(() => sendJson(res, 400, { error: 'Некорректный JSON маршрутов' }));
      return true;
    }

    if (pathname === '/api/admin/assets' && method === 'GET') {
      sendJson(res, 200, { assets: opt.store.listCustomAssets() });
      return true;
    }

    if (pathname === '/api/admin/assets/upload' && method === 'POST') {
      void readJsonBody(req, MAX_UPLOAD_BODY)
        .then((body) => {
          const b = (body ?? {}) as { name?: string; mime?: string; dataBase64?: string; contentBase64?: string; usage?: unknown };
          const outcome = opt.store.uploadAsset({
            name: b.name ?? 'asset',
            mime: b.mime ?? '',
            dataBase64: b.dataBase64 ?? b.contentBase64 ?? '',
            usage: b.usage === 'background' ? 'background' : 'asset',
          });
          if (!outcome.ok) {
            sendJson(res, outcome.status, { error: outcome.error });
            return;
          }
          sendJson(res, 201, { asset: outcome.data });
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error && err.message === 'BODY_TOO_LARGE' ? 'Файл превышает максимальный размер' : 'Ошибка загрузки файла';
          sendJson(res, 400, { error: msg });
        });
      return true;
    }

    const delAssetMatch = /^\/api\/admin\/assets\/([^/]+)$/.exec(pathname);
    if (delAssetMatch && method === 'DELETE') {
      const id = decodeURIComponent(delAssetMatch[1]!);
      const force = url.searchParams.get('force') === '1';
      const outcome = opt.store.deleteAsset(id, force);
      if (!outcome.ok) {
        sendJson(res, outcome.status, { error: outcome.error, inUseBy: outcome.inUseBy });
        return true;
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    const sceneDraftMatch = /^\/api\/admin\/scenes\/([^/]+)\/draft$/.exec(pathname);
    if (sceneDraftMatch && method === 'PUT') {
      const id = decodeURIComponent(sceneDraftMatch[1]!);
      void readJsonBody(req, MAX_JSON_BODY)
        .then((body) => {
          const rawDoc = body && typeof body === 'object' && 'doc' in body ? (body as { doc: unknown }).doc : body;
          const outcome = opt.store.saveDraft(id, rawDoc);
          if (!outcome.ok) {
            sendJson(res, outcome.status, { error: outcome.error, details: outcome.details });
            return;
          }
          sendJson(res, 200, outcome.data);
        })
        .catch(() => sendJson(res, 400, { error: 'Некорректный JSON сцены' }));
      return true;
    }

    const scenePubMatch = /^\/api\/admin\/scenes\/([^/]+)\/publish$/.exec(pathname);
    if (scenePubMatch && method === 'POST') {
      const id = decodeURIComponent(scenePubMatch[1]!);
      const outcome = opt.store.publishScene(id);
      if (!outcome.ok) {
        sendJson(res, outcome.status, { error: outcome.error, details: outcome.details });
        return true;
      }
      opt.onScenePublished?.(outcome.data.published, opt.store.getRoutes());
      sendJson(res, 200, outcome.data);
      return true;
    }

    const sceneRenameMatch = /^\/api\/admin\/scenes\/([^/]+)\/rename$/.exec(pathname);
    if (sceneRenameMatch && method === 'POST') {
      const id = decodeURIComponent(sceneRenameMatch[1]!);
      void readJsonBody(req, 16 * 1024)
        .then((body) => {
          const b = (body ?? {}) as { name?: unknown };
          const outcome = opt.store.renameScene(id, typeof b.name === 'string' ? b.name : '');
          if (!outcome.ok) {
            sendJson(res, outcome.status, { error: outcome.error });
            return;
          }
          sendJson(res, 200, { summary: outcome.data });
        })
        .catch(() => sendJson(res, 400, { error: 'Некорректный JSON' }));
      return true;
    }

    const sceneMatch = /^\/api\/admin\/scenes\/([^/]+)$/.exec(pathname);
    if (sceneMatch && method === 'GET') {
      const id = decodeURIComponent(sceneMatch[1]!);
      const data = opt.store.getDraftOrBuiltin(id);
      if (!data) {
        sendJson(res, 404, { error: 'Сцена не найдена' });
        return true;
      }
      sendJson(res, 200, { id, isBuiltin: data.draft.meta.isBuiltin, ...data });
      return true;
    }
    if (sceneMatch && method === 'DELETE') {
      const id = decodeURIComponent(sceneMatch[1]!);
      const outcome = opt.store.deleteScene(id);
      if (!outcome.ok) {
        sendJson(res, outcome.status, { error: outcome.error });
        return true;
      }
      opt.onRoutesUpdated?.(outcome.data.routes);
      sendJson(res, 200, { ok: true, routes: outcome.data.routes });
      return true;
    }

    sendJson(res, 404, { error: 'Маршрут не найден' });
    return true;
  };
}
