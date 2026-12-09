/**
 * @jest-environment node
 */
import cacheAPI, { getCache, setCache } from "../cache.js";

describe("SSR cache safety (Node environment)", () => {
  afterEach(() => {
    cacheAPI.setServerCacheEnabled(false);
    cacheAPI.clearCache();
  });

  test("disables default module-level memory cache in SSR by default to prevent cross-user leaks", () => {
    expect(typeof window).toBe("undefined");
    expect(setCache("user-profile", { user: "Alice" })).toBe(false);
    expect(getCache("user-profile")).toBeNull();
    expect(cacheAPI.getCacheStatus().entryCount).toBe(0);
    expect(cacheAPI.getCacheStatus().isServerCacheEnabled).toBe(false);
  });

  test("allows explicit opt-in via setServerCacheEnabled(true)", () => {
    cacheAPI.setServerCacheEnabled(true);
    expect(setCache("shared-config", { theme: "dark" })).toBe(true);
    expect(getCache("shared-config")?.value).toEqual({ theme: "dark" });
    expect(cacheAPI.getCacheStatus().isServerCacheEnabled).toBe(true);
  });
});
