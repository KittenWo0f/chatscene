import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  ALL_SKIN_PART_NAMES,
  PERSONAL_SKINS,
  SKIN_PART_META,
  SKIN_SCHEMA_VERSION,
  createBlankSkinDocument,
  isValidCustomSkinId,
  migrateSkinDocument,
  missingRequiredSkinParts,
  parseSkinBundleJson,
  skinDocToManifest,
  type RigPartName,
  type SkinDocument,
  type SkinExportBundle,
  type SkinManifest,
  type SkinSummary,
  type SkinVisibility,
} from '@chatscene/shared';
import { MAX_PNG_UPLOAD_BYTES, MAX_SVG_UPLOAD_BYTES, sanitizeSvgText, validatePngBuffer } from '../scenes/sanitize.js';
import type { SkinCatalog } from '../skins.js';

const BUILTIN_TS = 1735689600000;

interface StoredSkinRecord {
  draft: SkinDocument;
  draftAtlasFile: string | null;
  published: SkinDocument | null;
  publishedAtlasFile: string | null;
}

interface PersistedSkinIndex {
  skins: StoredSkinRecord[];
}

export interface SkinStoreResult<T> {
  ok: true;
  data: T;
}

export interface SkinStoreError {
  ok: false;
  status: number;
  error: string;
  details?: string[];
}

export type SkinOutcome<T> = SkinStoreResult<T> | SkinStoreError;

export interface SkinStoreOptions {
  dataDir?: string | null;
  builtinSkinsDir?: string | null;
  baseCatalog?: SkinCatalog;
  initialPersonalSkins?: Readonly<Record<string, string>>;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** Генерирует минимальный валидный прозрачный RGBA PNG указанного размера (без внешних зависимостей). */
export function makeBlankTransparentPng(width = 64, height = 64): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height, 0);
  const idat = deflateSync(raw);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function slugifySkinId(name: string, existingIds: ReadonlySet<string>): string {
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
  slug = slug.replace(/^_+|_+$/g, '').slice(0, 36) || 'skin';
  if (!existingIds.has(slug)) return slug;
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${slug}_${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `skin_${Date.now()}`;
}

function detectBuiltinSkinsDir(explicit?: string | null): string | null {
  if (explicit) return path.resolve(explicit);
  const candidates = [
    path.resolve('client/public/skins'),
    path.resolve('client/dist/skins'),
    path.resolve('../client/public/skins'),
    path.resolve('../client/dist/skins'),
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'index.json')) || existsSync(path.join(dir, 'person1', 'manifest.json'))) {
      return dir;
    }
  }
  return null;
}

export class SkinStore {
  private readonly builtinDir: string | null;
  private readonly dataDir: string | null;
  private readonly atlasesDir: string | null;
  private readonly factoryBuiltins = new Map<string, { doc: SkinDocument; atlas: Buffer }>();
  private readonly factoryOrder: string[] = [];
  private readonly stored = new Map<string, StoredSkinRecord>();
  private readonly memoryAtlases = new Map<string, Buffer>();
  private readonly baseCatalog: SkinCatalog;

  constructor(options: SkinStoreOptions = {}) {
    this.builtinDir = detectBuiltinSkinsDir(options.builtinSkinsDir);
    this.dataDir = options.dataDir ? path.resolve(options.dataDir) : null;
    this.atlasesDir = this.dataDir ? path.join(this.dataDir, 'atlases') : null;
    this.baseCatalog = options.baseCatalog ?? {
      defaults: ['person1', 'person2', 'person3', 'person4'],
      selectable: ['person1', 'person2', 'person3', 'person4'],
      private: [],
      bot: 'robot',
    };

    const personalMap = options.initialPersonalSkins ?? PERSONAL_SKINS;
    this.loadFactoryBuiltins(personalMap);

    if (this.dataDir && this.atlasesDir) {
      mkdirSync(this.dataDir, { recursive: true });
      mkdirSync(this.atlasesDir, { recursive: true });
      this.loadFromDisk();
    }
  }

