"use client";

import type { ReactNode } from "react";
import { useTimeouts } from "./hooks/use-timeouts.js";

type TimeoutFallbackProps = {
  fallback?: ReactNode | undefined;
  timeouts?: number[] | undefined;
  timeoutFallbacks?: ReactNode[] | undefined;
  onRetryFallback?: ((attempt: number) => ReactNode) | undefined;
  attempt: number;
  resetKey?: string | undefined;
};

/**
 * Mounted exclusively while `<Suspense>` is suspended, so timeout timers
 * automatically start on suspension, reset on `resetKey` change, and clear
 * immediately once the resource resolves or errors.
 */
const TimeoutFallback = ({
  fallback,
  timeouts = [],
  timeoutFallbacks = [],
  onRetryFallback,
  attempt,
  resetKey,
}: TimeoutFallbackProps) => {
  const showRetryFallback = Boolean(onRetryFallback && attempt > 0);
  const currentStage = useTimeouts(timeouts, !showRetryFallback, resetKey);

  if (showRetryFallback && onRetryFallback) {
    return <>{onRetryFallback(attempt)}</>;
  }

  if (currentStage >= 0 && currentStage < timeoutFallbacks.length) {
    return <>{timeoutFallbacks[currentStage]}</>;
  }

  return <>{fallback}</>;
};

export default TimeoutFallback;
