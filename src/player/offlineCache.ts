// Offline audio cache backed by the standard Cache API (works in Tauri WKWebView and browsers).
const CACHE_NAME = "enfilade-offline-audio-v1";
const KEY_PREFIX = "https://enfilade.local/offline/";

export function offlineCacheKey(trackId: string): string {
  return `${KEY_PREFIX}${encodeURIComponent(trackId)}`;
}

export function trackIdFromCacheKey(url: string): string | null {
  if (!url.startsWith(KEY_PREFIX)) return null;
  return decodeURIComponent(url.slice(KEY_PREFIX.length));
}

export interface CacheLike {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
  delete(key: string): Promise<boolean>;
  keys(): Promise<readonly Request[]>;
}

async function openDefaultCache(): Promise<CacheLike | null> {
  if (typeof caches === "undefined") return null;
  return caches.open(CACHE_NAME);
}

export class OfflineAudioCache {
  private readonly getCache: () => Promise<CacheLike | null>;

  constructor(getCache: () => Promise<CacheLike | null> = openDefaultCache) {
    this.getCache = getCache;
  }

  async listDownloadedIds(): Promise<Set<string>> {
    const cache = await this.getCache();
    if (!cache) return new Set();
    const keys = await cache.keys();
    const ids = new Set<string>();
    for (const req of keys) {
      const id = trackIdFromCacheKey(req.url);
      if (id) ids.add(id);
    }
    return ids;
  }

  async getBlobUrl(trackId: string): Promise<string | null> {
    const cache = await this.getCache();
    if (!cache) return null;
    const resp = await cache.match(offlineCacheKey(trackId));
    if (!resp) return null;
    const blob = await resp.blob();
    return URL.createObjectURL(blob);
  }

  async save(trackId: string, response: Response): Promise<void> {
    const cache = await this.getCache();
    if (!cache) throw new Error("Offline cache unavailable");
    await cache.put(offlineCacheKey(trackId), response.clone());
  }

  async delete(trackId: string): Promise<boolean> {
    const cache = await this.getCache();
    if (!cache) return false;
    return cache.delete(offlineCacheKey(trackId));
  }
}
