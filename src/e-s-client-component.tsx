"use client";

import { Suspense, useMemo } from "react";
import type { ReactNode, Usable } from "react";
import ErrorBoundary from "./error-boundary.js";
import TimeoutFallback from "./timeout-fallback.js";
import Use from "./use.js";
import { usePromise } from "./hooks/index.js";
import type {
  ESClientComponentProps,
  ResourceFactory,
} from "./types/types.js";

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

const SyncValue = <T,>({
  onSuccess,
  value,
}: {
  onSuccess: (data: T) => ReactNode;
  value: T;
}) => onSuccess(value);

const ESClientComponent = <T,>(props: ESClientComponentProps<T>) => {
  const {
    fallback,
    children,
    resourceId,
    onSuccess,
    onError,
    onCatch,
    timeouts,
    timeoutFallbacks,
    cache,
    cacheTTL,
    cacheVersion,
    cachePersist,
    retry,
    retryCount,
    retryDelay,
    retryBackoff,
    shouldRetry,
    onRetryFallback,
  } = props;

  const isFunctionChild = typeof children === "function";
  const isPromiseChild = !isFunctionChild && isThenable(children);

  // Only manage the child through usePromise when it's a factory function or
  // an explicit promise resource with resourceId / cache / retry.
  // Regular ReactNode trees and Contexts pass through untouched so they never freeze.
  const usesPromiseManager =
    isFunctionChild ||
    (isPromiseChild &&
      (resourceId !== undefined || Boolean(cache) || Boolean(retry)));

  const resource = useMemo<ResourceFactory<T>>(
    () =>
      isFunctionChild
        ? (children as ResourceFactory<T>)
        : () => children as Promise<T>,
    [children, isFunctionChild]
  );

  const {
    promise,
    attempt,
    hasSyncValue,
    syncValue,
    requestKey,
    retryManually,
  } = usePromise<T>({
    resource,
    enabled: usesPromiseManager,
    resourceId,
    retry,
    retryCount,
    retryDelay,
    retryBackoff,
    shouldRetry,
    cache,
    cacheTTL,
    cacheVersion,
    cachePersist,
  });

  let content: ReactNode;
  if (usesPromiseManager) {
    if (hasSyncValue) {
      content = onSuccess ? (
        <SyncValue onSuccess={onSuccess} value={syncValue as T} />
      ) : (
        (syncValue as ReactNode)
      );
    } else if (onSuccess) {
      content = <Use onSuccess={onSuccess} resource={promise as Promise<T>} />;
    } else {
      content = promise as ReactNode;
    }
  } else if (onSuccess) {
    content = <Use onSuccess={onSuccess} resource={children as Usable<T>} />;
  } else {
    content = children as ReactNode;
  }

  const hasDynamicFallback =
    Boolean(onRetryFallback) ||
    (Array.isArray(timeouts) && timeouts.length > 0);

  const suspenseFallback = hasDynamicFallback ? (
    <TimeoutFallback
      key={usesPromiseManager ? requestKey : undefined}
      fallback={fallback}
      timeouts={timeouts}
      timeoutFallbacks={timeoutFallbacks}
      onRetryFallback={onRetryFallback}
      attempt={attempt}
      resetKey={usesPromiseManager ? requestKey : undefined}
    />
  ) : (
    fallback
  );

  const wrappedContent = (
    <Suspense fallback={suspenseFallback}>{content}</Suspense>
  );

  if (onError) {
    return (
      <ErrorBoundary
        onError={onError}
        onCatch={onCatch}
        onRetry={usesPromiseManager ? retryManually : undefined}
        resetKey={requestKey}
      >
        {wrappedContent}
      </ErrorBoundary>
    );
  }

  return wrappedContent;
};

export default ESClientComponent;
