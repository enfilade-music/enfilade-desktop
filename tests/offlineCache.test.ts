import { describe, expect, it } from "vitest";
import { type CacheLike, OfflineAudioCache, offlineCacheKey, trackIdFromCacheKey } from "../src/player/offlineCache";

function memoryCache(): CacheLike {
  const store = new Map<string, Response>();
  return {
    async match(key) {
      return store.get(key)?.clone();
    },
    async put(key, response) {
      store.set(key, response);
    },
    async delete(key) {
      return store.delete(key);
    },
    async keys() {
      return Array.from(store.keys()).map((url) => new Request(url));
    },
  };
}

describe("OfflineAudioCache", () => {
  it("encodes and decodes cache keys", () => {
    const key = offlineCacheKey("track/123");
    expect(trackIdFromCacheKey(key)).toBe("track/123");
    expect(trackIdFromCacheKey("https://example.com/other")).toBeNull();
  });

  it("saves, lists, and deletes cached tracks", async () => {
    const mem = memoryCache();
    const cache = new OfflineAudioCache(async () => mem);

    expect((await cache.listDownloadedIds()).size).toBe(0);

    await cache.save("t1", new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    expect(Array.from(await cache.listDownloadedIds())).toEqual(["t1"]);

    expect(await cache.delete("t1")).toBe(true);
    expect((await cache.listDownloadedIds()).size).toBe(0);
  });
});
