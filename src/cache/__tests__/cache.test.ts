import cacheAPI, {
  setCache,
  getCache,
  deleteCache,
  type CustomCacheStorage,
} from "../cache.js";
import { serializeResourceId } from "../../utils/serialize-resource-id.js";

const mockDateNow = jest.spyOn(Date, "now");
let currentTime = 1_000_000;

beforeEach(() => {
  currentTime = 1_000_000;
  mockDateNow.mockReturnValue(currentTime);
  cacheAPI.setCustomStorage(null);
  cacheAPI.setCacheSizeLimit(null, null);
  cacheAPI.clearCache();
  localStorage.clear();
});

afterEach(() => {
  jest.clearAllMocks();
  cacheAPI.stopAutomaticCacheCleanup();
});

afterAll(() => {
  mockDateNow.mockRestore();
  cacheAPI.setCustomStorage(null);
  cacheAPI.setCacheSizeLimit(null, null);
  cacheAPI.clearCache();
  localStorage.clear();
});

describe("serializeResourceId", () => {
  test("preserves string keys and handles undefined", () => {
    expect(serializeResourceId(undefined)).toBeUndefined();
    expect(serializeResourceId("my-key")).toBe("my-key");
  });

  test("serializes arrays and plain objects deterministically", () => {
    expect(serializeResourceId(["users", { b: 2, a: 1 }])).toBe(
      serializeResourceId(["users", { a: 1, b: 2 }])
    );
    expect(serializeResourceId(["a-1", "2"])).not.toBe(
      serializeResourceId(["a", "1-2"])
    );
  });

  test("handles special values and circular references safely", () => {
    const circular: Record<string, unknown> = { id: 1 };
    circular.self = circular;
    const key = serializeResourceId([
      new Date("2025-01-01T00:00:00.000Z"),
      BigInt(42),
      new Map([["k", "v"]]),
      new Set([1, 2]),
      circular,
    ]);
    expect(typeof key).toBe("string");
    expect(key).toContain("__bigint__:42");
    expect(key).toContain("__circular__");
  });
});

describe("Memory Cache & localStorage", () => {
  test("setCache and getCache work without TTL and support falsy values", () => {
    setCache("str", "value1");
    setCache("zero", 0);
    setCache("empty", "");
    setCache("bool", false);
    setCache("nil", null);
    setCache("undef", undefined);

    expect(getCache("str")?.value).toBe("value1");
    expect(getCache("zero")?.value).toBe(0);
    expect(getCache("empty")?.value).toBe("");
    expect(getCache("bool")?.value).toBe(false);
    expect(getCache("nil")?.value).toBeNull();
    expect(getCache("undef")).toEqual({
      value: undefined,
      expiry: undefined,
      version: undefined,
    });
  });

  test("setCache with TTL expires correctly", () => {
    setCache("key1", "value1", 1000);
    expect(getCache("key1")?.value).toBe("value1");
    mockDateNow.mockReturnValue(currentTime + 1001);
    expect(getCache("key1")).toBeNull();
  });

  test("overwriting key without TTL removes previous expiration and persistence", () => {
    setCache("key1", "v1", 500, true);
    expect(localStorage.getItem("enhanced_suspense_cache_key1")).not.toBeNull();

    setCache("key1", "v2", undefined, false);
    expect(localStorage.getItem("enhanced_suspense_cache_key1")).toBeNull();

    mockDateNow.mockReturnValue(currentTime + 10_000);
    cacheAPI.cleanupCache();
    expect(getCache("key1")?.value).toBe("v2");
  });

  test("deleteCache and cacheAPI.delete remove entries (string & array keys)", () => {
    setCache("key1", "value1");
    deleteCache("key1");
    expect(getCache("key1")).toBeNull();

    const tupleKey = serializeResourceId(["users", 1])!;
    setCache(tupleKey, "Alice");
    expect(getCache(tupleKey)?.value).toBe("Alice");
    cacheAPI.delete(["users", 1]);
    expect(getCache(tupleKey)).toBeNull();
  });

  test("persist option stores in localStorage and respects cacheVersion across reload", () => {
    setCache("profile", { name: "Roger" }, undefined, true, 1);
    expect(
      localStorage.getItem("enhanced_suspense_cache_profile")
    ).toBe(JSON.stringify({ value: { name: "Roger" }, version: 1 }));

    // Simulate reload: clear memory only, keep localStorage
    cacheAPI.clearCache({ clearLocalStorage: false });
    expect(cacheAPI.getCacheStatus().entryCount).toBe(0);

    // Matching version hydrates from localStorage
    expect(getCache("profile", 1)?.value).toEqual({ name: "Roger" });

    // Simulate reload with bumped version -> invalidates stale v1 persisted entry
    cacheAPI.clearCache({ clearLocalStorage: false });
    expect(getCache("profile", 2)).toBeNull();
    expect(localStorage.getItem("enhanced_suspense_cache_profile")).toBeNull();
  });

  test("clearCache removes all prefixed localStorage entries even if not in memory", () => {
    localStorage.setItem(
      "enhanced_suspense_cache_orphaned",
      JSON.stringify({ value: "old" })
    );
    localStorage.setItem("unrelated_app_key", "keep-me");

    // Passing empty options object should default clearLocalStorage to true
    cacheAPI.clearCache({});

    expect(
      localStorage.getItem("enhanced_suspense_cache_orphaned")
    ).toBeNull();
    expect(localStorage.getItem("unrelated_app_key")).toBe("keep-me");
  });
});

