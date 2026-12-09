import type { ResourceId } from "../types/types.js";
import { serializeResourceId } from "../utils/serialize-resource-id.js";

export type CacheEntry<T = any> = {
  value: T;
  expiry?: number | undefined;
  version?: number | undefined;
};

/**
 * Interface for custom storage implementations to be used with the caching system.
 * Implement this interface to define how cache entries are stored, retrieved, and managed
 * when using `setCustomStorage`. All methods are required unless marked as optional.
 */
export type CustomCacheStorage = {
  get(key: string): CacheEntry | null;
  set(
    key: string,
    value: any,
    ttl?: number,
    persist?: boolean,
    version?: number
  ): void;
  delete(key: string): void;
  cleanup?(): void;
  clear?(): void;
  status?():
    | {
        entryCount?: number;
        persistentCount?: number;
        expirationCount?: number;
      }
    | undefined;
};

export type CacheStatus = {
  isCustomStorage: boolean;
  entryCount: number | undefined;
  persistentCount: number | undefined;
  expirationCount: number | undefined;
  isCleanupActive: boolean;
  isServerCacheEnabled: boolean;
};

type InternalMemoryEntry = {
  entry: CacheEntry;
  size: number;
};

type InvalidationHook = (serializedKey?: string) => void;

const DEFAULT_CLEANUP_INTERVAL_MS = 60000;
const CACHE_KEY_PREFIX = "enhanced_suspense_cache_";

const memoryCache = new Map<string, InternalMemoryEntry>();
const memoryExpirationMap = new Map<string, number>();
const customStorageExpirationMap = new Map<string, number>();
const customStorageVersionMap = new Map<string, number | undefined>();

const keyInvalidationListeners = new Map<string, Set<() => void>>();
const globalInvalidationListeners = new Set<() => void>();
const internalInvalidationHooks = new Set<InvalidationHook>();

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function getLocalStorage(): Storage | null {
  try {
    if (
      typeof window !== "undefined" &&
      typeof window.localStorage !== "undefined"
    ) {
      return window.localStorage;
    }
  } catch {
    // Restricted storage context (e.g. sandboxed iframe / private mode)
  }
  return null;
}

const cacheState = {
  cleanupInterval: null as ReturnType<typeof setInterval> | null,
  MAX_CACHE_BYTES: null as number | null,
  MAX_CACHE_ENTRIES: null as number | null,
  currentCacheBytes: 0,
  customStorage: null as CustomCacheStorage | null,
  serverCacheEnabled: false,
};

function canUseDefaultMemoryCache(): boolean {
  return isBrowser() || cacheState.serverCacheEnabled;
}

export function isNotExpired(expiry?: number): boolean {
  return expiry === undefined || Date.now() <= expiry;
}

function isValidCacheKey(cacheKey: string): boolean {
  return typeof cacheKey === "string" && cacheKey.trim() !== "";
}

function isValidTTL(ttl: number | undefined): ttl is number {
  return typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0;
}

function isValidCacheEntry(cacheEntry: unknown): cacheEntry is CacheEntry {
  if (cacheEntry === null || typeof cacheEntry !== "object") return false;
  const candidate = cacheEntry as Record<string, unknown>;
  return (
    "value" in candidate &&
    (candidate.expiry === undefined || typeof candidate.expiry === "number") &&
    (candidate.version === undefined || typeof candidate.version === "number")
  );
}

function estimateCacheEntrySize(
  cacheEntry: CacheEntry,
  cacheKey: string
): number {
  if (typeof TextEncoder === "undefined") {
    console.warn(
      `TextEncoder not available, skipping size estimation for "${cacheKey}"`
    );
    return 0;
  }

  try {
    const jsonString = JSON.stringify(cacheEntry);
    return new TextEncoder().encode(jsonString).byteLength;
  } catch {
    console.warn(`Failed to estimate size for cache entry "${cacheKey}"`);
    return 0;
  }
}

function getLocalStorageRaw(cacheKey: string): string | null {
  const storage = getLocalStorage();
  if (!storage || !isValidCacheKey(cacheKey)) return null;
  const prefixedKey = `${CACHE_KEY_PREFIX}${cacheKey}`;
  try {
    return storage.getItem(prefixedKey);
  } catch (error) {
    console.warn(
      `LocalStorage operation "get" failed for key "${prefixedKey}": ${error}`
    );
    return null;
  }
}

