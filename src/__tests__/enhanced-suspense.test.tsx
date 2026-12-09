import {
  createContext,
  startTransition,
  StrictMode,
  useEffect,
  useRef,
  useState,
} from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import Suspense, { cacheAPI, type ResourceId } from "../index.js";

describe("EnhancedSuspense", () => {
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

  describe("core resourceId + factory workflow", () => {
    test("stabilizes inline factory across rerenders and refetches immediately when resourceId changes", async () => {
      const serverFunc = jest.fn(
        (id: number) =>
          new Promise<string>((resolve) =>
            setTimeout(() => resolve(`User ${id}`), 200)
          )
      );

      const Component = () => {
        const [userId, setUserId] = useState(1);
        const [unrelated, setUnrelated] = useState(0);
        return (
          <StrictMode>
            <button onClick={() => setUnrelated((n) => n + 1)}>
              Rerender ({unrelated})
            </button>
            <button onClick={() => setUserId((id) => id + 1)}>Next User</button>
            <Suspense
              resourceId={["my-server-func", userId]}
              fallback="Loading..."
            >
              {() => serverFunc(userId)}
            </Suspense>
          </StrictMode>
        );
      };

      await act(async () => {
        render(<Component />);
      });
      expect(screen.getByText("Loading...")).toBeInTheDocument();
      expect(serverFunc).toHaveBeenCalledTimes(1);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(200);
      });
      expect(screen.getByText("User 1")).toBeInTheDocument();

      // Unrelated parent rerender MUST NOT re-invoke serverFunc
      await act(async () => {
        fireEvent.click(screen.getByText("Rerender (0)"));
      });
      expect(screen.getByText("User 1")).toBeInTheDocument();
      expect(serverFunc).toHaveBeenCalledTimes(1);

      // Changing resourceId immediately suspends & refetches User 2
      await act(async () => {
        fireEvent.click(screen.getByText("Next User"));
      });
      expect(screen.getByText("Loading...")).toBeInTheDocument();
      expect(serverFunc).toHaveBeenCalledTimes(2);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(200);
      });
      expect(screen.getByText("User 2")).toBeInTheDocument();
    });

    test("handles race conditions cleanly when older request resolves after newer request", async () => {
      const resolvers: Record<string, (val: string) => void> = {};
      const signals: Record<string, AbortSignal> = {};

      const serverFunc = jest.fn(
        (key: string, signal: AbortSignal) =>
          new Promise<string>((resolve) => {
            resolvers[key] = resolve;
            signals[key] = signal;
          })
      );

      const Component = () => {
        const [id, setId] = useState("slow");
        return (
          <>
            <button onClick={() => setId("fast")}>Switch</button>
            <Suspense resourceId={id} fallback="Loading...">
              {({ signal }) => serverFunc(id, signal)}
            </Suspense>
          </>
        );
      };

      await act(async () => {
        render(<Component />);
      });
      expect(screen.getByText("Loading...")).toBeInTheDocument();

      // Switch to fast before slow resolves
      await act(async () => {
        fireEvent.click(screen.getByText("Switch"));
        await Promise.resolve();
      });
      expect(signals["slow"].aborted).toBe(true);
      expect(signals["fast"].aborted).toBe(false);

      // Fast resolves first
      await act(async () => {
        resolvers["fast"]("Fast Data");
        await Promise.resolve();
      });
      expect(screen.getByText("Fast Data")).toBeInTheDocument();

      // Slow resolves late -> MUST NOT overwrite UI
      await act(async () => {
        resolvers["slow"]("Stale Slow Data");
        await Promise.resolve();
      });
      expect(screen.getByText("Fast Data")).toBeInTheDocument();
    });

    test("cacheAPI.invalidate triggers refetch of mounted component", async () => {
      let version = 0;
      const serverFunc = jest.fn(() => Promise.resolve(`Data v${++version}`));

      await act(async () => {
        render(
          <Suspense
            resourceId="live-resource"
            cache
            cacheTTL={60_000}
            fallback="Loading..."
          >
            {() => serverFunc()}
          </Suspense>
        );
      });
      expect(screen.getByText("Data v1")).toBeInTheDocument();

      await act(async () => {
        cacheAPI.invalidate("live-resource");
      });
      expect(screen.getByText("Data v2")).toBeInTheDocument();
      expect(serverFunc).toHaveBeenCalledTimes(2);
    });

    test("supports server-driven invalidation (The Dinou Pattern) with startTransition and StrictMode", async () => {
      const dbTodos = ["Buy milk"];
      const getTodos = jest.fn(
        () =>
          new Promise<string[]>((resolve) => {
            const snapshot = [...dbTodos];
            setTimeout(() => resolve(snapshot), 150);
          })
      );

      const Invalidate = ({ resourceId }: { resourceId: ResourceId }) => {
        const ranRef = useRef(false);
        useEffect(() => {
          if (ranRef.current) return;
          ranRef.current = true;
          startTransition(() => {
            cacheAPI.invalidate(resourceId);
          });
        }, [resourceId]);
        return null;
      };

      const App = () => {
        const [mutationResult, setMutationResult] =
          useState<React.ReactNode>(null);
        const [mutationCount, setMutationCount] = useState(0);

        const handleMutate = () => {
          const next = mutationCount + 1;
          setMutationCount(next);
          dbTodos.push(`Todo ${next}`);
          // Simulate server function returning a Client Component with a unique key
          setMutationResult(<Invalidate key={next} resourceId="todos" />);
        };

        return (
          <StrictMode>
            <button onClick={handleMutate}>Add Todo</button>
            {mutationResult}
            <Suspense
              resourceId="todos"
              fallback="Loading todos..."
              onSuccess={(items) => (
                <ul>
                  {items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            >
              {() => getTodos()}
            </Suspense>
          </StrictMode>
        );
      };

      await act(async () => {
        render(<App />);
      });
      expect(screen.getByText("Loading todos...")).toBeInTheDocument();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(150);
      });
      expect(screen.getByText("Buy milk")).toBeInTheDocument();
      expect(getTodos).toHaveBeenCalledTimes(1);

      // First mutation -> startTransition keeps "Buy milk" visible while refetching!
      await act(async () => {
        fireEvent.click(screen.getByText("Add Todo"));
      });
      expect(screen.queryByText("Loading todos...")).not.toBeInTheDocument();
      expect(screen.getByText("Buy milk")).toBeInTheDocument();
      expect(getTodos).toHaveBeenCalledTimes(2);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(150);
      });
      expect(screen.getByText("Buy milk")).toBeInTheDocument();
      expect(screen.getByText("Todo 1")).toBeInTheDocument();

      // Second mutation (new key) -> triggers another single refetch even in StrictMode
      await act(async () => {
        fireEvent.click(screen.getByText("Add Todo"));
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(150);
      });
      expect(screen.getByText("Todo 2")).toBeInTheDocument();
      expect(getTodos).toHaveBeenCalledTimes(3);
    });
  });

  describe("caching & StrictMode", () => {
    test("works with cache and TTL expiration in StrictMode", async () => {
      const resource = jest.fn(
        () =>
          new Promise<string>((resolve) =>
            setTimeout(() => resolve("data"), 500)
          )
      );

      const Component = () => {
        const [, setRerender] = useState(false);
        return (
          <StrictMode>
            <button onClick={() => setRerender((r) => !r)}>Rerender</button>
            <Suspense
              resourceId="key-strict"
              cache
              cacheTTL={100}
              fallback="Loading..."
            >
              {resource}
            </Suspense>
          </StrictMode>
        );
      };

      await act(async () => {
        render(<Component />);
      });
      expect(screen.getByText("Loading...")).toBeInTheDocument();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(500);
      });
      expect(screen.getByText("data")).toBeInTheDocument();
      expect(resource).toHaveBeenCalledTimes(1);

      // Expire TTL
      await act(async () => {
        await jest.advanceTimersByTimeAsync(150);
      });

      await act(async () => {
        fireEvent.click(screen.getByText("Rerender"));
      });
      expect(screen.getByText("Loading...")).toBeInTheDocument();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(500);
      });
      expect(screen.getByText("data")).toBeInTheDocument();
      expect(resource).toHaveBeenCalledTimes(2);
    });

    test("renders synchronous cache hit immediately without flashing fallback", async () => {
      const resource = jest.fn(() => Promise.resolve("network"));

      let unmountFn!: () => void;
      await act(async () => {
        const res = render(
          <Suspense
            resourceId="sync-hit"
            cache
            cachePersist
            cacheVersion={1}
            fallback="Loading..."
            onSuccess={(v) => <span>Value: {v}</span>}
          >
            {resource}
          </Suspense>
        );
        unmountFn = res.unmount;
      });
      expect(screen.getByText("Value: network")).toBeInTheDocument();

      await act(async () => {
        unmountFn();
      });

      // Clear in-memory only (simulating page reload with persisted localStorage)
      cacheAPI.clearCache({ clearLocalStorage: false });

      // Remount with same cacheVersion -> instant synchronous render, zero fallback flash!
      render(
        <Suspense
          resourceId="sync-hit"
          cache
          cachePersist
          cacheVersion={1}
          fallback="Loading..."
          onSuccess={(v) => <span>Value: {v}</span>}
        >
          {resource}
        </Suspense>
      );
      expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
      expect(screen.getByText("Value: network")).toBeInTheDocument();
      expect(resource).toHaveBeenCalledTimes(1);
    });

    test("deduplicates in-flight requests between sibling components", async () => {
      let resolveShared!: (v: string) => void;
      const resource = jest.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveShared = resolve;
          })
      );

      await act(async () => {
        render(
          <>
            <div>
              <Suspense resourceId="dedup" cache fallback="Loading A">
                {resource}
              </Suspense>
            </div>
            <div>
              <Suspense resourceId="dedup" cache fallback="Loading B">
                {resource}
              </Suspense>
            </div>
          </>
        );
      });

      expect(screen.getByText("Loading A")).toBeInTheDocument();
      expect(screen.getByText("Loading B")).toBeInTheDocument();
      expect(resource).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveShared("Shared!");
        await Promise.resolve();
      });
      expect(screen.getAllByText("Shared!")).toHaveLength(2);
    });

    test("cacheVersion bump across remount invalidates persisted localStorage entry", async () => {
      let calls = 0;
      const resource = jest.fn(() => Promise.resolve(`payload-${++calls}`));

      let unmountFn!: () => void;
      await act(async () => {
        const res = render(
          <Suspense
            resourceId="ver-persist"
            cache
            cachePersist
            cacheVersion={1}
            fallback="Loading..."
          >
            {resource}
          </Suspense>
        );
        unmountFn = res.unmount;
      });
      expect(screen.getByText("payload-1")).toBeInTheDocument();

      await act(async () => {
        unmountFn();
      });
      cacheAPI.clearCache({ clearLocalStorage: false });

      // Remount with cacheVersion={2} -> must NOT serve stale v1 from localStorage
      await act(async () => {
        render(
          <Suspense
            resourceId="ver-persist"
            cache
            cachePersist
            cacheVersion={2}
            fallback="Loading..."
          >
            {resource}
          </Suspense>
        );
      });
      expect(screen.getByText("payload-2")).toBeInTheDocument();
      expect(resource).toHaveBeenCalledTimes(2);
    });
  });

  describe("error handling & retries", () => {
    test("onError receives retry callback to recover, and onCatch logs error", async () => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const onCatch = jest.fn();

      let shouldFail = true;
      const serverFunc = jest.fn(() => {
        if (shouldFail) return Promise.reject(new Error("Server exploded"));
        return Promise.resolve("Recovered data");
      });

      await act(async () => {
        render(
          <Suspense
            resourceId="recoverable"
            fallback="Loading..."
            onCatch={onCatch}
            onError={(error, retry) => (
              <div>
                <span>Error: {error.message}</span>
                <button onClick={retry}>Try Again</button>
              </div>
            )}
          >
            {() => serverFunc()}
          </Suspense>
        );
      });
      expect(screen.getByText("Error: Server exploded")).toBeInTheDocument();
      expect(onCatch).toHaveBeenCalledTimes(1);

      // Click retry -> recovers cleanly!
      shouldFail = false;
      await act(async () => {
        fireEvent.click(screen.getByText("Try Again"));
      });
      expect(screen.getByText("Recovered data")).toBeInTheDocument();
      expect(serverFunc).toHaveBeenCalledTimes(2);

      consoleErrorSpy.mockRestore();
    });

    test("changing resourceId resets ErrorBoundary synchronously and renders new resource", async () => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});

      const Component = () => {
        const [id, setId] = useState("bad");
        return (
          <StrictMode>
            <button onClick={() => setId("good")}>Fix</button>
            <Suspense
              resourceId={id}
              fallback="Loading..."
              onError={(err) => <span>Error: {err.message}</span>}
            >
              {() =>
                id === "bad"
                  ? Promise.reject("Broken")
                  : Promise.resolve("Healthy")
              }
            </Suspense>
          </StrictMode>
        );
      };

      await act(async () => {
        render(<Component />);
      });
      expect(screen.getByText("Error: Broken")).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByText("Fix"));
      });
      expect(screen.getByText("Healthy")).toBeInTheDocument();

      consoleErrorSpy.mockRestore();
    });

    test("does NOT remount children on initial mount when onError is provided", () => {
      const mountSpy = jest.fn();

      const Child = ({ count }: { count: number }) => {
        mountSpy();
        return <div>Count: {count}</div>;
      };

      const Parent = () => {
        const [count, setCount] = useState(1);
        return (
          <>
            <button onClick={() => setCount((c) => c + 1)}>Inc</button>
            <Suspense
              fallback="Loading..."
              onError={(err) => <div>{err.message}</div>}
            >
              <Child count={count} />
            </Suspense>
          </>
        );
      };

      render(<Parent />);
      expect(screen.getByText("Count: 1")).toBeInTheDocument();
      expect(mountSpy).toHaveBeenCalledTimes(1);

      // Normal ReactNode children MUST NOT freeze when parent state changes!
      fireEvent.click(screen.getByText("Inc"));
      expect(screen.getByText("Count: 2")).toBeInTheDocument();
    });

    test("catches errors thrown inside onSuccess even on synchronous cache hits", async () => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});

      // Seed cache directly so next render hits synchronous path
      await act(async () => {
        render(
          <Suspense resourceId="sync-err" cache fallback="Loading...">
            {() => Promise.resolve("cached")}
          </Suspense>
        );
      });

      render(
        <Suspense
          resourceId="sync-err"
          cache
          onSuccess={() => {
            throw new Error("Render crash");
          }}
          onError={(err) => <div>Caught: {err.message}</div>}
        >
          {() => Promise.resolve("ignored")}
        </Suspense>
      );
      expect(screen.getByText("Caught: Render crash")).toBeInTheDocument();
      consoleErrorSpy.mockRestore();
    });

    test("dynamic Promise children with onError (without resourceId) update when prop changes", async () => {
      const p1 = Promise.resolve("First");
      const p2 = Promise.resolve("Second");

      const Parent = () => {
        const [promise, setPromise] = useState(p1);
        return (
          <>
            <button onClick={() => setPromise(p2)}>Swap Promise</button>
            <Suspense
              fallback="Loading..."
              onError={(err) => <div>{err.message}</div>}
            >
              {promise}
            </Suspense>
          </>
        );
      };

      await act(async () => {
        render(<Parent />);
      });
      expect(screen.getByText("First")).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByText("Swap Promise"));
      });
      expect(screen.getByText("Second")).toBeInTheDocument();
    });
  });

  describe("timeouts & retry fallbacks", () => {
    test("progresses through timeoutFallbacks, resets on resourceId change, and stops when resolved", async () => {
      const Component = () => {
        const [id, setId] = useState("req-1");
        const [, setTick] = useState(0);
        return (
          <>
            <button onClick={() => setTick((t) => t + 1)}>Tick</button>
            <button onClick={() => setId("req-2")}>Refetch</button>
            <Suspense
              resourceId={id}
              fallback="Loading..."
              timeouts={[1000, 2000]}
              timeoutFallbacks={["Still working...", "Almost there..."]}
            >
              {() =>
                new Promise<string>((resolve) =>
                  setTimeout(() => resolve(`Done ${id}`), 3000)
                )
              }
            </Suspense>
          </>
        );
      };

      await act(async () => {
        render(<Component />);
      });
      expect(screen.getByText("Loading...")).toBeInTheDocument();

      // Inline array literal rerender at 500ms must NOT reset timeout timer
      await act(async () => {
        await jest.advanceTimersByTimeAsync(500);
      });
      await act(async () => {
        fireEvent.click(screen.getByText("Tick"));
      });

      await act(async () => {
        await jest.advanceTimersByTimeAsync(500);
      });
      expect(screen.getByText("Still working...")).toBeInTheDocument();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(1000);
      });
      expect(screen.getByText("Almost there...")).toBeInTheDocument();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(1000);
      });
      expect(screen.getByText("Done req-1")).toBeInTheDocument();

      // Refetch -> timeout stage MUST reset back to initial fallback ("Loading...")!
      await act(async () => {
        fireEvent.click(screen.getByText("Refetch"));
      });
      expect(screen.getByText("Loading...")).toBeInTheDocument();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(3000);
      });
      expect(screen.getByText("Done req-2")).toBeInTheDocument();
    });

    test("onRetryFallback takes precedence over timeoutFallbacks during retries", async () => {
      let attempt = 0;
      const resource = jest.fn(() => {
        attempt++;
        return new Promise<string>((resolve, reject) => {
          setTimeout(() => {
            if (attempt < 2) reject(new Error("Retry me"));
            else resolve("Final OK");
          }, 1500);
        });
      });

      await act(async () => {
        render(
          <Suspense
            retry
            retryCount={2}
            retryDelay={0}
            fallback="Loading..."
            timeouts={[1000]}
            timeoutFallbacks={["Slow..."]}
            onRetryFallback={(n) => <span>Retry {n}...</span>}
          >
            {resource}
          </Suspense>
        );
      });

      expect(screen.getByText("Loading...")).toBeInTheDocument();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(1000);
      });
      expect(screen.getByText("Slow...")).toBeInTheDocument();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(500);
      });
      expect(screen.getByText("Retry 1...")).toBeInTheDocument();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(1500);
      });
      expect(screen.getByText("Final OK")).toBeInTheDocument();
    });
  });

  describe("plain Suspense & React Context", () => {
    test("works without client options (ESServerComponent path) with Promise and onSuccess", async () => {
      const promise = new Promise<string>((resolve) =>
        setTimeout(() => resolve("server-data"), 100)
      );

      await act(async () => {
        render(
          <Suspense fallback="Loading..." onSuccess={(v) => `Got: ${v}`}>
            {promise}
          </Suspense>
        );
      });
      expect(screen.getByText("Loading...")).toBeInTheDocument();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });
      expect(screen.getByText("Got: server-data")).toBeInTheDocument();
    });

    test("supports React Context with onSuccess and onError", () => {
      const MyContext = createContext("DefaultCtx");

      render(
        <Suspense
          onError={(err) => <div>{err.message}</div>}
          onSuccess={(val) => <div>Context: {val}</div>}
        >
          {MyContext}
        </Suspense>
      );
      expect(screen.getByText("Context: DefaultCtx")).toBeInTheDocument();
    });
  });
});
