import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_SCENES,
  BUILTIN_SCENE_LIST,
  cloneSceneDocument,
  createBlankSceneDocument,
  isValidSceneId,
  migrateSceneDocument,
  parseSceneDocumentJson,
  type CustomAssetEntry,
  type SceneDocument,
  type SceneRouteConfig,
  type SceneSummary,
} from '@chatscene/shared';
import { MAX_PNG_UPLOAD_BYTES, MAX_SVG_UPLOAD_BYTES, sanitizeSvgText, validatePngBuffer } from './sanitize.js';

interface StoredCustomScene {
  draft: SceneDocument;
  published: SceneDocument | null;
}

interface PersistedState {
  scenes: StoredCustomScene[];
  routes: SceneRouteConfig;
  assets: CustomAssetEntry[];
}

export interface SceneStoreResult<T> {
  ok: true;
  data: T;
}

export interface SceneStoreError {
  ok: false;
  status: number;
  error: string;
  details?: string[];
  inUseBy?: string[];
}

export type StoreOutcome<T> = SceneStoreResult<T> | SceneStoreError;

export function slugifySceneId(name: string, existingIds: ReadonlySet<string>): string {
  const translit: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
    х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  };
  let slug = '';
  for (const ch of name.toLowerCase()) {
    if (ch in translit) slug += translit[ch];
    else if (/[a-z0-9]/.test(ch)) slug += ch;
    else if (slug.length > 0 && !slug.endsWith('_')) slug += '_';
  }
  slug = slug.replace(/^_+|_+$/g, '').slice(0, 42) || 'scene';
  if (!existingIds.has(slug)) return slug;
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${slug}_${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `scene_${Date.now()}`;
}

export function normalizeRoutePath(raw: string): string {
  const s = raw.trim();
  if (!s || s === '/') return '/';
  const clean = s.startsWith('/') ? s : `/${s}`;
  return clean.replace(/\/+$/, '') || '/';
}

export class SceneStore {
  private readonly custom = new Map<string, StoredCustomScene>();
  private readonly assets = new Map<string, CustomAssetEntry>();
  private readonly memoryUploads = new Map<string, Buffer>();
  private routes: SceneRouteConfig;
  private readonly dataDir: string | null;
  private readonly uploadsDir: string | null;

  constructor(options: { dataDir?: string | null; defaultSceneId?: string; builtinOverrides?: Record<string, SceneDocument> } = {}) {
    const defaultId = options.defaultSceneId && BUILTIN_SCENES[options.defaultSceneId] ? options.defaultSceneId : 'town';
    this.routes = {
      defaultSceneId: defaultId,
      routes: [
        { route: '/', label: 'Главная страница', sceneId: defaultId },
        { route: '/winter', label: 'Зимний раздел', sceneId: 'winter' },
        { route: '/park', label: 'Парковый раздел', sceneId: 'park' },
      ],
    };
    this.dataDir = options.dataDir ? path.resolve(options.dataDir) : null;
    this.uploadsDir = this.dataDir ? path.join(this.dataDir, 'uploads') : null;
    if (this.dataDir && this.uploadsDir) {
      mkdirSync(this.dataDir, { recursive: true });
      mkdirSync(this.uploadsDir, { recursive: true });
      this.loadFromDisk();
    }
  }

  private stateFilePath(): string | null {
    return this.dataDir ? path.join(this.dataDir, 'scenes.json') : null;
  }

