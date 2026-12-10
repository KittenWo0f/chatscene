export const MAX_PNG_UPLOAD_BYTES = 2 * 1024 * 1024;
export const MAX_SVG_UPLOAD_BYTES = 512 * 1024;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type ValidatedUploadResult =
  | { ok: true; mime: 'image/png' | 'image/svg+xml'; buffer: Buffer; width: number; height: number }
  | { ok: false; error: string };

export function validatePngBuffer(buf: Buffer): ValidatedUploadResult {
  if (buf.length === 0) return { ok: false, error: 'Файл пустой' };
  if (buf.length > MAX_PNG_UPLOAD_BYTES) return { ok: false, error: 'PNG слишком большой (максимум 2 МБ)' };
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
    return { ok: false, error: 'Файл не является корректным PNG-изображением' };
  }
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  if (ihdrType !== 'IHDR') {
    return { ok: false, error: 'Повреждённый заголовок PNG (отсутствует IHDR)' };
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > 2048 || height > 2048) {
    return { ok: false, error: 'Недопустимые размеры PNG (от 1×1 до 2048×2048)' };
  }
  return { ok: true, mime: 'image/png', buffer: buf, width, height };
}

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'polygon',
  'polyline',
  'line',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'title',
  'desc',
]);

const FORBIDDEN_SVG_BLOCKS = [
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'style',
  'link',
  'meta',
  'audio',
  'video',
  'canvas',
  'handler',
  'use',
];

const ALLOWED_SVG_ATTRS = new Set([
  'xmlns',
  'viewbox',
  'width',
  'height',
  'id',
  'd',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'points',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'transform',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientunits',
  'gradienttransform',
  'clip-path',
  'clip-rule',
  'preserveaspectratio',
]);

const CANONICAL_ATTR_NAMES: Record<string, string> = {
  viewbox: 'viewBox',
  gradientunits: 'gradientUnits',
  gradienttransform: 'gradientTransform',
  preserveaspectratio: 'preserveAspectRatio',
};

function hasUnsafeAttrValue(nameLower: string, val: string): boolean {
  const normalized = val.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (
    normalized.includes('javascript:') ||
    normalized.includes('vbscript:') ||
    normalized.includes('data:text/') ||
    normalized.includes('data:application/') ||
    normalized.includes('data:image/svg')
  ) {
    return true;
  }
  if (/https?:\/\//i.test(val) && nameLower !== 'xmlns') return true;
  if (/expression\s*\(/i.test(val)) return true;
  return false;
}

function parseLengthPx(v: string | undefined): number | null {
  if (!v) return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 && n <= 2048 ? Math.round(n) : null;
}

function parseSvgDimensions(rootAttrs: string): { width: number; height: number } {
  const vb = /viewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*["']/i.exec(rootAttrs);
  const wAttr = /\bwidth\s*=\s*["']([^"']+)["']/i.exec(rootAttrs)?.[1];
  const hAttr = /\bheight\s*=\s*["']([^"']+)["']/i.exec(rootAttrs)?.[1];
  const w = parseLengthPx(wAttr) ?? (vb ? Math.max(1, Math.min(2048, Math.round(Number(vb[1])))) : 64);
  const h = parseLengthPx(hAttr) ?? (vb ? Math.max(1, Math.min(2048, Math.round(Number(vb[2])))) : 64);
  return { width: w, height: h };
}

/**
 * Строгая очистка SVG: удаляет DOCTYPE/ENTITY, опасные теги (<script>, <foreignObject>, <iframe>, <use>, <style> и др.),
 * обработчики событий on* и внешние/javascript URI, оставляя только безопасную векторную графику.
 */
export function sanitizeSvgText(rawSvg: string): ValidatedUploadResult {
  if (typeof rawSvg !== 'string' || !rawSvg.trim()) {
    return { ok: false, error: 'SVG-файл пуст' };
  }
  const byteLen = Buffer.byteLength(rawSvg, 'utf8');
  if (byteLen > MAX_SVG_UPLOAD_BYTES) {
    return { ok: false, error: 'SVG слишком большой (максимум 512 КБ)' };
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(rawSvg)) {
    return { ok: false, error: 'Запрещены директивы DOCTYPE и ENTITY внутри SVG' };
  }

  // Вырезаем XML-комментарии и processing instructions (<?xml ... ?>)
  let cleaned = rawSvg
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  // Удаляем запрещённые парные и одиночные теги
  for (const tag of FORBIDDEN_SVG_BLOCKS) {
    const pairedRe = new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, 'gi');
    const selfRe = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi');
    cleaned = cleaned.replace(pairedRe, '').replace(selfRe, '');
  }

  // Фильтруем все оставшиеся теги по allowlist + allowlist атрибутов
  let foundRootSvg = false;
  let rootAttrsStr = '';

  cleaned = cleaned.replace(/<\/?([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/g, (full, rawTagName: string, rawAttrs: string) => {
    const tagLower = rawTagName.toLowerCase();
    const isClosing = full.startsWith('</');
    if (!ALLOWED_SVG_TAGS.has(tagLower)) {
      return '';
    }
    if (isClosing) {
      return `</${rawTagName}>`;
    }

    const selfClosing = /\/\s*$/.test(rawAttrs);
    const attrSource = selfClosing ? rawAttrs.slice(0, rawAttrs.lastIndexOf('/')) : rawAttrs;
    const safeAttrs: string[] = [];

    const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(attrSource)) !== null) {
      const attrRaw = m[1]!;
      const attrLower = attrRaw.toLowerCase();
      const attrVal = m[2] ?? m[3] ?? '';
      if (attrLower.startsWith('on')) continue;
      if (!ALLOWED_SVG_ATTRS.has(attrLower)) continue;
      if (hasUnsafeAttrValue(attrLower, attrVal)) continue;

      const canonical = CANONICAL_ATTR_NAMES[attrLower] ?? attrLower;
      if (attrLower === 'clip-path' && !/^url\(#[-a-zA-Z0-9_]+\)$/.test(attrVal.trim())) continue;
      const escapedVal = attrVal.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      safeAttrs.push(`${canonical}="${escapedVal}"`);
    }

    if (tagLower === 'svg') {
      foundRootSvg = true;
      if (!safeAttrs.some((a) => a.startsWith('xmlns='))) {
        safeAttrs.unshift('xmlns="http://www.w3.org/2000/svg"');
      }
      rootAttrsStr = safeAttrs.join(' ');
    }

    const attrsJoined = safeAttrs.length > 0 ? ' ' + safeAttrs.join(' ') : '';
    return `<${rawTagName}${attrsJoined}${selfClosing ? ' /' : ''}>`;
  });

  if (!foundRootSvg || !/<svg\b/i.test(cleaned) || !/<\/svg>\s*$/i.test(cleaned)) {
    return { ok: false, error: 'Некорректная структура SVG: отсутствует корневой тег <svg>' };
  }

  const { width, height } = parseSvgDimensions(rootAttrsStr);
  return {
    ok: true,
    mime: 'image/svg+xml',
    buffer: Buffer.from(cleaned, 'utf8'),
    width,
    height,
  };
}
