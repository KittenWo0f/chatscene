import type {
  CustomAssetEntry,
  SceneDocument,
  SceneRouteConfig,
  SceneSummary,
} from '@chatscene/shared';
import { getToken } from '../auth.js';

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details: string[] = [],
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export class SceneApiClient {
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

  async getActiveScene(route: string): Promise<{ scene: SceneDocument; route: string; routes: SceneRouteConfig }> {
    return this.request(`/api/scenes/active?route=${encodeURIComponent(route)}`, {}, false);
  }

  async listAdminScenes(): Promise<{ scenes: SceneSummary[]; routes: SceneRouteConfig }> {
    return this.request('/api/admin/scenes');
  }

  async getAdminScene(id: string): Promise<{
    id: string;
    isBuiltin: boolean;
    draft: SceneDocument;
    published: SceneDocument | null;
    summary: SceneSummary;
  }> {
    return this.request(`/api/admin/scenes/${encodeURIComponent(id)}`);
  }

  async createBlankScene(name: string, id?: string): Promise<{ summary: SceneSummary; draft: SceneDocument }> {
    return this.request('/api/admin/scenes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'blank', name, ...(id ? { id } : {}) }),
    });
  }

  async duplicateScene(sourceId: string, name?: string): Promise<{ summary: SceneSummary; draft: SceneDocument }> {
    return this.request('/api/admin/scenes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'duplicate', sourceId, ...(name ? { name } : {}) }),
    });
  }

  async importScene(doc: unknown, name?: string): Promise<{ summary: SceneSummary; draft: SceneDocument }> {
    const rawJson = typeof doc === 'string' ? doc : JSON.stringify(doc);
    return this.request('/api/admin/scenes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'import', rawJson, ...(name ? { name } : {}) }),
    });
  }

  async saveDraft(id: string, doc: SceneDocument): Promise<{ summary: SceneSummary; draft: SceneDocument }> {
    return this.request(`/api/admin/scenes/${encodeURIComponent(id)}/draft`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ doc }),
    });
  }

  async publishScene(id: string): Promise<{ summary: SceneSummary; published: SceneDocument }> {
    return this.request(`/api/admin/scenes/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
    });
  }

  async renameScene(id: string, name: string): Promise<{ summary: SceneSummary; draft: SceneDocument }> {
    return this.request(`/api/admin/scenes/${encodeURIComponent(id)}/rename`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
  }

  async deleteScene(id: string): Promise<void> {
    await this.request(`/api/admin/scenes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  async updateRoutes(routes: SceneRouteConfig): Promise<{ routes: SceneRouteConfig }> {
    return this.request('/api/admin/scene-routes', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(routes),
    });
  }

  async listAssets(): Promise<{ assets: CustomAssetEntry[] }> {
    return this.request('/api/admin/assets');
  }

  async uploadAsset(file: File, usage: 'asset' | 'background' = 'asset'): Promise<{ asset: CustomAssetEntry }> {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const dataBase64 = btoa(bin);
    const lower = file.name.toLowerCase();
    const fallbackMime = lower.endsWith('.svg')
      ? 'image/svg+xml'
      : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
        ? 'image/jpeg'
        : lower.endsWith('.webp')
          ? 'image/webp'
          : 'image/png';
    return this.request('/api/admin/assets/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: file.name,
        mime: file.type || fallbackMime,
        dataBase64,
        usage,
      }),
    });
  }

  async deleteAsset(id: string, force = false): Promise<void> {
    await this.request(`/api/admin/assets/${encodeURIComponent(id)}${force ? '?force=1' : ''}`, {
      method: 'DELETE',
    });
  }
}