  private loadFromDisk(): void {
    const file = this.stateFilePath();
    if (!file || !existsSync(file)) return;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<PersistedState>;
      if (Array.isArray(parsed.scenes)) {
        for (const item of parsed.scenes) {
          if (!item?.draft) continue;
          const dRes = migrateSceneDocument(item.draft);
          if (!dRes.ok || dRes.doc.meta.isBuiltin || BUILTIN_SCENES[dRes.doc.meta.id]) continue;
          let pubDoc: SceneDocument | null = null;
          if (item.published) {
            const pRes = migrateSceneDocument(item.published);
            if (pRes.ok) pubDoc = { ...pRes.doc, meta: { ...pRes.doc.meta, isBuiltin: false } };
          }
          this.custom.set(dRes.doc.meta.id, {
            draft: { ...dRes.doc, meta: { ...dRes.doc.meta, isBuiltin: false } },
            published: pubDoc,
          });
        }
      }
      if (Array.isArray(parsed.assets)) {
        for (const a of parsed.assets) {
          if (a && typeof a.id === 'string' && typeof a.url === 'string') {
            this.assets.set(a.id, a);
          }
        }
      }
      if (parsed.routes && typeof parsed.routes.defaultSceneId === 'string') {
        const def = this.getPublishedScene(parsed.routes.defaultSceneId)
          ? parsed.routes.defaultSceneId
          : this.routes.defaultSceneId;
        const routeList = Array.isArray(parsed.routes.routes)
          ? parsed.routes.routes
              .filter((r) => r && typeof r.route === 'string' && typeof r.sceneId === 'string' && this.getPublishedScene(r.sceneId))
              .map((r) => ({
                route: normalizeRoutePath(r.route),
                label: typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 60) : normalizeRoutePath(r.route),
                sceneId: r.sceneId,
              }))
          : this.routes.routes;
        this.routes = { defaultSceneId: def, routes: routeList };
      }
    } catch (err) {
      console.warn('[scenes] ошибка чтения сохранённых сцен:', err instanceof Error ? err.message : err);
    }
  }

  private saveToDisk(): void {
    const file = this.stateFilePath();
    if (!file) return;
    const payload: PersistedState = {
      scenes: [...this.custom.values()],
      routes: this.routes,
      assets: [...this.assets.values()],
    };
    writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  }

  private allIds(): Set<string> {
    const ids = new Set<string>(Object.keys(BUILTIN_SCENES));
    for (const id of this.custom.keys()) ids.add(id);
    return ids;
  }

  private makeSummary(doc: SceneDocument, hasDraft: boolean, published: SceneDocument | null): SceneSummary {
    return {
      id: doc.meta.id,
      name: doc.meta.name,
      description: doc.meta.description,
      isBuiltin: doc.meta.isBuiltin,
      ...(doc.meta.basedOn ? { basedOn: doc.meta.basedOn } : {}),
      hasDraft,
      isPublished: published !== null,
      createdAt: doc.meta.createdAt,
      updatedAt: doc.meta.updatedAt,
      publishedAt: published?.meta.publishedAt ?? doc.meta.publishedAt,
      previewDoc: JSON.parse(JSON.stringify(doc)) as SceneDocument,
    };
  }

  listAllSummaries(): SceneSummary[] {
    const list: SceneSummary[] = BUILTIN_SCENE_LIST.map((b) => this.makeSummary(b, false, b));
    for (const entry of this.custom.values()) {
      const hasDraft = entry.published === null || JSON.stringify(entry.draft) !== JSON.stringify(entry.published);
      list.push(this.makeSummary(entry.draft, hasDraft, entry.published));
    }
    return list;
  }

  listPublishedSummaries(): SceneSummary[] {
    const list: SceneSummary[] = BUILTIN_SCENE_LIST.map((b) => this.makeSummary(b, false, b));
    for (const entry of this.custom.values()) {
      if (entry.published) {
        list.push(this.makeSummary(entry.published, false, entry.published));
      }
    }
    return list;
  }

  getDraftOrBuiltin(id: string): { draft: SceneDocument; published: SceneDocument | null; summary: SceneSummary } | null {
    const builtin = BUILTIN_SCENES[id];
    if (builtin) {
      const cloned = JSON.parse(JSON.stringify(builtin)) as SceneDocument;
      return { draft: cloned, published: cloned, summary: this.makeSummary(cloned, false, cloned) };
    }
    const entry = this.custom.get(id);
    if (!entry) return null;
    const hasDraft = entry.published === null || JSON.stringify(entry.draft) !== JSON.stringify(entry.published);
    return {
      draft: JSON.parse(JSON.stringify(entry.draft)) as SceneDocument,
      published: entry.published ? (JSON.parse(JSON.stringify(entry.published)) as SceneDocument) : null,
      summary: this.makeSummary(entry.draft, hasDraft, entry.published),
    };
  }

  getPublishedScene(id: string): SceneDocument | null {
    const builtin = BUILTIN_SCENES[id];
    if (builtin) return JSON.parse(JSON.stringify(builtin)) as SceneDocument;
    const entry = this.custom.get(id);
    if (!entry?.published) return null;
    return JSON.parse(JSON.stringify(entry.published)) as SceneDocument;
  }

  getRoutes(): SceneRouteConfig {
    return {
      defaultSceneId: this.routes.defaultSceneId,
      routes: this.routes.routes.map((r) => ({ ...r })),
    };
  }

  resolveSceneForRoute(routePath?: string): SceneDocument {
    if (routePath) {
      const norm = normalizeRoutePath(routePath);
      const match = this.routes.routes.find((r) => normalizeRoutePath(r.route) === norm);
      if (match) {
        const doc = this.getPublishedScene(match.sceneId);
        if (doc) return doc;
      }
    }
    return this.getPublishedScene(this.routes.defaultSceneId) ?? JSON.parse(JSON.stringify(BUILTIN_SCENES.town)) as SceneDocument;
  }

  setDefaultSceneId(sceneId: string): StoreOutcome<SceneRouteConfig> {
    if (!this.getPublishedScene(sceneId)) {
      return { ok: false, status: 400, error: 'Назначить по умолчанию можно только опубликованную сцену' };
    }
    this.routes.defaultSceneId = sceneId;
    const rootRoute = this.routes.routes.find((r) => normalizeRoutePath(r.route) === '/');
    if (rootRoute) rootRoute.sceneId = sceneId;
    this.saveToDisk();
    return { ok: true, data: this.getRoutes() };
  }

  updateRoutes(next: SceneRouteConfig): StoreOutcome<SceneRouteConfig> {
    if (!next || !isValidSceneId(next.defaultSceneId) || !this.getPublishedScene(next.defaultSceneId)) {
      return { ok: false, status: 400, error: 'Сцена по умолчанию должна быть опубликована' };
    }
    if (!Array.isArray(next.routes) || next.routes.length > 32) {
      return { ok: false, status: 400, error: 'Некорректный список маршрутов' };
    }
    const seen = new Set<string>();
    const cleaned = [];
    for (const r of next.routes) {
      if (!r || typeof r.route !== 'string' || typeof r.sceneId !== 'string') {
        return { ok: false, status: 400, error: 'Некорректная запись маршрута' };
      }
      const route = normalizeRoutePath(r.route);
      if (route.length > 80 || /\s/.test(route)) {
        return { ok: false, status: 400, error: `Некорректный путь маршрута: ${r.route}` };
      }
      if (seen.has(route)) {
        return { ok: false, status: 400, error: `Дублирующийся маршрут: ${route}` };
      }
      seen.add(route);
      if (!this.getPublishedScene(r.sceneId)) {
        return { ok: false, status: 400, error: `Маршрут ${route}: сцена "${r.sceneId}" не опубликована` };
      }
      const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 60) : route;
      cleaned.push({ route, label, sceneId: r.sceneId });
    }
    this.routes = { defaultSceneId: next.defaultSceneId, routes: cleaned };
    this.saveToDisk();
    return { ok: true, data: this.getRoutes() };
  }

  createBlank(name: string): StoreOutcome<SceneSummary> {
    const cleanName = name.trim().slice(0, 80) || 'Новая сцена';
    const id = slugifySceneId(cleanName, this.allIds());
    const doc = createBlankSceneDocument(id, cleanName, Date.now());
    this.custom.set(id, { draft: doc, published: null });
    this.saveToDisk();
    return { ok: true, data: this.makeSummary(doc, true, null) };
  }

  duplicateScene(sourceId: string, name?: string): StoreOutcome<SceneSummary> {
    const src = this.getDraftOrBuiltin(sourceId);
    if (!src) {
      return { ok: false, status: 404, error: 'Исходная сцена не найдена' };
    }
    const cleanName = (name?.trim() || `${src.draft.meta.name} (копия)`).slice(0, 80);
    const id = slugifySceneId(cleanName, this.allIds());
    const copy = cloneSceneDocument(src.draft, {
      id,
      name: cleanName,
      isBuiltin: false,
      basedOn: src.draft.meta.id,
      now: Date.now(),
    });
    this.custom.set(id, { draft: copy, published: null });
    this.saveToDisk();
    return { ok: true, data: this.makeSummary(copy, true, null) };
  }

  importScene(jsonText: string, customName?: string): StoreOutcome<SceneSummary> {
    if (typeof jsonText !== 'string' || Buffer.byteLength(jsonText, 'utf8') > 2 * 1024 * 1024) {
      return { ok: false, status: 400, error: 'JSON-файл слишком большой или пуст' };
    }
    const parsed = parseSceneDocumentJson(jsonText);
    if (!parsed.ok) {
      return {
        ok: false,
        status: 400,
        error: parsed.errors[0] ?? 'Некорректный JSON сцены',
        details: parsed.errors,
      };
    }
    const name = (customName?.trim() || parsed.doc.meta.name || 'Импортированная сцена').slice(0, 80);
    const id = slugifySceneId(parsed.doc.meta.id || name, this.allIds());
    const imported = cloneSceneDocument(parsed.doc, {
      id,
      name,
      isBuiltin: false,
      now: Date.now(),
    });
    this.custom.set(id, { draft: imported, published: null });
    this.saveToDisk();
    return { ok: true, data: this.makeSummary(imported, true, null) };
  }

  saveDraft(id: string, rawDoc: unknown): StoreOutcome<{ summary: SceneSummary; draft: SceneDocument }> {
    if (BUILTIN_SCENES[id]) {
      return { ok: false, status: 403, error: 'Базовые сцены нельзя изменять — создайте копию' };
    }
    const entry = this.custom.get(id);
    if (!entry) {
      return { ok: false, status: 404, error: 'Сцена не найдена' };
    }
    const res = migrateSceneDocument(rawDoc);
    if (!res.ok) {
      return { ok: false, status: 400, error: res.errors[0] ?? 'Ошибка валидации сцены', details: res.errors };
    }
    const now = Date.now();
    const draft: SceneDocument = {
      ...res.doc,
      meta: {
        ...res.doc.meta,
        id,
        isBuiltin: false,
        createdAt: entry.draft.meta.createdAt,
        updatedAt: now,
        publishedAt: entry.published?.meta.publishedAt ?? null,
      },
    };
    entry.draft = draft;
    this.saveToDisk();
    const hasDraft = entry.published === null || JSON.stringify(entry.draft) !== JSON.stringify(entry.published);
    return {
      ok: true,
      data: {
        summary: this.makeSummary(draft, hasDraft, entry.published),
        draft: JSON.parse(JSON.stringify(draft)) as SceneDocument,
      },
    };
  }

  renameScene(id: string, nextName: string): StoreOutcome<SceneSummary> {
    if (BUILTIN_SCENES[id]) {
      return { ok: false, status: 403, error: 'Базовые сцены нельзя переименовывать' };
    }
    const entry = this.custom.get(id);
    if (!entry) {
      return { ok: false, status: 404, error: 'Сцена не найдена' };
    }
    const clean = nextName.trim().slice(0, 80);
    if (!clean) {
      return { ok: false, status: 400, error: 'Название сцены не может быть пустым' };
    }
    entry.draft.meta.name = clean;
    entry.draft.meta.updatedAt = Date.now();
    this.saveToDisk();
    const hasDraft = entry.published === null || JSON.stringify(entry.draft) !== JSON.stringify(entry.published);
    return { ok: true, data: this.makeSummary(entry.draft, hasDraft, entry.published) };
  }

  publishScene(id: string): StoreOutcome<{ summary: SceneSummary; published: SceneDocument }> {
    if (BUILTIN_SCENES[id]) {
      return { ok: false, status: 403, error: 'Базовые сцены уже опубликованы и не изменяются' };
    }
    const entry = this.custom.get(id);
    if (!entry) {
      return { ok: false, status: 404, error: 'Сцена не найдена' };
    }
    const check = migrateSceneDocument(entry.draft);
    if (!check.ok) {
      return { ok: false, status: 400, error: check.errors[0] ?? 'Сцена содержит ошибки', details: check.errors };
    }
    const now = Date.now();
    entry.draft.meta.publishedAt = now;
    entry.draft.meta.updatedAt = now;
    entry.published = JSON.parse(JSON.stringify(entry.draft)) as SceneDocument;
    this.saveToDisk();
    return {
      ok: true,
      data: {
        summary: this.makeSummary(entry.draft, false, entry.published),
        published: JSON.parse(JSON.stringify(entry.published)) as SceneDocument,
      },
    };
  }

  deleteScene(id: string): StoreOutcome<{ routes: SceneRouteConfig }> {
    if (BUILTIN_SCENES[id]) {
      return { ok: false, status: 403, error: 'Базовые сцены нельзя удалять' };
    }
    if (!this.custom.has(id)) {
      return { ok: false, status: 404, error: 'Сцена не найдена' };
    }
    this.custom.delete(id);
    if (this.routes.defaultSceneId === id) {
      this.routes.defaultSceneId = 'town';
    }
    for (const r of this.routes.routes) {
      if (r.sceneId === id) r.sceneId = this.routes.defaultSceneId;
    }
    this.saveToDisk();
    return { ok: true, data: { routes: this.getRoutes() } };
  }

  listCustomAssets(): CustomAssetEntry[] {
    return [...this.assets.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  uploadAsset(input: { name: string; mime: string; dataBase64: string }): StoreOutcome<CustomAssetEntry> {
    if (!input || typeof input.dataBase64 !== 'string' || typeof input.mime !== 'string') {
      return { ok: false, status: 400, error: 'Некорректные данные файла' };
    }
    const cleanName = (typeof input.name === 'string' ? input.name : 'asset').trim().slice(0, 64) || 'asset';
    let rawBuf: Buffer;
    try {
      const stripped = input.dataBase64.replace(/^data:[^;]+;base64,/i, '');
      rawBuf = Buffer.from(stripped, 'base64');
    } catch {
      return { ok: false, status: 400, error: 'Ошибка декодирования файла' };
    }

    let ext: 'png' | 'svg';
    let validatedBuf: Buffer;
    let width = 64;
    let height = 64;
    let mime: 'image/png' | 'image/svg+xml';

    if (input.mime === 'image/png') {
      if (rawBuf.length > MAX_PNG_UPLOAD_BYTES) {
        return { ok: false, status: 400, error: 'PNG слишком большой (максимум 2 МБ)' };
      }
      const check = validatePngBuffer(rawBuf);
      if (!check.ok) return { ok: false, status: 400, error: check.error };
      ext = 'png';
      validatedBuf = check.buffer;
      width = check.width;
      height = check.height;
      mime = 'image/png';
    } else if (input.mime === 'image/svg+xml') {
      if (rawBuf.length > MAX_SVG_UPLOAD_BYTES) {
        return { ok: false, status: 400, error: 'SVG слишком большой (максимум 512 КБ)' };
      }
      const check = sanitizeSvgText(rawBuf.toString('utf8'));
      if (!check.ok) return { ok: false, status: 400, error: check.error };
      ext = 'svg';
      validatedBuf = check.buffer;
      width = check.width;
      height = check.height;
      mime = 'image/svg+xml';
    } else {
      return { ok: false, status: 400, error: 'Поддерживаются только PNG и SVG файлы' };
    }

    const id = `ast_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const filename = `${id}.${ext}`;
    if (this.uploadsDir) {
      const target = path.resolve(this.uploadsDir, filename);
      if (!target.startsWith(this.uploadsDir + path.sep)) {
        return { ok: false, status: 400, error: 'Недопустимое имя файла' };
      }
      writeFileSync(target, validatedBuf);
    } else {
      this.memoryUploads.set(filename, validatedBuf);
    }

    const entry: CustomAssetEntry = {
      id,
      name: cleanName,
      mime,
      url: `/api/scene-assets/uploads/${filename}`,
      width,
      height,
      createdAt: Date.now(),
    };
    this.assets.set(id, entry);
    this.saveToDisk();
    return { ok: true, data: entry };
  }

  readUploadedFile(filename: string): { mime: string; buffer: Buffer } | null {
    if (!/^[a-z0-9_-]+\.(png|svg)$/i.test(filename)) return null;
    const ext = path.extname(filename).toLowerCase();
    const mime = ext === '.svg' ? 'image/svg+xml; charset=utf-8' : 'image/png';
    if (this.uploadsDir) {
      const target = path.resolve(this.uploadsDir, filename);
      if (!target.startsWith(this.uploadsDir + path.sep) || !existsSync(target)) return null;
      return { mime, buffer: readFileSync(target) };
    }
    const mem = this.memoryUploads.get(filename);
    return mem ? { mime, buffer: mem } : null;
  }

  findAssetUsage(assetUrl: string): string[] {
    const usedIn: string[] = [];
    for (const entry of this.custom.values()) {
      const docs = [entry.draft, ...(entry.published ? [entry.published] : [])];
      const matches = docs.some(
        (d) =>
          (d.background.kind === 'image' && d.background.src === assetUrl) ||
          d.assets.some((a) => a.assetKey === assetUrl),
      );
      if (matches) usedIn.push(`${entry.draft.meta.name} (${entry.draft.meta.id})`);
    }
    return usedIn;
  }

  deleteAsset(id: string, force = false): StoreOutcome<{ ok: true }> {
    const entry = this.assets.get(id);
    if (!entry) return { ok: false, status: 404, error: 'Ассет не найден' };
    const inUseBy = this.findAssetUsage(entry.url);
    if (inUseBy.length > 0 && !force) {
      return {
        ok: false,
        status: 409,
        error: 'Ассет используется в сценах',
        inUseBy,
      };
    }
    this.assets.delete(id);
    const filename = path.basename(entry.url);
    if (this.uploadsDir) {
      const target = path.resolve(this.uploadsDir, filename);
      if (target.startsWith(this.uploadsDir + path.sep) && existsSync(target)) {
        try {
          unlinkSync(target);
        } catch {
          /* ignore */
        }
      }
    } else {
      this.memoryUploads.delete(filename);
    }
    this.saveToDisk();
    return { ok: true, data: { ok: true } };
  }
}