function getLocalStorageParsed(cacheKey: string): unknown {
  const storage = getLocalStorage();
  if (!storage || !isValidCacheKey(cacheKey)) return undefined;
  const prefixedKey = `${CACHE_KEY_PREFIX}${cacheKey}`;
  try {
    const raw = storage.getItem(prefixedKey);
    return raw !== null ? JSON.parse(raw) : undefined;
  } catch (error) {
    console.warn(
      `LocalStorage operation "getParsed" failed for key "${prefixedKey}": ${error}`
    );
    return undefined;
  }
}

function setLocalStorageEntry(cacheKey: string, entry: CacheEntry): boolean {
  const storage = getLocalStorage();
  if (!storage || !isValidCacheKey(cacheKey)) return false;
  const prefixedKey = `${CACHE_KEY_PREFIX}${cacheKey}`;
  try {
    storage.setItem(prefixedKey, JSON.stringify(entry));
    return true;
  } catch (error) {
    console.warn(
      `LocalStorage operation "setStringified" failed for key "${prefixedKey}": ${error}`
    );
    return false;
  }
}

function removeLocalStorageEntry(cacheKey: string): void {
  const storage = getLocalStorage();
  if (!storage || !isValidCacheKey(cacheKey)) return;
  const prefixedKey = `${CACHE_KEY_PREFIX}${cacheKey}`;
  try {
    storage.removeItem(prefixedKey);
  } catch (error) {
    console.warn(
      `LocalStorage operation "remove" failed for key "${prefixedKey}": ${error}`
    );
  }
}

function listPrefixedLocalStorageKeys(storage: Storage): string[] {
  const keys: string[] = [];
  try {
    for (const key of Object.keys(storage)) {
      if (key.startsWith(CACHE_KEY_PREFIX)) {
        keys.push(key.slice(CACHE_KEY_PREFIX.length));
      }
    }
  } catch {
    // Fallback to Storage.length / Storage.key(i)
    try {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key && key.startsWith(CACHE_KEY_PREFIX)) {
          keys.push(key.slice(CACHE_KEY_PREFIX.length));
        }
      }
    } catch {
      // Ignore inaccessible storage
    }
  }
  return keys;
}

function touchMemoryEntry(cacheKey: string, item: InternalMemoryEntry): void {
  memoryCache.delete(cacheKey);
  memoryCache.set(cacheKey, item);
}

function removeMemoryOnly(cacheKey: string): void {
  const existing = memoryCache.get(cacheKey);
  if (existing) {
    cacheState.currentCacheBytes = Math.max(
      0,
      cacheState.currentCacheBytes - existing.size
    );
    memoryCache.delete(cacheKey);
  }
  memoryExpirationMap.delete(cacheKey);
}

function evictMemoryForIncoming(incomingSize: number): void {
  if (cacheState.MAX_CACHE_BYTES !== null) {
    while (
      cacheState.currentCacheBytes + incomingSize >
        cacheState.MAX_CACHE_BYTES &&
      memoryCache.size > 0
    ) {
      const oldestKey = memoryCache.keys().next().value;
      if (oldestKey === undefined) break;
      removeMemoryOnly(oldestKey);
    }
  }
}

function evictMemoryForMaxEntries(): void {
  if (cacheState.MAX_CACHE_ENTRIES !== null) {
    while (memoryCache.size > cacheState.MAX_CACHE_ENTRIES) {
      const oldestKey = memoryCache.keys().next().value;
      if (oldestKey === undefined) break;
      removeMemoryOnly(oldestKey);
    }
  }
}

function writeMemoryEntry(
  cacheKey: string,
  entry: CacheEntry,
  persist: boolean
): void {
  const existing = memoryCache.get(cacheKey);
  if (existing) {
    cacheState.currentCacheBytes = Math.max(
      0,
      cacheState.currentCacheBytes - existing.size
    );
    memoryCache.delete(cacheKey);
  }

  const size =
    cacheState.MAX_CACHE_BYTES !== null
      ? estimateCacheEntrySize(entry, cacheKey)
      : 0;

  evictMemoryForIncoming(size);

  memoryCache.set(cacheKey, { entry, size });
  cacheState.currentCacheBytes += size;

  if (entry.expiry !== undefined) {
    memoryExpirationMap.set(cacheKey, entry.expiry);
  } else {
    memoryExpirationMap.delete(cacheKey);
  }

  if (persist) {
    setLocalStorageEntry(cacheKey, entry);
  } else if (getLocalStorageRaw(cacheKey) !== null) {
    removeLocalStorageEntry(cacheKey);
  }

  evictMemoryForMaxEntries();
}

