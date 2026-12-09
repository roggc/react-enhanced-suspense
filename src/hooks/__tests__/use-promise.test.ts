import { StrictMode } from "react";
import { act, renderHook } from "@testing-library/react";
import { usePromise } from "../use-promise.js";
import cacheAPI, * as cache from "../../cache/cache.js";

describe("usePromise Hook", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    cacheAPI.setCustomStorage(null);
    cacheAPI.setCacheSizeLimit(null, null);
    cacheAPI.clearCache();
    localStorage.clear();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    cacheAPI.clearCache();
    localStorage.clear();
  });

  describe("retry & backoff", () => {
    test("retries with linear backoff and succeeds on the last attempt", async () => {
      let callCount = 0;
      const resource = jest.fn(() => {
        callCount++;
        return new Promise<string>((resolve, reject) => {
          setTimeout(() => {
            if (callCount < 3) reject(new Error("Failed"));
            else resolve("Success");
          }, 100);
        });
      });

      const { result } = renderHook(() =>
        usePromise({
          resource,
          retry: true,
          retryCount: 2,
          retryDelay: 1000,
          retryBackoff: "linear",
        })
      );

      const promise = result.current.promise!;
      expect(resource).toHaveBeenCalledTimes(1);
      expect(result.current.attempt).toBe(0);

      // Attempt 0 fails at 100ms, waits 1000ms * (0 + 1) = 1000ms -> attempt 1 starts at 1100ms
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1100);
      });
      expect(resource).toHaveBeenCalledTimes(2);
      expect(result.current.attempt).toBe(1);
      expect(result.current.promise).toBe(promise);

      // Attempt 1 fails at +100ms, waits 1000ms * (1 + 1) = 2000ms -> attempt 2 starts at +2100ms
      await act(async () => {
        await jest.advanceTimersByTimeAsync(2100);
      });
      expect(resource).toHaveBeenCalledTimes(3);
      expect(result.current.attempt).toBe(2);

      // Attempt 2 resolves at +100ms
      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      await expect(promise).resolves.toBe("Success");
    });

    test("retries with exponential backoff and rejects after max attempts", async () => {
      const resource = jest.fn(
        () =>
          new Promise<string>((_, reject) =>
            setTimeout(() => reject("Failed"), 100)
          )
      );

      const { result } = renderHook(() =>
        usePromise({
          resource,
          retry: true,
          retryCount: 2,
          retryDelay: 1000,
          retryBackoff: "exponential",
        })
      );

      const promise = result.current.promise!;
      expect(resource).toHaveBeenCalledTimes(1);
      expect(result.current.attempt).toBe(0);

      // 100ms fail + 1000ms * 2^0 = 1100ms
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1100);
      });
      expect(resource).toHaveBeenCalledTimes(2);
      expect(result.current.attempt).toBe(1);

      // 100ms fail + 1000ms * 2^1 = 2100ms
      await act(async () => {
        await jest.advanceTimersByTimeAsync(2100);
      });
      expect(resource).toHaveBeenCalledTimes(3);
      expect(result.current.attempt).toBe(2);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      await expect(promise).rejects.toBe("Failed");
    });

    test("uses custom backoff function", async () => {
      const resource = jest.fn(
        () =>
          new Promise<string>((_, reject) =>
            setTimeout(() => reject("Failed"), 50)
          )
      );
      const customBackoff = jest.fn(
        (attempt: number, delay: number) => delay * (attempt + 2)
      );

      const { result } = renderHook(() =>
        usePromise({
          resource,
          retry: true,
          retryCount: 2,
          retryDelay: 500,
          retryBackoff: customBackoff,
        })
      );

      const promise = result.current.promise!;
      expect(resource).toHaveBeenCalledTimes(1);

      // 50ms fail + 500 * 2 = 1050ms
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1050);
      });
      expect(customBackoff).toHaveBeenCalledWith(0, 500);
      expect(resource).toHaveBeenCalledTimes(2);

      // 50ms fail + 500 * 3 = 1550ms
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1550);
      });
      expect(customBackoff).toHaveBeenCalledWith(1, 500);
      expect(resource).toHaveBeenCalledTimes(3);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(50);
      });
      await expect(promise).rejects.toBe("Failed");
    });

    test("stops retrying immediately when shouldRetry returns false", async () => {
      const err404 = Object.assign(new Error("Not Found"), { status: 404 });
      const resource = jest.fn(() => Promise.reject(err404));
      const shouldRetry = jest.fn(
        (err: unknown) => (err as { status?: number })?.status !== 404
      );

      const { result } = renderHook(() =>
        usePromise({
          resource,
          retry: true,
          retryCount: 5,
          retryDelay: 1000,
          shouldRetry,
        })
      );

      await expect(result.current.promise).rejects.toThrow("Not Found");
      expect(shouldRetry).toHaveBeenCalledTimes(1);
      expect(shouldRetry).toHaveBeenCalledWith(err404, 0);
      expect(resource).toHaveBeenCalledTimes(1);
    });

    test("catches synchronous throws inside resource and retries them", async () => {
      let calls = 0;
      const resource = jest.fn(() => {
        calls++;
        if (calls === 1) throw new Error("Sync boom");
        return Promise.resolve("Recovered");
      });

      const { result } = renderHook(() =>
        usePromise({
          resource,
          retry: true,
          retryCount: 1,
          retryDelay: 0,
        })
      );

      await act(async () => {
        await Promise.resolve();
      });
      await expect(result.current.promise).resolves.toBe("Recovered");
      expect(resource).toHaveBeenCalledTimes(2);
    });

    test("cancels pending retry timer AND aborts AbortSignal on unmount during retryDelay", async () => {
      const signals: AbortSignal[] = [];
      const resource = jest.fn(({ signal }) => {
        signals.push(signal);
        return new Promise<string>((_, reject) =>
          setTimeout(() => reject(new Error("Fail")), 100)
        );
      });

      const { unmount } = renderHook(() =>
        usePromise({
          resource,
          retry: true,
          retryCount: 3,
          retryDelay: 5000,
        })
      );

      expect(resource).toHaveBeenCalledTimes(1);
      expect(signals[0].aborted).toBe(false);

      // Let attempt 0 fail at 100ms so we enter the 5000ms retryDelay
      await act(async () => {
        await jest.advanceTimersByTimeAsync(150);
      });
      expect(resource).toHaveBeenCalledTimes(1);

      // Unmount during retryDelay
      await act(async () => {
        unmount();
        await Promise.resolve();
      });
      expect(signals[0].aborted).toBe(true);

      // Advance well past the 5000ms retryDelay -> resource MUST NOT be called again!
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_000);
      });
      expect(resource).toHaveBeenCalledTimes(1);
    });
  });

  describe("StrictMode", () => {
    test("calls resource only once in StrictMode with retry and cache", async () => {
      let callCount = 0;
      const resource = jest.fn(() => {
        callCount++;
        return new Promise<string>((resolve, reject) => {
          setTimeout(() => {
            if (callCount === 1) reject("Temp fail");
            else resolve("StrictSuccess");
          }, 100);
        });
      });

      const { result } = renderHook(
        () =>
          usePromise({
            resource,
            retry: true,
            retryCount: 1,
            cache: true,
            cacheTTL: 10_000,
            resourceId: "strict-key",
          }),
        { wrapper: StrictMode }
      );

      const promise = result.current.promise!;
      expect(resource).toHaveBeenCalledTimes(1);
      expect(result.current.attempt).toBe(0);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      expect(resource).toHaveBeenCalledTimes(2);
      expect(result.current.attempt).toBe(1);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      await expect(promise).resolves.toBe("StrictSuccess");
      expect(cache.getCache("strict-key")?.value).toBe("StrictSuccess");
    });
  });

  describe("resourceId, race conditions, and cache", () => {
    test("refetches immediately on the same render when resourceId changes and aborts previous signal", async () => {
      const signals: AbortSignal[] = [];
      const resource = jest.fn(
        ({ signal }: { signal: AbortSignal }) => {
          signals.push(signal);
          return new Promise<string>((resolve) =>
            setTimeout(() => resolve(`res-${signals.length}`), 100)
          );
        }
      );

      const { result, rerender } = renderHook(
        ({ id }: { id: string | readonly unknown[] }) =>
          usePromise({ resource, resourceId: id }),
        { initialProps: { id: ["user", { a: 1, b: 2 }] as string | readonly unknown[] } }
      );

      const firstPromise = result.current.promise!;
      expect(resource).toHaveBeenCalledTimes(1);

      // Equivalent object with different key order should NOT refetch
      rerender({ id: ["user", { b: 2, a: 1 }] });
      expect(result.current.promise).toBe(firstPromise);
      expect(resource).toHaveBeenCalledTimes(1);

      // Changing resourceId MUST immediately return a new promise on this very render
      rerender({ id: ["user", { a: 2, b: 2 }] });
      expect(result.current.promise).not.toBe(firstPromise);
      expect(resource).toHaveBeenCalledTimes(2);

      // Previous signal gets aborted on commit cleanup
      await act(async () => {
        await Promise.resolve();
      });
      expect(signals[0].aborted).toBe(true);
      expect(signals[1].aborted).toBe(false);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      await expect(result.current.promise).resolves.toBe("res-2");
    });

    test("returns synchronous cache hit and refetches when cacheTTL expires", async () => {
      const resource = jest.fn(
        () => new Promise<string>((resolve) => setTimeout(() => resolve("fresh"), 100))
      );

      cache.setCache("ttl-key", "cached", 500);

      const { result, rerender } = renderHook(() =>
        usePromise({
          resource,
          cache: true,
          cacheTTL: 500,
          resourceId: "ttl-key",
        })
      );

      expect(result.current.hasSyncValue).toBe(true);
      expect(result.current.syncValue).toBe("cached");
      expect(resource).not.toHaveBeenCalled();

      // Advance past TTL
      await act(async () => {
        await jest.advanceTimersByTimeAsync(600);
      });

      rerender();
      expect(result.current.hasSyncValue).toBe(false);
      expect(resource).toHaveBeenCalledTimes(1);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      await expect(result.current.promise).resolves.toBe("fresh");
      expect(cache.getCache("ttl-key")?.value).toBe("fresh");
    });

    test("deduplicates concurrent in-flight requests for shared cache resourceId and keeps alive when one unmounts", async () => {
      const signals: AbortSignal[] = [];
      let resolveReq!: (v: string) => void;
      const resource = jest.fn(({ signal }: { signal: AbortSignal }) => {
        signals.push(signal);
        return new Promise<string>((resolve) => {
          resolveReq = resolve;
        });
      });

      const hookA = renderHook(() =>
        usePromise({ resource, cache: true, resourceId: "shared-req" })
      );
      const hookB = renderHook(() =>
        usePromise({ resource, cache: true, resourceId: "shared-req" })
      );

      expect(resource).toHaveBeenCalledTimes(1);
      expect(hookA.result.current.promise).toBe(hookB.result.current.promise);

      // Unmount A while B is still waiting -> must NOT abort shared request
      await act(async () => {
        hookA.unmount();
        await Promise.resolve();
      });
      expect(signals[0].aborted).toBe(false);

      await act(async () => {
        resolveReq("SharedData");
        await Promise.resolve();
      });
      await expect(hookB.result.current.promise).resolves.toBe("SharedData");
      expect(cache.getCache("shared-req")?.value).toBe("SharedData");
    });

    test("updates cache metadata on cachePersist / cacheTTL change without refetching", async () => {
      const resource = jest.fn(() => Promise.resolve("val"));
      cache.setCache("meta-key", "cached-val", 1000, false, 1);

      const { rerender } = renderHook(
        ({ ttl, persist }) =>
          usePromise({
            resource,
            cache: true,
            cacheTTL: ttl,
            cachePersist: persist,
            cacheVersion: 1,
            resourceId: "meta-key",
          }),
        { initialProps: { ttl: 1000, persist: false } }
      );

      expect(resource).not.toHaveBeenCalled();

      rerender({ ttl: 5000, persist: true });
      expect(resource).not.toHaveBeenCalled();
      expect(
        localStorage.getItem("enhanced_suspense_cache_meta-key")
      ).not.toBeNull();
    });

    test("invalidates and refetches on cacheVersion change", async () => {
      let versionCall = 0;
      const resource = jest.fn(() => Promise.resolve(`v-${++versionCall}`));
      cache.setCache("ver-key", "v-old", 10_000, true, 1);

      const { result, rerender } = renderHook(
        ({ version }) =>
          usePromise({
            resource,
            cache: true,
            cacheTTL: 10_000,
            cachePersist: true,
            cacheVersion: version,
            resourceId: "ver-key",
          }),
        { initialProps: { version: 1 } }
      );

      expect(result.current.hasSyncValue).toBe(true);
      expect(result.current.syncValue).toBe("v-old");
      expect(resource).not.toHaveBeenCalled();

      rerender({ version: 2 });
      expect(result.current.hasSyncValue).toBe(false);
      expect(resource).toHaveBeenCalledTimes(1);

      await act(async () => {
        await Promise.resolve();
      });
      await expect(result.current.promise).resolves.toBe("v-1");
      expect(cache.getCache("ver-key", 2)?.value).toBe("v-1");
    });

    test("cacheAPI.invalidate triggers immediate refetch for both cached and non-cached resources", async () => {
      let count = 0;
      const resource = jest.fn(() => Promise.resolve(`call-${++count}`));

      const { result } = renderHook(() =>
        usePromise({
          resource,
          cache: false,
          resourceId: ["my-server-func", 123],
        })
      );

      await expect(result.current.promise).resolves.toBe("call-1");
      expect(resource).toHaveBeenCalledTimes(1);

      await act(async () => {
        cacheAPI.invalidate(["my-server-func", 123]);
      });

      await expect(result.current.promise).resolves.toBe("call-2");
      expect(resource).toHaveBeenCalledTimes(2);
    });
  });
});