describe("Cache Size Limits & O(1) LRU", () => {
  test("MAX_CACHE_BYTES evicts exact LRU entries even within the same millisecond", () => {
    cacheAPI.setCacheSizeLimit(40);
    setCache("key1", "value1"); // 18 bytes
    setCache("key2", "value2"); // 18 bytes (total 36 <= 40)
    // Touch key1 so key2 becomes least recently used (same Date.now()!)
    expect(getCache("key1")?.value).toBe("value1");

    setCache("key3", "value3"); // 36 + 18 = 54 > 40 -> evicts key2
    expect(getCache("key2")).toBeNull();
    expect(getCache("key1")?.value).toBe("value1");
    expect(getCache("key3")?.value).toBe("value3");
  });

  test("MAX_CACHE_ENTRIES evicts oldest entries and applies retroactively on setCacheSizeLimit", () => {
    setCache("key1", "value1");
    setCache("key2", "value2");
    setCache("key3", "value3");

    cacheAPI.setCacheSizeLimit(null, 2);
    expect(getCache("key1")).toBeNull();
    expect(getCache("key2")?.value).toBe("value2");
    expect(getCache("key3")?.value).toBe("value3");
  });

  test("in-memory eviction does not wipe persisted localStorage entries", () => {
    cacheAPI.setCacheSizeLimit(null, 1);
    setCache("key1", "persisted", undefined, true);
    setCache("key2", "in-memory");

    // key1 was evicted from memory, but still persisted in localStorage
    expect(
      localStorage.getItem("enhanced_suspense_cache_key1")
    ).not.toBeNull();
    expect(getCache("key1")?.value).toBe("persisted");
  });

  test("hydrating from localStorage respects MAX_CACHE_ENTRIES", () => {
    setCache("key1", "v1", 5000, true);
    setCache("key2", "v2", 5000, true);
    cacheAPI.clearCache({ clearLocalStorage: false });

    cacheAPI.setCacheSizeLimit(null, 1);
    expect(getCache("key1")?.value).toBe("v1");
    expect(getCache("key2")?.value).toBe("v2");
    expect(cacheAPI.getCacheStatus().entryCount).toBe(1);
  });
});