function matchesVersion(
  entryVersion: number | undefined,
  expectedVersion: number | undefined
): boolean {
  return entryVersion === expectedVersion;
}

function getFromMemoryStorage(
  cacheKey: string,
  expectedVersion?: number
): CacheEntry | null {
  if (!canUseDefaultMemoryCache()) return null;

  const memoryItem = memoryCache.get(cacheKey);
  if (memoryItem !== undefined) {
    const { entry } = memoryItem;
    if (
      !isNotExpired(entry.expiry) ||
      !matchesVersion(entry.version, expectedVersion)
    ) {
      removeMemoryOnly(cacheKey);
      removeLocalStorageEntry(cacheKey);
      return null;
    }
    touchMemoryEntry(cacheKey, memoryItem);
    return entry;
  }

  const persisted = getLocalStorageParsed(cacheKey);
  if (persisted === undefined) return null;

  if (!isValidCacheEntry(persisted)) {
    removeLocalStorageEntry(cacheKey);
    return null;
  }

  if (
    !isNotExpired(persisted.expiry) ||
    !matchesVersion(persisted.version, expectedVersion)
  ) {
    removeLocalStorageEntry(cacheKey);
    memoryExpirationMap.delete(cacheKey);
    return null;
  }

  const size =
    cacheState.MAX_CACHE_BYTES !== null
      ? estimateCacheEntrySize(persisted, cacheKey)
      : 0;
  evictMemoryForIncoming(size);
  memoryCache.set(cacheKey, { entry: persisted, size });
  cacheState.currentCacheBytes += size;
  if (persisted.expiry !== undefined) {
    memoryExpirationMap.set(cacheKey, persisted.expiry);
  }
  evictMemoryForMaxEntries();

  return persisted;
}

function setCustomStorageEntry(
  cacheKey: string,
  value: any,
  ttl?: number,
  persist: boolean = false,
  version?: number
): void {
  if (!cacheState.customStorage) return;
  try {
    cacheState.customStorage.set(cacheKey, value, ttl, persist, version);
    if (isValidTTL(ttl) && !cacheState.customStorage.cleanup) {
      customStorageExpirationMap.set(cacheKey, Date.now() + ttl);
    } else {
      customStorageExpirationMap.delete(cacheKey);
    }
    if (version !== undefined) {
      customStorageVersionMap.set(cacheKey, version);
    } else {
      customStorageVersionMap.delete(cacheKey);
    }
  } catch (error) {
    console.warn(`Custom storage set failed for key "${cacheKey}": ${error}`);
  }
}

function deleteFromCustomStorage(cacheKey: string): void {
  if (!cacheState.customStorage) return;
  try {
    cacheState.customStorage.delete(cacheKey);
  } catch (error) {
    console.warn(
      `Custom storage delete failed for key "${cacheKey}": ${error}`
    );
  } finally {
    customStorageExpirationMap.delete(cacheKey);
    customStorageVersionMap.delete(cacheKey);
  }
}

function getFromCustomStorage(
  cacheKey: string,
  expectedVersion?: number
): CacheEntry | null {
  if (!cacheState.customStorage) return null;

  const trackedExpiry = customStorageExpirationMap.get(cacheKey);
  if (trackedExpiry !== undefined && !isNotExpired(trackedExpiry)) {
    try {
      const existing = cacheState.customStorage.get(cacheKey);
      if (existing !== null && existing !== undefined) {
        deleteFromCustomStorage(cacheKey);
      } else {
        customStorageExpirationMap.delete(cacheKey);
        customStorageVersionMap.delete(cacheKey);
      }
    } catch (error) {
      console.warn(`Custom storage get failed for key "${cacheKey}": ${error}`);
    }
    return null;
  }

  try {
    const entry = cacheState.customStorage.get(cacheKey);
    if (entry === null || entry === undefined) return null;

    if (!isNotExpired(entry.expiry)) {
      deleteFromCustomStorage(cacheKey);
      return null;
    }

    const storedVersion =
      entry.version !== undefined
        ? entry.version
        : customStorageVersionMap.get(cacheKey);
    if (!matchesVersion(storedVersion, expectedVersion)) {
      deleteFromCustomStorage(cacheKey);
      return null;
    }

    return entry;
  } catch (error) {
    console.warn(`Custom storage get failed for key "${cacheKey}": ${error}`);
    return null;
  }
}

