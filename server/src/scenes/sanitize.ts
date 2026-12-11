export const MAX_PNG_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_JPEG_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_WEBP_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_SVG_UPLOAD_BYTES = 512 * 1024;
export const MAX_IMAGE_DIM = 4096;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type ValidatedImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml';

export type ValidatedUploadResult =
  | { ok: true; mime: ValidatedImageMime; buffer: Buffer; width: number; height: number }
  | { ok: false; error: string };

export function validatePngBuffer(buf: Buffer): ValidatedUploadResult {
  if (buf.length === 0) return { ok: false, error: 'Файл пустой' };
  if (buf.length > MAX_PNG_UPLOAD_BYTES) return { ok: false, error: 'PNG слишком большой (максимум 5 МБ)' };
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
    return { ok: false, error: 'Файл не является корректным PNG-изображением' };
  }
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  if (ihdrType !== 'IHDR') {
    return { ok: false, error: 'Повреждённый заголовок PNG (отсутствует IHDR)' };
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
    return { ok: false, error: `Недопустимые размеры PNG (от 1×1 до ${MAX_IMAGE_DIM}×${MAX_IMAGE_DIM})` };
  }
  return { ok: true, mime: 'image/png', buffer: buf, width, height };
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3,
  0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb,
  0xcd, 0xce, 0xcf,
]);

export function validateJpegBuffer(buf: Buffer): ValidatedUploadResult {
  if (buf.length === 0) return { ok: false, error: 'Файл пустой' };
  if (buf.length > MAX_JPEG_UPLOAD_BYTES) return { ok: false, error: 'JPEG слишком большой (максимум 5 МБ)' };
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    return { ok: false, error: 'Файл не является корректным JPEG-изображением' };
  }
  let offset = 2;
  while (offset + 1 < buf.length) {
    while (offset < buf.length && buf[offset] !== 0xff) offset++;
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) break;
    const marker = buf[offset++]!;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (offset + 7 > buf.length) break;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
        return { ok: false, error: `Недопустимые размеры JPEG (от 1×1 до ${MAX_IMAGE_DIM}×${MAX_IMAGE_DIM})` };
      }
      return { ok: true, mime: 'image/jpeg', buffer: buf, width, height };
    }
    offset += segLen;
  }
  return { ok: false, error: 'Не удалось определить размеры JPEG-изображения' };
}

export function validateWebpBuffer(buf: Buffer): ValidatedUploadResult {
  if (buf.length === 0) return { ok: false, error: 'Файл пустой' };
  if (buf.length > MAX_WEBP_UPLOAD_BYTES) return { ok: false, error: 'WebP слишком большой (максимум 5 МБ)' };
  if (
    buf.length < 25 ||
    buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buf.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    return { ok: false, error: 'Файл не является корректным WebP-изображением' };
  }
  const chunk = buf.subarray(12, 16).toString('ascii');
  let width = 0;
  let height = 0;
  if (chunk === 'VP8 ') {
    if (buf.length < 30 || buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
      return { ok: false, error: 'Повреждённый кадр WebP VP8' };
    }
    width = buf.readUInt16LE(26) & 0x3fff;
    height = buf.readUInt16LE(28) & 0x3fff;
  } else if (chunk === 'VP8L') {
    if (buf.length < 25 || buf[20] !== 0x2f) {
      return { ok: false, error: 'Повреждённый кадр WebP VP8L' };
    }
    const bits = buf.readUInt32LE(21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >> 14) & 0x3fff) + 1;
  } else if (chunk === 'VP8X') {
    if (buf.length < 30) {
      return { ok: false, error: 'Повреждённый заголовок WebP VP8X' };
    }
    width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
    height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
  } else {
    return { ok: false, error: 'Неподдерживаемый формат контейнера WebP' };
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
    return { ok: false, error: `Недопустимые размеры WebP (от 1×1 до ${MAX_IMAGE_DIM}×${MAX_IMAGE_DIM})` };
  }
  return { ok: true, mime: 'image/webp', buffer: buf, width, height };
}

export function validateUploadedImage(mime: string, buf: Buffer): ValidatedUploadResult {
  const m = mime.trim().toLowerCase();
  if (m === 'image/png') return validatePngBuffer(buf);
  if (m === 'image/jpeg' || m === 'image/jpg') return validateJpegBuffer(buf);
  if (m === 'image/webp') return validateWebpBuffer(buf);
  if (m === 'image/svg+xml') return sanitizeSvgText(buf.toString('utf8'));
  return { ok: false, error: 'Поддерживаются только PNG, JPEG, WebP и SVG файлы' };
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