  private loadFactoryBuiltins(personalMap: Readonly<Record<string, string>>): void {
    const loginsBySkin = new Map<string, string[]>();
    for (const [login, skinId] of Object.entries(personalMap)) {
      const norm = login.trim().toLowerCase();
      if (!norm) continue;
      const list = loginsBySkin.get(skinId) ?? [];
      list.push(norm);
      loginsBySkin.set(skinId, list);
    }

    const discovered = new Set<string>();
    if (this.builtinDir) {
      const indexPath = path.join(this.builtinDir, 'index.json');
      if (existsSync(indexPath)) {
        try {
          const parsed = JSON.parse(readFileSync(indexPath, 'utf8')) as { skins?: unknown };
          if (Array.isArray(parsed.skins)) {
            for (const s of parsed.skins) {
              if (typeof s === 'string' && isValidCustomSkinId(s)) discovered.add(s);
            }
          }
        } catch {
          /* ignore invalid index.json */
        }
      }
    }
    for (const id of [...this.baseCatalog.defaults, ...this.baseCatalog.selectable, ...this.baseCatalog.private, this.baseCatalog.bot]) {
      if (isValidCustomSkinId(id)) discovered.add(id);
    }
    for (const skinId of loginsBySkin.keys()) {
      if (isValidCustomSkinId(skinId)) discovered.add(skinId);
    }

    const defaultSet = new Set(this.baseCatalog.defaults);
    const selectableSet = new Set(this.baseCatalog.selectable);
    const privateSet = new Set(this.baseCatalog.private);

    for (const id of discovered) {
      const doc = this.readBuiltinFromDisk(id, {
        inDefaults: defaultSet.has(id),
        isSelectable: selectableSet.has(id),
        isPrivate: privateSet.has(id),
        isBot: id === this.baseCatalog.bot,
        twitchLogins: loginsBySkin.get(id) ?? [],
      });
      if (doc) {
        this.factoryBuiltins.set(id, doc);
        this.factoryOrder.push(id);
      }
    }
  }

  private readBuiltinFromDisk(
    id: string,
    flags: { inDefaults: boolean; isSelectable: boolean; isPrivate: boolean; isBot: boolean; twitchLogins: string[] },
  ): { doc: SkinDocument; atlas: Buffer } | null {
    if (!this.builtinDir) return null;
    const skinDir = path.resolve(this.builtinDir, id);
    if (!skinDir.startsWith(this.builtinDir + path.sep)) return null;
    const manifestPath = path.join(skinDir, 'manifest.json');
    if (!existsSync(manifestPath)) return null;
    try {
      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as SkinManifest;
      const atlasRel = typeof raw.atlas === 'string' ? path.basename(raw.atlas) : 'atlas.png';
      const atlasPath = path.resolve(skinDir, atlasRel);
      if (!atlasPath.startsWith(skinDir + path.sep) || !existsSync(atlasPath)) return null;
      const atlasBuf = readFileSync(atlasPath);
      const visibility: SkinVisibility = flags.isBot || raw.bot
        ? 'bot'
        : flags.isPrivate || raw.private
          ? 'private'
          : flags.isSelectable || flags.inDefaults || flags.twitchLogins.length > 0
            ? 'public'
            : 'hidden';
      const doc: SkinDocument = {
        schemaVersion: SKIN_SCHEMA_VERSION,
        meta: {
          id,
          name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
          description: 'Базовый скин каталога',
          schemaVersion: SKIN_SCHEMA_VERSION,
          isBuiltin: true,
          hasOverride: false,
          createdAt: BUILTIN_TS,
          updatedAt: BUILTIN_TS,
          publishedAt: BUILTIN_TS,
        },
        rigScale: typeof raw.rigScale === 'number' && Number.isFinite(raw.rigScale) ? raw.rigScale : 0.5,
        height: typeof raw.height === 'number' && Number.isFinite(raw.height) ? raw.height : 30,
        atlasUrl: `/api/skins/${encodeURIComponent(id)}/atlas.png`,
        parts: raw.parts ?? {},
        access: {
          visibility,
          inDefaults: flags.inDefaults,
          twitchLogins: [...flags.twitchLogins],
        },
      };
      return { doc, atlas: atlasBuf };
    } catch {
      return null;
    }
  }

  private stateFilePath(): string | null {
    return this.dataDir ? path.join(this.dataDir, 'skins.json') : null;
  }

  private writeAtlasFile(filename: string, buf: Buffer): void {
    if (this.atlasesDir) {
      const target = path.resolve(this.atlasesDir, filename);
      if (!target.startsWith(this.atlasesDir + path.sep)) return;
      writeFileSync(target, buf);
    } else {
      this.memoryAtlases.set(filename, buf);
    }
  }

  private readAtlasFile(filename: string | null): Buffer | null {
    if (!filename || !/^[a-z0-9._-]+\.png$/i.test(filename)) return null;
    if (this.atlasesDir) {
      const target = path.resolve(this.atlasesDir, filename);
      if (!target.startsWith(this.atlasesDir + path.sep) || !existsSync(target)) return null;
      return readFileSync(target);
    }
    return this.memoryAtlases.get(filename) ?? null;
  }

  private deleteAtlasFile(filename: string | null): void {
    if (!filename) return;
    if (this.atlasesDir) {
      const target = path.resolve(this.atlasesDir, filename);
      if (target.startsWith(this.atlasesDir + path.sep) && existsSync(target)) {
        try {
          unlinkSync(target);
        } catch {
          /* ignore */
        }
      }
    } else {
      this.memoryAtlases.delete(filename);
    }
  }