describe("Custom Storage", () => {
  test("setCustomStorage delegates get/set/delete/status and handles expiry without extra delete on null", () => {
    const store = new Map<string, { value: any; expiry?: number; version?: number }>();
    const customStorage: CustomCacheStorage = {
      get: jest.fn((key) => store.get(key) ?? null),
      set: jest.fn((key, value, ttl, _persist, version) => {
        store.set(key, {
          value,
          expiry: ttl ? Date.now() + ttl : undefined,
          version,
        });
      }),
      delete: jest.fn((key) => {
        store.delete(key);
      }),
      clear: jest.fn(() => {
        store.clear();
      }),
      status: jest.fn(() => ({
        entryCount: store.size,
        persistentCount: 0,
        expirationCount: 1,
      })),
    };

    cacheAPI.setCustomStorage(customStorage);
    setCache("key1", "value1", 1000, false, 1);
    expect(customStorage.set).toHaveBeenCalledWith(
      "key1",
      "value1",
      1000,
      false,
      1
    );
    expect(getCache("key1", 1)?.value).toBe("value1");

    // Version mismatch invalidates custom storage entry
    expect(getCache("key1", 2)).toBeNull();
    expect(customStorage.delete).toHaveBeenCalledWith("key1");

    // Expiry removes entry
    setCache("key2", "value2", 500);
    mockDateNow.mockReturnValue(currentTime + 600);
    expect(getCache("key2")).toBeNull();
    expect(customStorage.delete).toHaveBeenCalledWith("key2");

    expect(cacheAPI.getCacheStatus()).toEqual({
      isCustomStorage: true,
      entryCount: 0,
      persistentCount: 0,
      expirationCount: 1,
      isCleanupActive: false,
      isServerCacheEnabled: false,
    });
  });
});

describe("Cache Status & Automatic Cleanup", () => {
  test("getCacheStatus reports memory cache accurately", () => {
    setCache("key1", "value1");
    setCache("key2", "value2", 1000);
    setCache("key3", "value3", undefined, true);
    expect(cacheAPI.getCacheStatus()).toEqual({
      isCustomStorage: false,
      entryCount: 3,
      persistentCount: 1,
      expirationCount: 1,
      isCleanupActive: false,
      isServerCacheEnabled: false,
    });
  });

  test("cleanupCache removes expired entries", () => {
    setCache("key1", "value1", 1000);
    setCache("key2", "value2");
    mockDateNow.mockReturnValue(currentTime + 1001);
    cacheAPI.cleanupCache();
    expect(cacheAPI.getCacheStatus().entryCount).toBe(1);
    expect(getCache("key1")).toBeNull();
    expect(getCache("key2")?.value).toBe("value2");
  });

  test("startAutomaticCacheCleanup actually evicts expired entries before getCache is called", () => {
    jest.useFakeTimers({ doNotFake: ["Date"] });
    try {
      setCache("key1", "value1", 1000);
      cacheAPI.startAutomaticCacheCleanup(100);
      expect(cacheAPI.getCacheStatus().isCleanupActive).toBe(true);
      expect(cacheAPI.getCacheStatus().entryCount).toBe(1);

      // Advance mocked clock BEFORE interval fires so cleanup genuinely triggers eviction
      mockDateNow.mockReturnValue(currentTime + 1100);
      jest.advanceTimersByTime(100);

      expect(cacheAPI.getCacheStatus().entryCount).toBe(0);
      cacheAPI.stopAutomaticCacheCleanup();
      expect(cacheAPI.getCacheStatus().isCleanupActive).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("Edge Cases", () => {
  test("invalid keys are ignored", () => {
    setCache("", "value1");
    expect(getCache("")).toBeNull();
    setCache("   ", "value1");
    expect(getCache("   ")).toBeNull();
  });

  test("localStorage error logs warning without throwing", () => {
    const consoleWarnSpy = jest.spyOn(console, "warn").mockImplementation();
    const setItemSpy = jest
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });

    setCache("key1", "value1", undefined, true);
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringContaining('LocalStorage operation "setStringified" failed')
    );

    consoleWarnSpy.mockRestore();
    setItemSpy.mockRestore();
  });
});