function cleanupCustomStorage(): void {
  if (!cacheState.customStorage) return;
  if (cacheState.customStorage.cleanup) {
    try {
      cacheState.customStorage.cleanup();
    } catch (error) {
      console.warn(`Custom storage cleanup failed: ${error}`);
    }
    return;
  }

  const now = Date.now();
  for (const [cacheKey, expiry] of Array.from(customStorageExpirationMap)) {
    if (now > expiry) {
      deleteFromCustomStorage(cacheKey);
    }
  }
}

function cleanupMemoryStorage(): void {
  const now = Date.now();

  for (const [cacheKey, expiry] of Array.from(memoryExpirationMap)) {
    if (now > expiry) {
      removeMemoryOnly(cacheKey);
      removeLocalStorageEntry(cacheKey);
    }
  }

  const storage = getLocalStorage();
  if (!storage) return;

  for (const cacheKey of listPrefixedLocalStorageKeys(storage)) {
    const parsed = getLocalStorageParsed(cacheKey);
    if (parsed === undefined || !isValidCacheEntry(parsed)) {
      console.warn(`Removed corrupt localStorage entry for key "${cacheKey}"`);
      removeLocalStorageEntry(cacheKey);
      memoryExpirationMap.delete(cacheKey);
      continue;
    }
    if (parsed.expiry !== undefined && now > parsed.expiry) {
      removeLocalStorageEntry(cacheKey);
      removeMemoryOnly(cacheKey);
    }
  }
}

function getPersistentAndExpirationCount(): {
  persistentCount: number;
  expirationCount: number;
} {
  let persistentCount = 0;
  let expirationCount = 0;
  const now = Date.now();
  const countedPersistedKeys = new Set<string>();

  const storage = getLocalStorage();
  if (storage) {
    for (const cacheKey of listPrefixedLocalStorageKeys(storage)) {
      const parsed = getLocalStorageParsed(cacheKey);
      if (
        isValidCacheEntry(parsed) &&
        (parsed.expiry === undefined || now <= parsed.expiry)
      ) {
        persistentCount++;
        countedPersistedKeys.add(cacheKey);
        if (parsed.expiry !== undefined) expirationCount++;
      }
    }
  }

  for (const [cacheKey, { entry }] of memoryCache) {
    if (
      !countedPersistedKeys.has(cacheKey) &&
      entry.expiry !== undefined &&
      now <= entry.expiry
    ) {
      expirationCount++;
    }
  }

  return { persistentCount, expirationCount };
}

/**
 * Registers an internal hook called whenever keys are invalidated or cleared.
 * @internal
 */
export function registerInvalidationHook(hook: InvalidationHook): () => void {
  internalInvalidationHooks.add(hook);
  return () => {
    internalInvalidationHooks.delete(hook);
  };
}

/**
 * Subscribes a mounted component/hook to invalidation notifications for a key.
 * @internal
 */
export function subscribeToInvalidation(
  serializedKey: string | undefined,
  listener: () => void
): () => void {
  if (!serializedKey || !isValidCacheKey(serializedKey)) {
    globalInvalidationListeners.add(listener);
    return () => {
      globalInvalidationListeners.delete(listener);
    };
  }

  let set = keyInvalidationListeners.get(serializedKey);
  if (!set) {
    set = new Set();
    keyInvalidationListeners.set(serializedKey, set);
  }
  set.add(listener);

  return () => {
    const listeners = keyInvalidationListeners.get(serializedKey);
    if (!listeners) return;
    listeners.delete(listener);
    if (listeners.size === 0) {
      keyInvalidationListeners.delete(serializedKey);
    }
  };
}

function notifyInvalidation(serializedKey?: string): void {
  for (const hook of Array.from(internalInvalidationHooks)) {
    hook(serializedKey);
  }

  if (serializedKey !== undefined) {
    const listeners = keyInvalidationListeners.get(serializedKey);
    if (listeners) {
      for (const listener of Array.from(listeners)) {
        listener();
      }
    }
    return;
  }

  for (const listeners of Array.from(keyInvalidationListeners.values())) {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }
  for (const listener of Array.from(globalInvalidationListeners)) {
    listener();
  }
}

