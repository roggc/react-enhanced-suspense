import { useCallback, useEffect, useRef, useState } from "react";
import {
  deleteCache,
  getCache,
  registerInvalidationHook,
  setCache,
  subscribeToInvalidation,
} from "../cache/cache.js";
import type {
  BackoffStrategy,
  ResourceContext,
  ResourceFactory,
  ResourceId,
  ShouldRetryFn,
} from "../types/types.js";
import { serializeResourceId } from "../utils/serialize-resource-id.js";

export type UsePromiseOptions<T> = {
  resource: ResourceFactory<T>;
  enabled?: boolean | undefined;
  resourceId?: ResourceId | undefined;
  retry?: boolean | undefined;
  retryCount?: number | undefined;
  retryDelay?: number | undefined;
  retryBackoff?: BackoffStrategy | undefined;
  shouldRetry?: ShouldRetryFn | undefined;
  cache?: boolean | undefined;
  cacheTTL?: number | undefined;
  cacheVersion?: number | undefined;
  cachePersist?: boolean | undefined;
};

export type UsePromiseResult<T> = {
  promise: Promise<T> | undefined;
  attempt: number;
  hasSyncValue: boolean;
  syncValue: T | undefined;
  requestKey: string;
  retryManually: () => void;
};

type RequestRecord<T> = {
  requestKey: string;
  sharedKey?: string | undefined;
  promise: Promise<T>;
  abortController: AbortController;
  status: "pending" | "fulfilled" | "rejected";
  wasCached: boolean;
  value?: T;
  error?: unknown;
  attempt: number;
  refCount: number;
  abortScheduled: boolean;
  attemptListeners: Set<(attempt: number) => void>;
};

const sharedInFlight = new Map<string, RequestRecord<any>>();

