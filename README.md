# react-enhanced-suspense

A zero-dependency React 19 component that enhances React's `Suspense` with declarative async resource factories (`() => Promise<T>`), deterministic `resourceId` refetching, `AbortSignal` cancellation, retries with backoff, progressive timeout fallbacks, error boundaries with manual retry, and reactive caching.

## Table of Contents

- [Installation](#installation)
- [Quick Start](#quick-start)
- [Key Features](#key-features)
- [Usage](#usage)
  - [Async Resource Factory & `resourceId`](#async-resource-factory--resourceid)
  - [React 19 Server Functions (Dinou, Next.js, etc.)](#react-19-server-functions-dinou-nextjs-etc)
  - [Server-Driven Invalidation (The Dinou Pattern)](#server-driven-invalidation-the-dinou-pattern)
  - [Promise Resolution Handling (`onSuccess`)](#promise-resolution-handling-onsuccess)
  - [React Context as `children`](#react-context-as-children)
  - [Error Handling (`onError` & `onCatch`)](#error-handling-onerror--oncatch)
  - [Retries & Backoff (`retry`, `shouldRetry`)](#retries--backoff-retry-shouldretry)
  - [Caching, Deduplication & Invalidation (`cache`, `cacheAPI`)](#caching-deduplication--invalidation-cache-cacheapi)
  - [Progressive Timeout Fallbacks (`timeouts`)](#progressive-timeout-fallbacks-timeouts)
  - [Combining All Props](#combining-all-props)
- [RSC vs RCC Compatibility](#rsc-vs-rcc-compatibility)
- [The `cacheAPI`](#the-cacheapi)
- [Props Reference](#props-reference)
- [Migrating from v5 to v6](#migrating-from-v5-to-v6)
- [Requirements](#requirements)
- [License](#license)

## Installation

```bash
npm i react-enhanced-suspense
```

## Quick Start

Import as a drop-in replacement for React's `Suspense` (default import) or explicitly as `EnhancedSuspense` (named import):

```tsx
"use client";

import Suspense from "react-enhanced-suspense";
// or: import { EnhancedSuspense, cacheAPI } from "react-enhanced-suspense";

export default function UserProfile({ userId }: { userId: string }) {
  return (
    <Suspense
      resourceId={["user-profile", userId]}
      fallback="Loading profile..."
      onSuccess={(user) => <div>Hello, {user.name}!</div>}
      onError={(error, retry) => (
        <div>
          <p>Failed: {error.message}</p>
          <button onClick={retry}>Retry</button>
        </div>
      )}
    >
      {({ signal }) => fetchUser(userId, { signal })}
    </Suspense>
  );
}
```

Whenever `resourceId` changes, any pending request's `AbortSignal` is aborted and the resource immediately refetches without flashing stale data.

## Key Features

- **Declarative Resource Factories**: Pass `{() => serverFunc(arg1, arg2)}` or `{({ signal }) => fetch(url, { signal })}` directly as `children`. Factories are stabilized across unrelated parent re-renders and re-evaluated when `resourceId` changes.
- **Flexible `resourceId` Keys**: Accepts a `string` or a tuple/array of dependencies (e.g. `["users", userId, { page }]`), serialized deterministically regardless of object key order.
- **Automatic Cancellation & Race-Condition Safety**: Passes an `AbortSignal` to factory functions, cancels pending `retryDelay` timers on unmount or key change, and guarantees stale responses never overwrite newer ones.
- **Error Boundaries with Recovery**: `onError={(error, retry) => ...}` provides a one-click `retry()` callback to reset the boundary and refetch, plus `onCatch` for error logging (e.g. Sentry).
- **Configurable Retries**: `retry`, `retryCount`, `retryDelay`, `retryBackoff` (`"linear"`, `"exponential"`, or custom function), `shouldRetry(error, attempt)`, and `onRetryFallback(attempt)`.
- **Smart Caching & In-Flight Deduplication**: O(1) LRU memory cache, optional `localStorage` persistence (`cachePersist`), persistent `cacheVersion` invalidation across reloads, synchronous cache hits (zero fallback flicker), in-flight request deduplication across sibling components, SSR-safe by default, and reactive `cacheAPI.invalidate(resourceId)`.
- **Progressive Timeout Fallbacks**: `timeouts` and `timeoutFallbacks` automatically mount only while suspended, stop when resolved, reset on `resourceId` changes, and tolerate inline array literals.
- **Drop-In React `Suspense`**: When only `fallback` and/or non-function `children` (and optionally `onSuccess`) are passed, it renders directly as React's native `<Suspense>` with zero hooks and no `"use client"` boundary—working identically in both RSC and RCC.

## Usage

### Async Resource Factory & `resourceId`

Pass a factory function `() => Promise<T>` (or `({ signal }) => Promise<T>`) together with a `resourceId`:

```tsx
"use client";

import { useState } from "react";
import Suspense from "react-enhanced-suspense";

export default function Orders({ customerId }: { customerId: string }) {
  const [status, setStatus] = useState("open");

  return (
    <>
      <button onClick={() => setStatus("closed")}>Show closed</button>
      <Suspense
        resourceId={["orders", customerId, { status }]}
        fallback="Loading orders..."
      >
        {() => getOrders(customerId, status)}
      </Suspense>
    </>
  );
}
```

> **Tip**: Always prefer a factory function `{() => fetchData()}` over creating a `new Promise(...)` directly in render when using `resourceId`, `cache`, or `retry`. A factory ensures the async work only runs when actually needed (never on cache hits or unrelated re-renders).

### React 19 Server Functions (Dinou, Next.js, etc.)

`EnhancedSuspense` works with any promise-returning function—including React 19 Server Functions (`"use server"`). Because `AbortSignal` is not serializable across the client/server boundary, you can simply omit `{ signal }` and pass `{() => myServerFunc(arg1, arg2)}`; `EnhancedSuspense` still prevents stale UI race conditions when `resourceId` changes.

#### Example with [Dinou](https://dinou.dev)

In React 19 frameworks like **[Dinou](https://dinou.dev)**, calling Server Functions directly from Client Components inside `<Suspense>` is a first-class pattern—eliminating `useEffect` boilerplate:

```tsx
"use client";

import Suspense, { cacheAPI } from "react-enhanced-suspense";
import { addTodo, getTodos } from "@/server-functions/todos";

export default function TodosPage({ filter }: { filter: string }) {
  async function handleAdd(title: string) {
    await addTodo(title);
    // Refetch mounted components watching this resourceId (even without `cache`):
    cacheAPI.invalidate(["todos", filter]);
  }

  return (
    <div>
      <button onClick={() => handleAdd("Ship v6")}>Add Todo</button>
      <Suspense fallback="Loading todos..." resourceId={["todos", filter]}>
        {() => getTodos(filter)}
      </Suspense>
    </div>
  );
}
```

#### Note on Next.js Server Actions (`"use server"`)

You **can** wrap Next.js Server Action calls with `EnhancedSuspense` in Client Components as well (`{() => getUserAction(id)}`), since Server Actions return a `Promise`. Keep in mind Next.js-specific caveats: Next.js executes client-invoked Server Actions sequentially over `POST` (without HTTP caching) and recommends using them primarily for mutations, while recommending passing promises from Server Components or calling Route Handlers (`fetch`) for parallel client-side data fetching.

### Server-Driven Invalidation (The Dinou Pattern)

In React 19 frameworks where Server Functions can return React Server Components and Client Components (such as **[Dinou](https://dinou.dev)**), mutations on the server can directly orchestrate which parts of the UI should refetch—with **no global state manager (Jotai, Zustand, etc.) and no manual refetch counter keys**.

1. **Create a single reusable `<Invalidate />` Client Component:**

```tsx
"use client";

import { startTransition, useEffect, useRef } from "react";
import { cacheAPI, type ResourceId } from "react-enhanced-suspense";

export function Invalidate({ resourceId }: { resourceId: ResourceId }) {
  const ranRef = useRef(false);

  useEffect(() => {
    if (ranRef.current) return;
    ranRef.current = true;
    // Wrapping in startTransition keeps the current UI visible while refetching
    startTransition(() => {
      cacheAPI.invalidate(resourceId);
    });
  }, [resourceId]);

  return null;
}
```

2. **Have your mutation Server Function return `<Invalidate />` (and optionally feedback UI like a `<Toast />`) with a unique `key`:**

```tsx
"use server";

import { Invalidate } from "@/components/invalidate";
import { Toast } from "@/components/toast";

export async function addTodo(title: string) {
  await db.todos.create({ title });
  const mutationId = crypto.randomUUID();
  // The server decides which resources were affected—no client coupling!
  // Pass a unique `key` so consecutive mutations remount and re-run effects.
  return (
    <>
      <Toast key={`toast-${mutationId}`} message={`Added "${title}"`} />
      <Invalidate key={mutationId} resourceId="todos" />
    </>
  );
}
```

3. **Call the mutation Server Function from a Client Component and render its returned UI:**

There are two ways to trigger the mutation on the client:

#### Option A (Recommended): React 19 `useActionState`

```tsx
"use client";

import { useActionState, type ReactNode } from "react";
import { addTodo } from "@/server-functions/todos";

export function AddTodoForm() {
  const [result, formAction, isPending] = useActionState(
    async (_prev: ReactNode, formData: FormData) =>
      addTodo(String(formData.get("title") ?? "")),
    null
  );

  return (
    <form action={formAction}>
      <input name="title" placeholder="New todo..." required />
      <button type="submit" disabled={isPending}>
        {isPending ? "Saving..." : "Add Todo"}
      </button>
      {/* Renders the <Toast /> and <Invalidate /> returned by the Server Function */}
      {result}
    </form>
  );
}
```

- **Pros**: Runs strictly on user submit events (no risk of accidentally re-running a non-idempotent write on remount), provides `isPending` out of the box to disable the submit button and prevent duplicate submissions, and works natively with React 19 `<form action={...}>`.
- **Cons**: Error UI, retries, and slow-operation feedback have to be handled manually.

#### Option B: Declarative mutation with `EnhancedSuspense`

```tsx
"use client";

import { useState, type FormEvent } from "react";
import Suspense from "react-enhanced-suspense";
import { addTodo } from "@/server-functions/todos";

export function AddTodoForm() {
  const [submission, setSubmission] = useState<{
    id: number;
    title: string;
  } | null>(null);

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const title = String(new FormData(form).get("title") ?? "");
    setSubmission((prev) => ({ id: (prev?.id ?? 0) + 1, title }));
    form.reset();
  }

  return (
    <form onSubmit={handleSubmit}>
      <input name="title" placeholder="New todo..." required />
      <button type="submit">Add Todo</button>
      {submission && (
        <Suspense
          resourceId={["add-todo", submission.id]}
          fallback={<span>Saving...</span>}
          timeouts={[3000]}
          timeoutFallbacks={[<span>Still saving...</span>]}
          onError={(err, retry) => (
            <span>
              {err.message}{" "}
              <button type="button" onClick={retry}>
                Retry
              </button>
            </span>
          )}
        >
          {() => addTodo(submission.title)}
        </Suspense>
      )}
    </form>
  );
}
```

- **Pros**: Uses a single declarative primitive for both reads and writes; automatically gives you `fallback`, `timeouts`, `retry`, and `onError(error, retry)` while rendering server-returned UI such as `<Toast />` + `<Invalidate />`.
- **Cons**: No `isPending` boolean outside `<Suspense>` to disable the submit button directly; avoid keeping `submission` in external/persisted state that could remount `<Suspense>` and re-execute a non-idempotent mutation.

> **Which should you choose?** Use **`useActionState` (Option A)** as the default for mutations—it's safer against accidental duplicate writes and exposes `isPending` for form controls. Choose **`EnhancedSuspense` (Option B)** when you want declarative `onError` recovery, automatic retries, or progressive `timeouts` on the mutation using the exact same component and keep `submission` strictly local.

4. **Fetch declaratively anywhere in the tree with `EnhancedSuspense`:**

```tsx
"use client";

import Suspense from "react-enhanced-suspense";
import { getTodos } from "@/server-functions/todos";

export function TodoList() {
  return (
    <Suspense resourceId="todos" fallback="Loading todos...">
      {() => getTodos()}
    </Suspense>
  );
}
```

When the mutation finishes and React renders the returned `<Invalidate />` component, `cacheAPI.invalidate("todos")` triggers every mounted `<Suspense resourceId="todos">` to refetch automatically (whether `cache` is enabled or not), while `startTransition` keeps the previous list visible until the updated result arrives.

> **Why this works so well**:
> - **Zero extra stores or counter keys**: You don't need global atoms/stores just to bump a key, and if you enable `cache`, invalidating `"todos"` replaces the entry cleanly instead of accumulating `"todos-1"`, `"todos-2"`, etc. in memory.
> - **Multi-resource invalidation**: A single mutation can return multiple `<Invalidate />` elements (e.g. `"todos"` and `"stats"`).
> - **Pairs seamlessly with real UI state**: When you do have shared client state (such as filters), simply include it in `resourceId={["todos", filter]}`.

### Promise Resolution Handling (`onSuccess`)

Use `onSuccess` to transform resolved Promise or React Context values into JSX. Works in both RCC and RSC when no client-only props are used:

```tsx
import Suspense from "react-enhanced-suspense";

export default function UserList({ promise }: { promise: Promise<string[]> }) {
  return (
    <Suspense
      fallback="Loading..."
      onSuccess={(users) => users.map((u) => <div key={u}>{u}</div>)}
    >
      {promise}
    </Suspense>
  );
}
```

### React Context as `children`

`EnhancedSuspense` supports React Context directly as a `Usable` resource without TypeScript errors:

```tsx
"use client";

import { createContext } from "react";
import Suspense from "react-enhanced-suspense";

const ThemeContext = createContext("dark");

export default function ShowTheme() {
  return (
    <>
      <Suspense>{ThemeContext}</Suspense>
      <Suspense onSuccess={(theme) => <div>Theme: {theme}</div>}>
        {ThemeContext}
      </Suspense>
    </>
  );
}
```

### Error Handling (`onError` & `onCatch`)

`onError` wraps the content in an `ErrorBoundary` and provides both the normalized `Error` and a `retry` callback. Use `onCatch` for side-effect error reporting (runs inside `componentDidCatch`, never during render):

```tsx
"use client";

import Suspense from "react-enhanced-suspense";

export default function Component() {
  return (
    <Suspense
      resourceId="posts"
      fallback="Loading..."
      onCatch={(error, info) => reportErrorToSentry(error, info)}
      onError={(error, retry) => (
        <div>
          <p>{error.message}</p>
          <button onClick={retry}>Try again</button>
        </div>
      )}
    >
      {({ signal }) => fetchPosts({ signal })}
    </Suspense>
  );
}
```

Normal `ReactNode` children (`<MyComponent count={count} />`) and dynamic `Promise` props passed with `onError` or `timeouts` (without `resourceId`/`cache`/`retry`) continue updating normally on re-renders and are never frozen.

### Retries & Backoff (`retry`, `shouldRetry`)

```tsx
"use client";

import Suspense from "react-enhanced-suspense";

export default function Component() {
  return (
    <Suspense
      retry
      retryCount={3}
      retryDelay={500}
      retryBackoff="exponential" // "linear" | "exponential" | (attempt, delay) => ms
      shouldRetry={(error) => (error as { status?: number })?.status !== 404}
      onRetryFallback={(attempt) => <div>{`Retrying (${attempt})...`}</div>}
      fallback="Loading..."
    >
      {({ signal }) => fetchData({ signal })}
    </Suspense>
  );
}
```

### Caching, Deduplication & Invalidation (`cache`, `cacheAPI`)

#### `resourceId` alone vs. `resourceId` + `cache`

Understanding the difference makes it easy to pick the right mode for each resource:

- **Only `resourceId` (without `cache`) — component-scoped stability**:
  - Prevents re-fetching on unrelated parent re-renders while the component stays mounted, and refetches when `resourceId` changes or `cacheAPI.invalidate(...)` is called.
  - Once the component unmounts (route/tab switch, closing a modal), its state is gone—remounting fetches fresh data again. Two sibling components using the same `resourceId` also fetch independently.
- **`resourceId` + `cache` — shared cache across mounts and components**:
  - **Survives unmounts & navigation**: Switching tabs/routes or reopening a modal renders cached data **synchronously** with zero fallback flicker and zero extra server calls (until `cacheTTL` expires or `cacheAPI.invalidate(...)` is called).
  - **Instant back-and-forth navigation**: Revisiting a previous key (e.g. pagination `["posts", 1]` → `["posts", 2]` → `["posts", 1]` or toggling filters) serves the cached result immediately.
  - **In-flight deduplication**: Concurrent mounted components sharing `cache` and the same `resourceId` + `cacheVersion` share a single in-flight request.
  - **Optional reload persistence (`cachePersist`)**: Survives full page reloads (`F5`) via `localStorage`.

> **Quick rule of thumb**: Use **only `resourceId`** when you always want fresh data upon entering a view; add **`cache` (+ `cacheTTL`)** for data reused across tabs, pages, filters, or sibling components; add **`cachePersist`** only for JSON-serializable data worth keeping across browser reloads.

#### Where cached data is stored

1. **In-memory RAM (`cache` alone — default)**: Stored in an in-memory O(1) LRU `Map`. Survives unmounts and client-side navigation, cleared on page reload. Supports any JS value, including JSX / React Server Components returned by Server Functions (as long as `MAX_CACHE_BYTES` and `cachePersist` are not used).
2. **RAM + `localStorage` (`cache` + `cachePersist`)**: Written to both memory and `localStorage` under `enhanced_suspense_cache_<resourceId>` as `{ value, expiry, version }`. Reads check RAM first and hydrate from `localStorage` after reloads while validating TTL and `cacheVersion`. Only use with JSON-serializable values (not JSX elements or functions).
3. **Custom storage (`cacheAPI.setCustomStorage(storage)`)**: Replaces the default storage with any synchronous `CustomCacheStorage` implementation (e.g. `sessionStorage` or a custom store).
4. **Server / SSR (`typeof window === "undefined"`)**: Default in-memory caching is disabled on the server to prevent cross-user data leaks during SSR. Opt in explicitly with `cacheAPI.setServerCacheEnabled(true)` only if appropriate for your environment.

#### Example

Enable caching by passing `cache` alongside a `resourceId`:

```tsx
"use client";

import Suspense, { cacheAPI } from "react-enhanced-suspense";

export default function Profile({ userId }: { userId: string }) {
  async function handleSave() {
    await saveProfile(userId);
    // Refetch all mounted EnhancedSuspense components watching this key:
    cacheAPI.invalidate(["profile", userId]);
  }

  return (
    <>
      <button onClick={handleSave}>Save & Refresh</button>
      <Suspense
        cache
        cacheTTL={60_000}
        cacheVersion={1}
        cachePersist
        resourceId={["profile", userId]}
        fallback="Loading..."
      >
        {({ signal }) => getProfile(userId, { signal })}
      </Suspense>
    </>
  );
}
```

- **Synchronous cache hits**: Valid cached values render immediately without flashing `fallback`.
- **Persistent versioning**: `cacheVersion` is persisted inside `CacheEntry`, so incrementing `cacheVersion` in a new deployment invalidates stale `localStorage` entries on reload.

### Progressive Timeout Fallbacks (`timeouts`)

```tsx
import Suspense from "react-enhanced-suspense";

export default function Report({ reportId }: { reportId: string }) {
  return (
    <Suspense
      resourceId={["report", reportId]}
      fallback="Loading..."
      timeouts={[3000, 6000, 10000]}
      timeoutFallbacks={[
        "Still working...",
        "Taking longer than usual...",
        <div style={{ color: "green" }}>Almost there...</div>,
      ]}
    >
      {({ signal }) => generateReport(reportId, { signal })}
    </Suspense>
  );
}
```

Timers only run while suspended, clear automatically once resolved, reset when `resourceId` changes, and remain stable even with inline array literals.

### Combining All Props

```tsx
"use client";

import Suspense from "react-enhanced-suspense";

export default function Component({ id }: { id: string }) {
  return (
    <Suspense
      retry
      retryCount={5}
      retryDelay={500}
      retryBackoff="linear"
      onRetryFallback={(attempt) => <div>{`Retry ${attempt}...`}</div>}
      cache
      cacheTTL={10_000}
      cacheVersion={1}
      resourceId={["items", id]}
      onError={(error, retry) => (
        <div>
          <span>{error.message}</span>
          <button onClick={retry}>Retry</button>
        </div>
      )}
      onSuccess={(items) => items.map((item) => <div key={item}>{item}</div>)}
      fallback="Loading..."
      timeouts={[1000, 2000, 3000]}
      timeoutFallbacks={["Three...", "Two...", "One..."]}
    >
      {({ signal }) => fetchItems(id, { signal })}
    </Suspense>
  );
}
```

`onRetryFallback` takes precedence over `timeouts`/`timeoutFallbacks` once retries begin (`attempt > 0`).

## RSC vs RCC Compatibility

`EnhancedSuspense` renders as a **React Server Component (RSC)** when only `fallback`, non-function `children`, and/or `onSuccess` are passed. Passing `timeouts` (non-empty), `onError`, `onCatch`, `resourceId`, `retry`, `cache`, or function `children` delegates to the internal **React Client Component (RCC)** boundary (`"use client"`).

Remember that React does not allow passing non-serializable function props (`onSuccess`, `onError`, `onCatch`, `onRetryFallback`, `shouldRetry`, function `retryBackoff`, or function `children`) from an RSC across a `"use client"` boundary.

| Props | Renders as RCC | Allowed directly inside an RSC |
| --- | --- | --- |
| `fallback` + non-function `children` | No | Yes |
| `onSuccess` + `Usable` `children` (without client props) | No | Yes |
| `timeouts` (non-empty) | Yes | Yes (if no function props) |
| `resourceId` / `cache` | Yes | Yes (if no function props) |
| `children` as function | Yes | No (must be in a `"use client"` file) |
| `onError` / `onCatch` | Yes | No (must be in a `"use client"` file) |
| `retry` (with function `children`) | Yes | No (must be in a `"use client"` file) |

Inside a `"use client"` component, all props can be freely combined.

## The `cacheAPI`

```ts
const cacheAPI: Readonly<{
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
```

- `invalidate(resourceId?)`: Deletes the cached entry (or all entries if omitted) and triggers mounted `EnhancedSuspense` components watching that `resourceId` to refetch (works even when `cache` is `false`).
- `delete(resourceId)`: Removes a single entry from cache without forcing mounted components to refetch immediately.
- `clearCache({ clearLocalStorage = true } = {})`: Clears all memory cache entries and (by default) all prefixed `localStorage` entries.
- `setCacheSizeLimit(bytes, entries?)`: Sets O(1) LRU in-memory limits and immediately evicts excess entries (in-memory eviction preserves `localStorage` entries).
- `setServerCacheEnabled(enabled)`: Controls whether default in-memory caching runs in non-browser SSR environments (`false` by default).
- `setCustomStorage(storage)`: Registers a custom `CustomCacheStorage` implementation or reverts to default (`null`).

Exported TypeScript types: `EnhancedSuspenseProps`, `ResourceId`, `ResourceContext`, `ResourceFactory`, `BackoffStrategy`, `ShouldRetryFn`, `OnErrorFallback`, `CustomCacheStorage`, `CacheEntry`, `CacheStatus`.

## Props Reference

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `children` | `ReactNode \| Usable<T> \| ((ctx: ResourceContext) => Promise<T>)` | `undefined` | Resource factory, Promise, React Context, or standard `ReactNode`. Required when `onSuccess` is provided. |
| `fallback` | `ReactNode` | `undefined` | Initial loading fallback UI. |
| `resourceId` | `string \| readonly unknown[]` | `undefined` | Identifies the resource. Stabilizes factories across re-renders, refetches on change, and acts as cache/invalidation key. |
| `onSuccess` | `(data: T) => ReactNode` | `undefined` | Renders resolved value of a Promise, factory, or Context. |
| `onError` | `(error: Error, retry: () => void) => ReactNode` | `undefined` | Renders error UI inside an `ErrorBoundary` with a `retry()` callback. |
| `onCatch` | `(error: Error, errorInfo: ErrorInfo) => void` | `undefined` | Optional `componentDidCatch` hook for error logging. |
| `retry` | `boolean` | `false` | Enables automatic retries for failed resources. |
| `retryCount` | `number` | `1` | Maximum number of retry attempts after the initial try. |
| `retryDelay` | `number` | `0` | Base delay in milliseconds between retries. |
| `retryBackoff` | `"linear" \| "exponential" \| ((attempt: number, delay: number) => number)` | `undefined` | Backoff strategy between retries. |
| `shouldRetry` | `(error: unknown, attempt: number) => boolean` | `undefined` | Predicate to skip remaining retries for non-retryable errors. |
| `onRetryFallback` | `(attempt: number) => ReactNode` | `undefined` | Fallback UI rendered during retry attempts (`attempt >= 1`). |
| `cache` | `boolean` | `false` | Enables caching and in-flight deduplication (requires `resourceId`). |
| `cacheTTL` | `number` | `undefined` | Time-to-live in milliseconds for cached entries. |
| `cacheVersion` | `number` | `undefined` | Numeric version stored with the cache entry; changing it invalidates memory and persisted `localStorage` entries. |
| `cachePersist` | `boolean` | `false` | Persists cached entries to `localStorage`. |
| `timeouts` | `number[]` | `undefined` | Thresholds in ms to advance through `timeoutFallbacks`. |
| `timeoutFallbacks` | `ReactNode[]` | `undefined` | Progressive fallback UIs corresponding to `timeouts`. |

## Migrating from v5 to v6

- **SSR cache disabled by default**: Default in-memory caching is now disabled when `typeof window === "undefined"` to prevent cross-request leaks. Call `cacheAPI.setServerCacheEnabled(true)` if you explicitly need server-side in-memory caching.
- **Persisted `cacheVersion`**: `cacheVersion` is now stored inside `CacheEntry` and validated on `localStorage` hydration. Entries persisted by v5 without a `version` field will automatically be treated as stale if you pass a numeric `cacheVersion`.
- **Non-frozen `ReactNode` / dynamic `Promise` children**: Passing `onError` or `timeouts` without `resourceId`/`cache`/`retry` no longer freezes `children` to its mount-time snapshot.
- **Strict `children` type with `onSuccess`**: `children` is now required by TypeScript when `onSuccess` is provided.
- **`clearCache({})` default**: Passing an empty options object now properly defaults `clearLocalStorage` to `true` and removes all prefixed `localStorage` entries.
- **In-memory LRU eviction**: Evicting from RAM due to `setCacheSizeLimit` no longer deletes persisted `localStorage` entries.
- **Package `exports`**: Dual ESM/CJS outputs now live under `dist/esm` and `dist/cjs` with dedicated ESM and CJS `.d.ts` type definitions.

## Requirements

- React `>= 19.0.0`

## License

This project is licensed under the MIT License.

Copyright (c) 2025 Roger Gomez Castells (@roggc)

See the [LICENSE](./LICENSE.md) file for details.
