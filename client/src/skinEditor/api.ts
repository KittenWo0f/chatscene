import type { SkinDocument, SkinExportBundle, SkinSummary } from '@chatscene/shared';
import { getToken } from '../auth.js';
import { ApiRequestError } from '../editor/api.js';

export interface AdminSkinDetails {
  id: string;
  isBuiltin: boolean;
  hasOverride: boolean;
  draft: SkinDocument;
  published: SkinDocument | null;
  summary: SkinSummary;
  draftAtlasUrl: string;
  publishedAtlasUrl: string | null;
}

export class SkinApiClient {
  private readonly base: string;

  constructor(httpBase = '') {
    this.base = httpBase.replace(/\/$/, '');
  }

  private headers(extra: Record<string, string> = {}, includeAuth = true): Record<string, string> {
    const out: Record<string, string> = { ...extra };
    if (includeAuth) {
      const token = getToken();
      if (token) out.Authorization = `Bearer ${token}`;
    }
    return out;
  }

  private async request<T>(path: string, init: RequestInit = {}, includeAuth = true): Promise<T> {
    const targetUrl = `${this.base}${path}`;
    let res: Response;
    try {
      res = await fetch(targetUrl, {
        ...init,
        headers: this.headers(init.headers as Record<string, string> | undefined, includeAuth),
      });
    } catch {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const serverHint = this.base || origin;
      throw new ApiRequestError(
        `Не удалось выполнить запрос к серверу (${serverHint}). Проверьте соединение и список allowed_origins в настройках сервера.`,
        0,
      );
    }
    const text = await res.text();
    let data: Record<string, unknown> = {};
    if (text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        data = {};
      }
    }
    if (!res.ok) {
      const msg = typeof data.error === 'string' ? data.error : `Ошибка сервера (${res.status})`;
      const details = Array.isArray(data.details) ? data.details.filter((d): d is string => typeof d === 'string') : [];
      throw new ApiRequestError(msg, res.status, details, data);
    }
    return data as T;
  }

  async listSkins(): Promise<{ skins: SkinSummary[] }> {
    return this.request('/api/admin/skins');
  }

  async getAdminSkin(id: string): Promise<AdminSkinDetails> {
    return this.request(`/api/admin/skins/${encodeURIComponent(id)}`);
  }

  async createBlankSkin(name: string, id?: string): Promise<{ skin: SkinSummary }> {
    return this.request('/api/admin/skins', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'blank', name, ...(id ? { id } : {}) }),
    });
  }

  async duplicateSkin(sourceId: string, name?: string): Promise<{ skin: SkinSummary }> {
    return this.request('/api/admin/skins', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'duplicate', sourceId, ...(name ? { name } : {}) }),
    });
  }

  async importSkin(rawJson: string, name?: string): Promise<{ skin: SkinSummary }> {
    return this.request('/api/admin/skins', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'import', rawJson, ...(name ? { name } : {}) }),
    });
  }

  async exportBundle(id: string): Promise<SkinExportBundle> {
    return this.request(`/api/admin/skins/${encodeURIComponent(id)}/export`);
  }

  async saveDraft(
    id: string,
    doc: SkinDocument,
    atlasPngBase64?: string,
  ): Promise<{ draft: SkinDocument; summary: SkinSummary }> {
    return this.request(`/api/admin/skins/${encodeURIComponent(id)}/draft`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ doc, ...(atlasPngBase64 ? { atlasPngBase64 } : {}) }),
    });
  }

  async publishSkin(id: string): Promise<{ published: SkinDocument; summary: SkinSummary; version: number }> {
    return this.request(`/api/admin/skins/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
    });
  }

  async resetBuiltinSkin(id: string): Promise<{
    draft: SkinDocument;
    published: SkinDocument | null;
    summary: SkinSummary;
    version: number;
  }> {
    return this.request(`/api/admin/skins/${encodeURIComponent(id)}/reset`, {
      method: 'POST',
    });
  }

  async renameSkin(id: string, name: string): Promise<{ summary: SkinSummary }> {
    return this.request(`/api/admin/skins/${encodeURIComponent(id)}/rename`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
  }

  async deleteSkin(id: string): Promise<void> {
    await this.request(`/api/admin/skins/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  async validatePartUpload(file: File): Promise<{ mime: 'image/png' | 'image/svg+xml'; dataBase64: string }> {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const dataBase64 = btoa(bin);
    const mime = file.type || (file.name.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : 'image/png');
    return this.request('/api/admin/skins/validate-part', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mime, dataBase64 }),
    });
  }

  /** Загружает PNG-атлас скина (с Bearer-токеном для draft-atlas.png). */
  async loadAtlasImage(url: string, withAuth = true): Promise<HTMLImageElement> {
    if (!url || typeof url !== 'string') {
      throw new ApiRequestError('Не указан адрес атласа скина', 0);
    }
    const needsAuth = withAuth || url.startsWith('/api/admin/');
    const sep = url.includes('?') ? '&' : '?';
    const fullUrl = `${this.base}${url}${sep}_ts=${Date.now()}`;
    let res: Response;
    try {
      res = await fetch(fullUrl, {
        cache: 'no-store',
        headers: this.headers({}, needsAuth),
      });
    } catch {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const serverHint = this.base || origin;
      throw new ApiRequestError(`Не удалось загрузить атлас скина с сервера (${serverHint})`, 0);
    }
    if (!res.ok) throw new ApiRequestError('Не удалось загрузить атлас скина', res.status);
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = objUrl;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }
}