registerInvalidationHook((serializedKey) => {
  if (serializedKey === undefined) {
    for (const [key, record] of Array.from(sharedInFlight)) {
      if (record.status === "pending") {
        record.abortController.abort();
      }
      sharedInFlight.delete(key);
    }
    return;
  }

  const prefix = `${serializedKey}::v`;
  for (const [key, record] of Array.from(sharedInFlight)) {
    if (key.startsWith(prefix)) {
      if (record.status === "pending") {
        record.abortController.abort();
      }
      sharedInFlight.delete(key);
    }
  }
});

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) {
      resolve();
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function computeDelay(
  attempt: number,
  retryDelay: number,
  retryBackoff?: BackoffStrategy
): number {
  const baseDelay =
    typeof retryDelay === "number" && Number.isFinite(retryDelay) && retryDelay > 0
      ? retryDelay
      : 0;

  if (retryBackoff === "exponential") {
    return baseDelay * Math.pow(2, attempt);
  }
  if (retryBackoff === "linear") {
    return baseDelay * (attempt + 1);
  }
  if (typeof retryBackoff === "function") {
    const computed = retryBackoff(attempt, baseDelay);
    return typeof computed === "number" && Number.isFinite(computed) && computed > 0
      ? computed
      : 0;
  }
  return baseDelay;
}

function scheduleCleanupIfUnused(record: RequestRecord<any>): void {
  if (record.abortScheduled) return;
  record.abortScheduled = true;

  Promise.resolve().then(() => {
    record.abortScheduled = false;
    if (record.refCount > 0) return;

    if (record.status === "pending") {
      record.abortController.abort();
    }
    if (record.sharedKey && sharedInFlight.get(record.sharedKey) === record) {
      sharedInFlight.delete(record.sharedKey);
    }
  });
}

function createRequestRecord<T>(params: {
  requestKey: string;
  sharedKey?: string | undefined;
  resource: ResourceFactory<T>;
  retry: boolean;
  retryCount: number;
  retryDelay: number;
  retryBackoff?: BackoffStrategy | undefined;
  shouldRetry?: ShouldRetryFn | undefined;
  cacheKey?: string | undefined;
  cacheTTL?: number | undefined;
  cacheVersion?: number | undefined;
  cachePersist: boolean;
}): RequestRecord<T> {
  const {
    requestKey,
    sharedKey,
    resource,
    retry,
    retryCount,
    retryDelay,
    retryBackoff,
    shouldRetry,
    cacheKey,
    cacheTTL,
    cacheVersion,
    cachePersist,
  } = params;

  const abortController = new AbortController();
  const { signal } = abortController;
  const maxRetries = retry
    ? Math.max(0, Number.isFinite(retryCount) ? Math.floor(retryCount) : 0)
    : 0;

  const record: RequestRecord<T> = {
    requestKey,
    sharedKey,
    promise: undefined as unknown as Promise<T>,
    abortController,
    status: "pending",
    wasCached: false,
    attempt: 0,
    refCount: 0,
    abortScheduled: false,
    attemptListeners: new Set(),
  };

  const notifyAttempt = (attempt: number) => {
    record.attempt = attempt;
    for (const listener of Array.from(record.attemptListeners)) {
      listener(attempt);
    }
  };

  const run = async (): Promise<T> => {
    const context: ResourceContext = { signal };
    let attempt = 0;

    while (true) {
      if (signal.aborted) {
        return undefined as T;
      }

      if (attempt > 0) {
        notifyAttempt(attempt);
      }

      try {
        const result = await resource(context);
        if (signal.aborted) {
          return result;
        }
        record.status = "fulfilled";
        record.value = result;

        if (cacheKey) {
          record.wasCached = setCache(
            cacheKey,
            result,
            cacheTTL,
            cachePersist,
            cacheVersion
          );
        }
        if (sharedKey && sharedInFlight.get(sharedKey) === record) {
          sharedInFlight.delete(sharedKey);
        }
        return result;
      } catch (error) {
        if (signal.aborted) {
          return undefined as T;
        }

        const canRetry =
          attempt < maxRetries &&
          (shouldRetry ? shouldRetry(error, attempt) : true);

        if (!canRetry) {
          record.status = "rejected";
          record.error = error;
          if (sharedKey && sharedInFlight.get(sharedKey) === record) {
            sharedInFlight.delete(sharedKey);
          }
          throw error;
        }

        const delay = computeDelay(attempt, retryDelay, retryBackoff);
        if (delay > 0) {
          await sleepWithAbort(delay, signal);
        }
        if (signal.aborted) {
          return undefined as T;
        }

        attempt++;
      }
    }
  };

  const promise = run();
  // Prevent Node/Jest unhandled rejection noise before React/ErrorBoundary attaches.
  promise.then(
    () => {},
    () => {}
  );
  record.promise = promise;

  if (sharedKey) {
    sharedInFlight.set(sharedKey, record);
  }

  return record;
}

export function usePromise<T>(options: UsePromiseOptions<T>): UsePromiseResult<T> {
  const {
    resource,
    enabled = true,
    resourceId,
    retry = false,
    retryCount = 1,
    retryDelay = 0,
    retryBackoff,
    shouldRetry,
    cache = false,
    cacheTTL,
    cacheVersion,
    cachePersist = false,
  } = options;

  const serializedResourceId = serializeResourceId(resourceId);
  const validResourceId =
    serializedResourceId !== undefined && serializedResourceId.trim() !== ""
      ? serializedResourceId
      : undefined;
  const cacheKey = cache && validResourceId ? validResourceId : undefined;
  const sharedKey =
    cacheKey && isBrowser()
      ? `${cacheKey}::v${cacheVersion ?? ""}`
      : undefined;

  const [invalidationEpoch, setInvalidationEpoch] = useState(0);
  const [manualRetryEpoch, setManualRetryEpoch] = useState(0);

  const requestKey = `${serializedResourceId ?? ""}::c${cache ? 1 : 0}::v${
    cacheVersion ?? ""
  }::i${invalidationEpoch}::m${manualRetryEpoch}`;

  // Keep records indexed by requestKey so React 19 startTransition updates
  // never overwrite a committed record if an urgent render interrupts them.
  const recordsByKeyRef = useRef<Map<string, RequestRecord<T>>>(new Map());
  const cachedPromiseRef = useRef<{
    cacheKey: string;
    version: number | undefined;
    value: T;
    promise: Promise<T>;
  } | null>(null);

  const [attemptState, setAttemptState] = useState<{
    record: RequestRecord<T> | null;
    attempt: number;
  }>({ record: null, attempt: 0 });

  // Track previous cacheTTL/cachePersist to update cached metadata without refetching
  const prevCacheMetaRef = useRef({
    cacheKey,
    cacheVersion,
    cacheTTL,
    cachePersist,
  });

  useEffect(() => {
    const prev = prevCacheMetaRef.current;
    if (
      enabled &&
      cacheKey &&
      prev.cacheKey === cacheKey &&
      prev.cacheVersion === cacheVersion &&
      (prev.cacheTTL !== cacheTTL || prev.cachePersist !== cachePersist)
    ) {
      const existing = getCache(cacheKey, cacheVersion);
      if (existing !== null) {
        setCache(cacheKey, existing.value, cacheTTL, cachePersist, cacheVersion);
      }
    }
    prevCacheMetaRef.current = {
      cacheKey,
      cacheVersion,
      cacheTTL,
      cachePersist,
    };
  }, [enabled, cacheKey, cacheVersion, cacheTTL, cachePersist]);

  // Subscribe to cacheAPI.invalidate(resourceId) / cacheAPI.invalidate()
  useEffect(() => {
    if (!enabled) return;
    return subscribeToInvalidation(validResourceId, () => {
      cachedPromiseRef.current = null;
      setInvalidationEpoch((n) => n + 1);
    });
  }, [enabled, validResourceId]);

  const retryManually = useCallback(() => {
    if (cacheKey) {
      deleteCache(cacheKey);
    }
    if (sharedKey) {
      const existingShared = sharedInFlight.get(sharedKey);
      if (existingShared) {
        if (existingShared.status === "pending") {
          existingShared.abortController.abort();
        }
        sharedInFlight.delete(sharedKey);
      }
    }
    cachedPromiseRef.current = null;
    setManualRetryEpoch((n) => n + 1);
  }, [cacheKey, sharedKey]);

  let activeRecord: RequestRecord<T> | null = null;
  let hasSyncValue = false;
  let syncValue: T | undefined = undefined;
  let resolvedPromise: Promise<T> | undefined = undefined;

  if (enabled) {
    // 1. Check cache first (handles initial hits, TTL expiry, and cacheVersion changes synchronously)
    const cachedEntry = cacheKey ? getCache(cacheKey, cacheVersion) : null;

    if (cachedEntry !== null) {
      hasSyncValue = true;
      syncValue = cachedEntry.value as T;

      const existingForKey = recordsByKeyRef.current.get(requestKey);
      if (
        existingForKey &&
        existingForKey.status === "fulfilled" &&
        Object.is(existingForKey.value, syncValue)
      ) {
        resolvedPromise = existingForKey.promise;
      } else if (
        cachedPromiseRef.current &&
        cachedPromiseRef.current.cacheKey === cacheKey &&
        cachedPromiseRef.current.version === cacheVersion &&
        Object.is(cachedPromiseRef.current.value, syncValue)
      ) {
        resolvedPromise = cachedPromiseRef.current.promise;
      } else {
        const promise = Promise.resolve(syncValue);
        cachedPromiseRef.current = {
          cacheKey: cacheKey!,
          version: cacheVersion,
          value: syncValue,
          promise,
        };
        resolvedPromise = promise;
      }
    } else {
      // Cache miss (or cache disabled): check existing local or shared in-flight record
      const current = recordsByKeyRef.current.get(requestKey) ?? null;
      const canReuseCurrent =
        current !== null &&
        // Only treat a fulfilled record as expired/cleared if it was actually written to cache
        !(cacheKey && current.status === "fulfilled" && current.wasCached);

      if (canReuseCurrent) {
        activeRecord = current;
      } else if (sharedKey && sharedInFlight.has(sharedKey)) {
        activeRecord = sharedInFlight.get(sharedKey) as RequestRecord<T>;
        recordsByKeyRef.current.set(requestKey, activeRecord);
      } else {
        activeRecord = createRequestRecord<T>({
          requestKey,
          sharedKey,
          resource,
          retry,
          retryCount,
          retryDelay,
          retryBackoff,
          shouldRetry,
          cacheKey,
          cacheTTL,
          cacheVersion,
          cachePersist,
        });
        recordsByKeyRef.current.set(requestKey, activeRecord);
      }

      resolvedPromise = activeRecord.promise;
    }
  }

  // Lifecycle management: refCount + attempt subscription + StrictMode-safe cancellation
  useEffect(() => {
    if (!activeRecord) return;

    const record = activeRecord;
    record.refCount += 1;

    // Prune superseded requestKey entries once this record commits
    for (const key of Array.from(recordsByKeyRef.current.keys())) {
      if (key !== record.requestKey) {
        recordsByKeyRef.current.delete(key);
      }
    }

    const onAttempt = (nextAttempt: number) => {
      setAttemptState({ record, attempt: nextAttempt });
    };

    record.attemptListeners.add(onAttempt);
    if (record.attempt > 0) {
      setAttemptState({ record, attempt: record.attempt });
    }

    return () => {
      record.attemptListeners.delete(onAttempt);
      record.refCount = Math.max(0, record.refCount - 1);
      if (record.refCount === 0) {
        scheduleCleanupIfUnused(record);
      }
    };
  }, [activeRecord]);

  const attempt =
    activeRecord === null
      ? 0
      : attemptState.record === activeRecord
      ? attemptState.attempt
      : activeRecord.attempt;

  return {
    promise: resolvedPromise,
    attempt,
    hasSyncValue,
    syncValue,
    requestKey,
    retryManually,
  };
}