/**
 * Sets the maximum size limit for the in-memory cache in bytes and/or entry count,
 * immediately evicting least recently used entries if limits are currently exceeded.
 */
function setCacheSizeLimit(
  bytes: number | null,
  entries: number | null = null
): void {
  cacheState.MAX_CACHE_BYTES =
    bytes !== null && Number.isFinite(bytes) && bytes > 0 ? bytes : null;
  cacheState.MAX_CACHE_ENTRIES =
    entries !== null && Number.isFinite(entries) && entries > 0
      ? Math.floor(entries)
      : null;

  if (cacheState.MAX_CACHE_BYTES !== null) {
    let total = 0;
    for (const [key, item] of memoryCache) {
      item.size = estimateCacheEntrySize(item.entry, key);
      total += item.size;
    }
    cacheState.currentCacheBytes = total;
  } else {
    for (const item of memoryCache.values()) {
      item.size = 0;
    }
    cacheState.currentCacheBytes = 0;
  }

  evictMemoryForIncoming(0);
  evictMemoryForMaxEntries();
}

/**
 * Enables or disables default in-memory caching in non-browser (SSR/Node) environments.
 * Disabled by default to prevent cross-request data leaks between users during SSR.
 */
function setServerCacheEnabled(enabled: boolean): void {
  cacheState.serverCacheEnabled = Boolean(enabled);
}

/**
 * Sets a custom storage implementation or reverts to default memory and localStorage.
 */
function setCustomStorage(storage: CustomCacheStorage | null): void {
  cacheState.customStorage = storage;
  customStorageExpirationMap.clear();
  customStorageVersionMap.clear();
}

/**
 * Manually triggers cleanup of expired cache entries from both custom and memory/localStorage storage.
 */
function cleanupCache(): void {
  cleanupCustomStorage();
  cleanupMemoryStorage();
}

/**
 * Starts periodic cleanup of expired cache entries at the specified interval.
 */
function startAutomaticCacheCleanup(
  intervalMs: number = DEFAULT_CLEANUP_INTERVAL_MS
): void {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;
  if (cacheState.cleanupInterval !== null) return;
  const interval = setInterval(cleanupCache, intervalMs);
  if (typeof (interval as { unref?: () => void }).unref === "function") {
    (interval as { unref: () => void }).unref();
  }
  cacheState.cleanupInterval = interval;
}

/**
 * Stops periodic cache cleanup, if active.
 */
function stopAutomaticCacheCleanup(): void {
  if (cacheState.cleanupInterval !== null) {
    clearInterval(cacheState.cleanupInterval);
    cacheState.cleanupInterval = null;
  }
}

/**
 * Retrieves the current status of the cache system.
 */
function getCacheStatus(): CacheStatus {
  const isCleanupActive = cacheState.cleanupInterval !== null;
  const isServerCacheEnabled = cacheState.serverCacheEnabled;

  if (cacheState.customStorage) {
    try {
      const status = cacheState.customStorage.status?.();
      return {
        isCustomStorage: true,
        entryCount: status?.entryCount,
        persistentCount: status?.persistentCount,
        expirationCount: status?.expirationCount,
        isCleanupActive,
        isServerCacheEnabled,
      };
    } catch (error) {
      console.warn(`Failed to retrieve custom storage status: ${error}`);
      return {
        isCustomStorage: true,
        entryCount: undefined,
        persistentCount: undefined,
        expirationCount: undefined,
        isCleanupActive,
        isServerCacheEnabled,
      };
    }
  }

  const { persistentCount, expirationCount } =
    getPersistentAndExpirationCount();
  return {
    isCustomStorage: false,
    entryCount: memoryCache.size,
    persistentCount,
    expirationCount,
    isCleanupActive,
    isServerCacheEnabled,
  };
}

/**
 * Clears all cache entries, optionally including all prefixed `localStorage` entries.
 */