  private loadFromDisk(): void {
    const file = this.stateFilePath();
    if (!file || !existsSync(file)) return;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<PersistedSkinIndex>;
      if (!Array.isArray(parsed.skins)) return;
      for (const item of parsed.skins) {
        if (!item?.draft) continue;
        const dRes = migrateSkinDocument(item.draft);
        if (!dRes.ok) continue;
        const id = dRes.doc.meta.id;
        const isBuiltin = this.factoryBuiltins.has(id);
        let pubDoc: SkinDocument | null = null;
        if (item.published) {
          const pRes = migrateSkinDocument(item.published);
          if (pRes.ok) {
            pubDoc = {
              ...pRes.doc,
              meta: { ...pRes.doc.meta, id, isBuiltin, hasOverride: isBuiltin },
            };
          }
        }
        this.stored.set(id, {
          draft: { ...dRes.doc, meta: { ...dRes.doc.meta, id, isBuiltin, hasOverride: isBuiltin } },
          draftAtlasFile: typeof item.draftAtlasFile === 'string' ? item.draftAtlasFile : null,
          published: pubDoc,
          publishedAtlasFile: typeof item.publishedAtlasFile === 'string' ? item.publishedAtlasFile : null,
        });
      }
    } catch (err) {
      console.warn('[skins] ошибка чтения сохранённых скинов:', err instanceof Error ? err.message : err);
    }
  }

  private saveToDisk(): void {
    const file = this.stateFilePath();
    if (!file) return;
    const payload: PersistedSkinIndex = { skins: [...this.stored.values()] };
    writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  }

  private allIds(): Set<string> {
    const ids = new Set<string>(this.factoryBuiltins.keys());
    for (const id of this.stored.keys()) ids.add(id);
    return ids;
  }

  private cloneDoc(doc: SkinDocument): SkinDocument {
    return JSON.parse(JSON.stringify(doc)) as SkinDocument;
  }

  private resolvedPublishedPair(id: string): { doc: SkinDocument; atlas: Buffer } | null {
    const rec = this.stored.get(id);
    if (rec?.published) {
      const atlas = this.readAtlasFile(rec.publishedAtlasFile) ?? this.factoryBuiltins.get(id)?.atlas;
      if (atlas) {
        const doc = this.cloneDoc(rec.published);
        const ver = doc.meta.publishedAt ?? doc.meta.updatedAt;
        doc.atlasUrl = `/api/skins/${encodeURIComponent(id)}/atlas.png?v=${ver}`;
        return { doc, atlas };
      }
    }
    const builtin = this.factoryBuiltins.get(id);
    if (builtin) {
      const doc = this.cloneDoc(builtin.doc);
      doc.atlasUrl = `/api/skins/${encodeURIComponent(id)}/atlas.png`;
      return { doc, atlas: builtin.atlas };
    }
    return null;
  }

  private resolvedDraftPair(id: string): { doc: SkinDocument; atlas: Buffer; published: SkinDocument | null; hasOverride: boolean } | null {
    const rec = this.stored.get(id);
    const builtin = this.factoryBuiltins.get(id);
    if (rec) {
      const atlas =
        this.readAtlasFile(rec.draftAtlasFile) ??
        this.readAtlasFile(rec.publishedAtlasFile) ??
        builtin?.atlas ??
        makeBlankTransparentPng();
      const doc = this.cloneDoc(rec.draft);
      doc.meta.isBuiltin = Boolean(builtin);
      doc.meta.hasOverride = Boolean(builtin);
      doc.atlasUrl = `/api/admin/skins/${encodeURIComponent(id)}/draft-atlas.png?v=${doc.meta.updatedAt}`;
      const published = rec.published
        ? this.cloneDoc(rec.published)
        : builtin
          ? this.cloneDoc(builtin.doc)
          : null;
      return { doc, atlas, published, hasOverride: Boolean(builtin) };
    }
    if (builtin) {
      const doc = this.cloneDoc(builtin.doc);
      doc.atlasUrl = `/api/admin/skins/${encodeURIComponent(id)}/draft-atlas.png?v=${doc.meta.updatedAt}`;
      return { doc, atlas: builtin.atlas, published: this.cloneDoc(builtin.doc), hasOverride: false };
    }
    return null;
  }

  private makeSummary(doc: SkinDocument, hasDraft: boolean, isPublished: boolean, hasOverride: boolean): SkinSummary {
    const useDraft = hasDraft || !isPublished;
    const atlasUrl = useDraft
      ? `/api/admin/skins/${encodeURIComponent(doc.meta.id)}/draft-atlas.png?v=${doc.meta.updatedAt}`
      : `/api/skins/${encodeURIComponent(doc.meta.id)}/atlas.png?v=${doc.meta.publishedAt ?? doc.meta.updatedAt}`;
    return {
      id: doc.meta.id,
      name: doc.meta.name,
      description: doc.meta.description,
      isBuiltin: doc.meta.isBuiltin,
      hasOverride,
      ...(doc.meta.basedOn ? { basedOn: doc.meta.basedOn } : {}),
      hasDraft,
      isPublished,
      visibility: doc.access.visibility,
      inDefaults: doc.access.inDefaults,
      twitchLogins: [...doc.access.twitchLogins],
      createdAt: doc.meta.createdAt,
      updatedAt: doc.meta.updatedAt,
      publishedAt: doc.meta.publishedAt,
      rigScale: doc.rigScale,
      height: doc.height,
      partsCount: ALL_SKIN_PART_NAMES.filter((k) => Boolean(doc.parts[k])).length,
      atlasUrl,
      previewManifest: skinDocToManifest(doc, atlasUrl),
    };
  }

  listAllSummaries(): SkinSummary[] {
    const out: SkinSummary[] = [];
    const seen = new Set<string>();
    for (const id of this.factoryOrder) {
      seen.add(id);
      const pair = this.resolvedDraftPair(id);
      if (!pair) continue;
      const rec = this.stored.get(id);
      const pubCompare = pair.published;
      const hasDraft = Boolean(
        rec &&
          (!pubCompare ||
            JSON.stringify({ ...pair.doc, atlasUrl: '', meta: { ...pair.doc.meta, updatedAt: 0, publishedAt: 0 } }) !==
              JSON.stringify({ ...pubCompare, atlasUrl: '', meta: { ...pubCompare.meta, updatedAt: 0, publishedAt: 0 } }) ||
            (rec.draftAtlasFile && rec.draftAtlasFile !== rec.publishedAtlasFile)),
      );
      out.push(this.makeSummary(pair.doc, hasDraft, Boolean(pair.published), pair.hasOverride));
    }
    for (const id of this.stored.keys()) {
      if (seen.has(id)) continue;
      const pair = this.resolvedDraftPair(id);
      if (!pair) continue;
      const rec = this.stored.get(id)!;
      const hasDraft =
        !pair.published ||
        JSON.stringify({ ...pair.doc, atlasUrl: '', meta: { ...pair.doc.meta, updatedAt: 0, publishedAt: 0 } }) !==
          JSON.stringify({ ...pair.published, atlasUrl: '', meta: { ...pair.published.meta, updatedAt: 0, publishedAt: 0 } }) ||
        (Boolean(rec.draftAtlasFile) && rec.draftAtlasFile !== rec.publishedAtlasFile);
      out.push(this.makeSummary(pair.doc, hasDraft, Boolean(pair.published), false));
    }
    return out;
  }

  getDraftOrBuiltin(id: string): {
    id: string;
    isBuiltin: boolean;
    hasOverride: boolean;
    draft: SkinDocument;
    published: SkinDocument | null;
    summary: SkinSummary;
    draftAtlasUrl: string;
    publishedAtlasUrl: string | null;
  } | null {
    const pair = this.resolvedDraftPair(id);
    if (!pair) return null;
    const rec = this.stored.get(id);
    const hasDraft = Boolean(
      rec &&
        (!pair.published ||
          JSON.stringify({ ...pair.doc, atlasUrl: '', meta: { ...pair.doc.meta, updatedAt: 0, publishedAt: 0 } }) !==
            JSON.stringify({ ...pair.published, atlasUrl: '', meta: { ...pair.published.meta, updatedAt: 0, publishedAt: 0 } }) ||
          (rec.draftAtlasFile && rec.draftAtlasFile !== rec.publishedAtlasFile)),
    );
    const draftAtlasUrl = pair.doc.atlasUrl || `/api/admin/skins/${encodeURIComponent(id)}/draft-atlas.png?v=${pair.doc.meta.updatedAt}`;
    const publishedAtlasUrl = pair.published
      ? `/api/skins/${encodeURIComponent(id)}/atlas.png?v=${pair.published.meta.publishedAt ?? pair.published.meta.updatedAt}`
      : null;
    return {
      id,
      isBuiltin: pair.doc.meta.isBuiltin,
      hasOverride: pair.hasOverride,
      draft: pair.doc,
      published: pair.published,
      summary: this.makeSummary(pair.doc, hasDraft, Boolean(pair.published), pair.hasOverride),
      draftAtlasUrl,
      publishedAtlasUrl,
    };
  }

  getPublishedManifest(id: string): SkinManifest | null {
    const pair = this.resolvedPublishedPair(id);
    return pair ? skinDocToManifest(pair.doc) : null;
  }

  getPublishedAtlas(id: string): Buffer | null {
    return this.resolvedPublishedPair(id)?.atlas ?? null;
  }

  getDraftAtlas(id: string): Buffer | null {
    return this.resolvedDraftPair(id)?.atlas ?? null;
  }

  getPublishedVersions(): Record<string, number> {
    const versions: Record<string, number> = {};
    for (const [id, rec] of this.stored) {
      if (rec.published) {
        versions[id] = rec.published.meta.publishedAt ?? rec.published.meta.updatedAt;
      }
    }
    return versions;
  }

  /**
   * Возвращает актуальный опубликованный каталог скинов, карту именных логинов и версий
   * для использования симуляцией, WS-обработчиком и выбора скина.
   */
  getLiveCatalogState(legacyHiddenSkins: readonly string[] = []): {
    catalog: SkinCatalog;
    personalSkins: Record<string, string>;
    versions: Record<string, number>;
    skinMeta: Record<string, { name: string; visibility: SkinVisibility; twitchLogins: string[] }>;
  } {
    const legacyHidden = new Set(legacyHiddenSkins);
    const defaults: string[] = [];
    const selectable: string[] = [];
    const priv: string[] = [];
    const personalSkins: Record<string, string> = {};
    const skinMeta: Record<string, { name: string; visibility: SkinVisibility; twitchLogins: string[] }> = {};
    let botSkin = this.baseCatalog.bot || 'robot';

    const processPublished = (doc: SkinDocument, isOverrideOrCustom: boolean): void => {
      const id = doc.meta.id;
      skinMeta[id] = {
        name: doc.meta.name,
        visibility: doc.access.visibility,
        twitchLogins: [...doc.access.twitchLogins],
      };

      const hiddenByLegacy = legacyHidden.has(id) && doc.access.visibility !== 'bot';
      if (doc.access.visibility === 'bot') {
        if (id === this.baseCatalog.bot || !botSkin) botSkin = id;
      } else if (doc.access.visibility === 'private' || hiddenByLegacy) {
        priv.push(id);
      } else if (doc.access.visibility === 'public') {
        selectable.push(id);
      }
      if (doc.access.inDefaults && doc.access.visibility !== 'bot' && doc.access.visibility !== 'hidden') {
        defaults.push(id);
      }
      for (const login of doc.access.twitchLogins) {
        const norm = login.trim().toLowerCase();
        if (!norm) continue;
        if (isOverrideOrCustom || !(norm in personalSkins)) {
          personalSkins[norm] = id;
        }
      }
    };

    const seen = new Set<string>();
    for (const id of this.factoryOrder) {
      seen.add(id);
      const rec = this.stored.get(id);
      if (rec?.published) {
        processPublished(rec.published, true);
      } else {
        const b = this.factoryBuiltins.get(id);
        if (b) processPublished(b.doc, false);
      }
    }
    for (const [id, rec] of this.stored) {
      if (seen.has(id) || !rec.published) continue;
      processPublished(rec.published, true);
    }

    if (defaults.length === 0) {
      defaults.push(selectable[0] ?? this.factoryOrder[0] ?? 'person1');
    }

    return {
      catalog: {
        defaults: [...new Set(defaults)],
        selectable: [...new Set(selectable)],
        private: [...new Set(priv)],
        bot: botSkin,
      },
      personalSkins,
      versions: this.getPublishedVersions(),
      skinMeta,
    };
  }

  createBlank(name: string, idHint?: string): SkinOutcome<SkinSummary> {
    const cleanName = name.trim().slice(0, 64) || 'Новый скин';
    const existing = this.allIds();
    const id = idHint && isValidCustomSkinId(idHint) && !existing.has(idHint)
      ? idHint
      : slugifySkinId(cleanName, existing);
    const now = Date.now();
    const doc = createBlankSkinDocument(id, cleanName, now);
    const atlasFile = `${id}.draft.${now}.png`;
    this.writeAtlasFile(atlasFile, makeBlankTransparentPng(64, 64));
    this.stored.set(id, {
      draft: doc,
      draftAtlasFile: atlasFile,
      published: null,
      publishedAtlasFile: null,
    });
    this.saveToDisk();
    return { ok: true, data: this.makeSummary(doc, true, false, false) };
  }

  duplicateSkin(sourceId: string, customName?: string): SkinOutcome<SkinSummary> {
    const src = this.resolvedDraftPair(sourceId);
    if (!src) return { ok: false, status: 404, error: 'Исходный скин не найден' };

    const cleanName = (customName?.trim() || `${src.doc.meta.name} (копия)`).slice(0, 64);
    const id = slugifySkinId(cleanName, this.allIds());
    const now = Date.now();
    const copy = this.cloneDoc(src.doc);
    copy.meta = {
      id,
      name: cleanName,
      description: src.doc.meta.description,
      schemaVersion: SKIN_SCHEMA_VERSION,
      isBuiltin: false,
      hasOverride: false,
      basedOn: sourceId,
      createdAt: now,
      updatedAt: now,
      publishedAt: null,
    };
    copy.atlasUrl = `/api/admin/skins/${encodeURIComponent(id)}/draft-atlas.png?v=${now}`;
    copy.access = {
      visibility: src.doc.access.visibility === 'bot' ? 'public' : src.doc.access.visibility,
      inDefaults: false,
      twitchLogins: [],
    };
    const atlasFile = `${id}.draft.${now}.png`;
    this.writeAtlasFile(atlasFile, Buffer.from(src.atlas));
    this.stored.set(id, {
      draft: copy,
      draftAtlasFile: atlasFile,
      published: null,
      publishedAtlasFile: null,
    });
    this.saveToDisk();
    return { ok: true, data: this.makeSummary(copy, true, false, false) };
  }

  importBundle(rawJsonText: string, customName?: string): SkinOutcome<SkinSummary> {
    if (typeof rawJsonText !== 'string' || Buffer.byteLength(rawJsonText, 'utf8') > 4 * 1024 * 1024) {
      return { ok: false, status: 400, error: 'Файл импорта слишком большой или пуст' };
    }
    const parsed = parseSkinBundleJson(rawJsonText);
    if (!parsed.ok) {
      return { ok: false, status: 400, error: parsed.errors[0] ?? 'Некорректный JSON скина', details: parsed.errors };
    }

    let atlasBuf: Buffer;
    if (parsed.atlasPngBase64) {
      let rawBuf: Buffer;
      try {
        const stripped = parsed.atlasPngBase64.replace(/^data:[^;]+;base64,/i, '');
        rawBuf = Buffer.from(stripped, 'base64');
      } catch {
        return { ok: false, status: 400, error: 'Не удалось декодировать PNG-атлас из импортируемого файла' };
      }
      const pngCheck = validatePngBuffer(rawBuf);
      if (!pngCheck.ok) {
        return { ok: false, status: 400, error: pngCheck.error };
      }
      atlasBuf = pngCheck.buffer;
    } else if (parsed.doc.meta.basedOn && this.resolvedDraftPair(parsed.doc.meta.basedOn)) {
      atlasBuf = Buffer.from(this.resolvedDraftPair(parsed.doc.meta.basedOn)!.atlas);
    } else if (this.resolvedDraftPair(parsed.doc.meta.id)) {
      atlasBuf = Buffer.from(this.resolvedDraftPair(parsed.doc.meta.id)!.atlas);
    } else {
      return { ok: false, status: 400, error: 'В файле экспорта отсутствует встроенный PNG-атлас (atlasPngBase64)' };
    }

    const name = (customName?.trim() || parsed.doc.meta.name || 'Импортированный скин').slice(0, 64);
    const id = slugifySkinId(parsed.doc.meta.id || name, this.allIds());
    const now = Date.now();
    const doc = this.cloneDoc(parsed.doc);
    doc.meta = {
      ...doc.meta,
      id,
      name,
      isBuiltin: false,
      hasOverride: false,
      createdAt: now,
      updatedAt: now,
      publishedAt: null,
    };
    doc.atlasUrl = `/api/admin/skins/${encodeURIComponent(id)}/draft-atlas.png?v=${now}`;

    const atlasFile = `${id}.draft.${now}.png`;
    this.writeAtlasFile(atlasFile, atlasBuf);
    this.stored.set(id, {
      draft: doc,
      draftAtlasFile: atlasFile,
      published: null,
      publishedAtlasFile: null,
    });
    this.saveToDisk();
    return { ok: true, data: this.makeSummary(doc, true, false, false) };
  }

  exportBundle(id: string): SkinOutcome<SkinExportBundle> {
    const pair = this.resolvedDraftPair(id);
    if (!pair) return { ok: false, status: 404, error: 'Скин не найден' };
    return {
      ok: true,
      data: {
        format: 'chatscene-skin-bundle',
        schemaVersion: SKIN_SCHEMA_VERSION,
        skin: pair.doc,
        atlasPngBase64: pair.atlas.toString('base64'),
      },
    };
  }

  saveDraft(id: string, input: { doc: unknown; atlasPngBase64?: string }): SkinOutcome<{ summary: SkinSummary; draft: SkinDocument }> {
    const existingPair = this.resolvedDraftPair(id);
    if (!existingPair) return { ok: false, status: 404, error: 'Скин не найден' };

    const res = migrateSkinDocument(input.doc);
    if (!res.ok) {
      return { ok: false, status: 400, error: res.errors[0] ?? 'Ошибка валидации скина', details: res.errors };
    }

    let nextAtlasBuf = existingPair.atlas;
    let atlasChanged = false;
    if (typeof input.atlasPngBase64 === 'string' && input.atlasPngBase64.trim().length > 0) {
      let rawBuf: Buffer;
      try {
        const stripped = input.atlasPngBase64.replace(/^data:[^;]+;base64,/i, '');
        rawBuf = Buffer.from(stripped, 'base64');
      } catch {
        return { ok: false, status: 400, error: 'Ошибка декодирования PNG-атласа' };
      }
      const pngCheck = validatePngBuffer(rawBuf);
      if (!pngCheck.ok) {
        return { ok: false, status: 400, error: pngCheck.error };
      }
      nextAtlasBuf = pngCheck.buffer;
      atlasChanged = true;
    }

    const atlasCheck = validatePngBuffer(nextAtlasBuf);
    if (atlasCheck.ok) {
      for (const [partName, region] of Object.entries(res.doc.parts)) {
        if (!region) continue;
        if (region.x + region.w > atlasCheck.width || region.y + region.h > atlasCheck.height) {
          const label = SKIN_PART_META[partName as RigPartName]?.label ?? partName;
          return {
            ok: false,
            status: 400,
            error: `Область части «${label}» (${region.x + region.w}×${region.y + region.h}) выходит за пределы атласа (${atlasCheck.width}×${atlasCheck.height})`,
          };
        }
      }
    }

    const isBuiltin = this.factoryBuiltins.has(id);
    const prevRec = this.stored.get(id);
    const now = Date.now();
    const draft: SkinDocument = {
      ...res.doc,
      meta: {
        ...res.doc.meta,
        id,
        isBuiltin,
        hasOverride: isBuiltin,
        createdAt: existingPair.doc.meta.createdAt,
        updatedAt: now,
        publishedAt: prevRec?.published?.meta.publishedAt ?? existingPair.published?.meta.publishedAt ?? null,
      },
      atlasUrl: `/api/admin/skins/${encodeURIComponent(id)}/draft-atlas.png?v=${now}`,
    };

    let draftAtlasFile = prevRec?.draftAtlasFile ?? null;
    if (atlasChanged || !draftAtlasFile) {
      const nextFile = `${id}.draft.${now}.png`;
      this.writeAtlasFile(nextFile, nextAtlasBuf);
      if (draftAtlasFile && draftAtlasFile !== prevRec?.publishedAtlasFile) {
        this.deleteAtlasFile(draftAtlasFile);
      }
      draftAtlasFile = nextFile;
    }

    const published = prevRec?.published ?? (isBuiltin ? this.cloneDoc(this.factoryBuiltins.get(id)!.doc) : null);
    let publishedAtlasFile = prevRec?.publishedAtlasFile ?? null;
    if (isBuiltin && !publishedAtlasFile) {
      const pf = `${id}.pub.${BUILTIN_TS}.png`;
      this.writeAtlasFile(pf, this.factoryBuiltins.get(id)!.atlas);
      publishedAtlasFile = pf;
    }

    this.stored.set(id, {
      draft,
      draftAtlasFile,
      published,
      publishedAtlasFile,
    });
    this.saveToDisk();

    return {
      ok: true,
      data: {
        summary: this.makeSummary(draft, true, Boolean(published), isBuiltin),
        draft: this.cloneDoc(draft),
      },
    };
  }

  renameSkin(id: string, nextName: string): SkinOutcome<SkinSummary> {
    const pair = this.resolvedDraftPair(id);
    if (!pair) return { ok: false, status: 404, error: 'Скин не найден' };
    const clean = nextName.trim().slice(0, 64);
    if (!clean) return { ok: false, status: 400, error: 'Название скина не может быть пустым' };

    const updatedDoc = this.cloneDoc(pair.doc);
    updatedDoc.meta.name = clean;
    return this.saveDraft(id, { doc: updatedDoc }).ok
      ? { ok: true, data: this.getDraftOrBuiltin(id)!.summary }
      : { ok: false, status: 400, error: 'Не удалось переименовать скин' };
  }

  publishSkin(id: string): SkinOutcome<{ summary: SkinSummary; published: SkinDocument; version: number }> {
    const pair = this.resolvedDraftPair(id);
    if (!pair) return { ok: false, status: 404, error: 'Скин не найден' };

    const missing = missingRequiredSkinParts(pair.doc);
    if (missing.length > 0) {
      const labels = missing.map((k) => SKIN_PART_META[k]?.label ?? k);
      return {
        ok: false,
        status: 400,
        error: `Перед публикацией добавьте обязательные части: ${labels.join(', ')}`,
        details: labels,
      };
    }

    const isBuiltin = this.factoryBuiltins.has(id);
    const now = Date.now();
    const rec = this.stored.get(id);

    const nextDraft = this.cloneDoc(pair.doc);
    nextDraft.meta.isBuiltin = isBuiltin;
    nextDraft.meta.hasOverride = isBuiltin;
    nextDraft.meta.updatedAt = now;
    nextDraft.meta.publishedAt = now;

    // Если этому скину привязаны Twitch-логины, освобождаем их у других переопределённых скинов во избежание конфликтов
    if (nextDraft.access.twitchLogins.length > 0) {
      const claimed = new Set(nextDraft.access.twitchLogins);
      for (const [otherId, otherRec] of this.stored) {
        if (otherId === id) continue;
        if (otherRec.published) {
          otherRec.published.access.twitchLogins = otherRec.published.access.twitchLogins.filter((l) => !claimed.has(l));
        }
        otherRec.draft.access.twitchLogins = otherRec.draft.access.twitchLogins.filter((l) => !claimed.has(l));
      }
    }

    const pubDoc = this.cloneDoc(nextDraft);
    pubDoc.atlasUrl = `/api/skins/${encodeURIComponent(id)}/atlas.png?v=${now}`;

    const pubAtlasFile = `${id}.pub.${now}.png`;
    this.writeAtlasFile(pubAtlasFile, pair.atlas);
    if (rec?.publishedAtlasFile && rec.publishedAtlasFile !== rec.draftAtlasFile) {
      this.deleteAtlasFile(rec.publishedAtlasFile);
    }

    let draftAtlasFile = rec?.draftAtlasFile ?? null;
    if (!draftAtlasFile) {
      draftAtlasFile = `${id}.draft.${now}.png`;
      this.writeAtlasFile(draftAtlasFile, pair.atlas);
    }

    this.stored.set(id, {
      draft: nextDraft,
      draftAtlasFile,
      published: pubDoc,
      publishedAtlasFile: pubAtlasFile,
    });
    this.saveToDisk();

    return {
      ok: true,
      data: {
        summary: this.makeSummary(nextDraft, false, true, isBuiltin),
        published: this.cloneDoc(pubDoc),
        version: now,
      },
    };
  }

  resetBuiltinSkin(id: string): SkinOutcome<{ draft: SkinDocument; published: SkinDocument | null; summary: SkinSummary; version: number }> {
    const builtin = this.factoryBuiltins.get(id);
    if (!builtin) {
      return { ok: false, status: 400, error: 'Сброс доступен только для встроенных базовых скинов' };
    }
    const rec = this.stored.get(id);
    if (rec) {
      this.deleteAtlasFile(rec.draftAtlasFile);
      this.deleteAtlasFile(rec.publishedAtlasFile);
      this.stored.delete(id);
      this.saveToDisk();
    }
    const freshDraft = this.cloneDoc(builtin.doc);
    freshDraft.atlasUrl = `/api/admin/skins/${encodeURIComponent(id)}/draft-atlas.png?v=${freshDraft.meta.updatedAt}`;
    const freshPub = this.cloneDoc(builtin.doc);
    return {
      ok: true,
      data: {
        draft: freshDraft,
        published: freshPub,
        summary: this.makeSummary(freshDraft, false, true, false),
        version: Date.now(),
      },
    };
  }

  deleteSkin(id: string): SkinOutcome<{ ok: true; version: number }> {
    if (this.factoryBuiltins.has(id)) {
      return { ok: false, status: 403, error: 'Базовый скин нельзя удалить — используйте «Сбросить к исходному»' };
    }
    const rec = this.stored.get(id);
    if (!rec) return { ok: false, status: 404, error: 'Скин не найден' };
    this.deleteAtlasFile(rec.draftAtlasFile);
    this.deleteAtlasFile(rec.publishedAtlasFile);
    this.stored.delete(id);
    this.saveToDisk();
    return { ok: true, data: { ok: true, version: Date.now() } };
  }

  validatePartUpload(input: { mime: string; dataBase64: string }): SkinOutcome<{
    mime: 'image/png' | 'image/svg+xml';
    dataBase64: string;
    width: number;
    height: number;
  }> {
    if (!input || typeof input.mime !== 'string' || typeof input.dataBase64 !== 'string') {
      return { ok: false, status: 400, error: 'Некорректные данные изображения' };
    }
    let rawBuf: Buffer;
    try {
      const stripped = input.dataBase64.replace(/^data:[^;]+;base64,/i, '');
      rawBuf = Buffer.from(stripped, 'base64');
    } catch {
      return { ok: false, status: 400, error: 'Ошибка декодирования файла' };
    }

    if (input.mime === 'image/png') {
      if (rawBuf.length > MAX_PNG_UPLOAD_BYTES) {
        return { ok: false, status: 400, error: 'PNG слишком большой (максимум 2 МБ)' };
      }
      const check = validatePngBuffer(rawBuf);
      if (!check.ok) return { ok: false, status: 400, error: check.error };
      return {
        ok: true,
        data: {
          mime: 'image/png',
          dataBase64: check.buffer.toString('base64'),
          width: check.width,
          height: check.height,
        },
      };
    }

    if (input.mime === 'image/svg+xml') {
      if (rawBuf.length > MAX_SVG_UPLOAD_BYTES) {
        return { ok: false, status: 400, error: 'SVG слишком большой (максимум 512 КБ)' };
      }
      const check = sanitizeSvgText(rawBuf.toString('utf8'));
      if (!check.ok) return { ok: false, status: 400, error: check.error };
      return {
        ok: true,
        data: {
          mime: 'image/svg+xml',
          dataBase64: check.buffer.toString('base64'),
          width: check.width,
          height: check.height,
        },
      };
    }

    return { ok: false, status: 400, error: 'Поддерживаются только PNG и SVG изображения' };
  }
}