function clearCache(options: { clearLocalStorage?: boolean } = {}): void {
  const { clearLocalStorage = true } = options;

  if (cacheState.customStorage) {
    if (cacheState.customStorage.clear) {
      try {
        cacheState.customStorage.clear();
        customStorageExpirationMap.clear();
        customStorageVersionMap.clear();
      } catch (error) {
        console.warn(`Custom storage clear failed: ${error}`);
      }
    } else {
      console.warn(
        "Clear custom storage is not supported; implement clear() in your CustomCacheStorage."
      );
    }
    for (const hook of Array.from(internalInvalidationHooks)) {
      hook(undefined);
    }
    return;
  }

  if (clearLocalStorage) {
    const storage = getLocalStorage();
    if (storage) {
      for (const cacheKey of listPrefixedLocalStorageKeys(storage)) {
        removeLocalStorageEntry(cacheKey);
      }
    }
  }

  memoryCache.clear();
  memoryExpirationMap.clear();
  cacheState.currentCacheBytes = 0;

  for (const hook of Array.from(internalInvalidationHooks)) {
    hook(undefined);
  }
}

/**
 * Deletes a specific cache entry without forcing mounted components to refetch.
 */
function deleteCacheEntry(resourceId: ResourceId): void {
  const key = serializeResourceId(resourceId);
  if (!key) return;
  deleteCache(key);
}

/**
 * Deletes cached data for `resourceId` (or all entries if omitted) and triggers
 * mounted `EnhancedSuspense` components watching that resource to refetch.
 */
function invalidate(resourceId?: ResourceId): void {
  if (resourceId === undefined) {
    clearCache();
    notifyInvalidation(undefined);
    return;
  }

  const key = serializeResourceId(resourceId);
  if (!key || !isValidCacheKey(key)) return;
  deleteCache(key);
  notifyInvalidation(key);
}

/**
 * Deletes a cache entry by serialized key.
 * @internal
 */
export function deleteCache(cacheKey: string): void {
  if (!isValidCacheKey(cacheKey)) return;
  if (cacheState.customStorage) {
    deleteFromCustomStorage(cacheKey);
    return;
  }
  if (!canUseDefaultMemoryCache()) return;
  removeMemoryOnly(cacheKey);
  removeLocalStorageEntry(cacheKey);
}

/**
 * Stores a value in the cache with an optional TTL, persistence flag, and version.
 * Returns `true` if the value was stored, or `false` if skipped (invalid key or SSR disabled).
 * @internal
 */
export function setCache(
  cacheKey: string,
  value: any,
  ttl?: number,
  persist: boolean = false,
  version?: number
): boolean {
  if (!isValidCacheKey(cacheKey)) return false;

  if (cacheState.customStorage) {
    setCustomStorageEntry(cacheKey, value, ttl, persist, version);
    return true;
  }

  if (!canUseDefaultMemoryCache()) return false;

  const entry: CacheEntry = {
    value,
    expiry: isValidTTL(ttl) ? Date.now() + ttl : undefined,
    version,
  };
  writeMemoryEntry(cacheKey, entry, persist);
  return true;
}

/**
 * Retrieves a value from the cache if it exists, has not expired, and matches `version`.
 * @internal
 */
export function getCache(
  cacheKey: string,
  expectedVersion?: number
): CacheEntry | null {
  if (!isValidCacheKey(cacheKey)) return null;
  return cacheState.customStorage
    ? getFromCustomStorage(cacheKey, expectedVersion)
    : getFromMemoryStorage(cacheKey, expectedVersion);
}

type CacheAPI = Readonly<{
  setCacheSizeLimit(bytes: number | null, entries?: number | null): void;
  setServerCacheEnabled(enabled: boolean): void;
  setCustomStorage(storage: CustomCacheStorage | null): void;
  cleanupCache(): void;
  startAutomaticCacheCleanup(intervalMs?: number): void;
  stopAutomaticCacheCleanup(): void;
  getCacheStatus(): CacheStatus;
  clearCache(options?: { clearLocalStorage?: boolean }): void;
  delete(resourceId: ResourceId): void;
  invalidate(resourceId?: ResourceId): void;
}>;

const cacheAPI: CacheAPI = Object.freeze({
  setCacheSizeLimit,
  setServerCacheEnabled,
  setCustomStorage,
  cleanupCache,
  startAutomaticCacheCleanup,
  stopAutomaticCacheCleanup,
  getCacheStatus,
  clearCache,
  delete: deleteCacheEntry,
  invalidate,
});

export default cacheAPI;
