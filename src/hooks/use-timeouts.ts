import { useEffect, useState } from "react";

/**
 * Advances through timeout stages while `active` is true, stabilizing the
 * `timeouts` schedule by value so inline array literals (e.g. `[1000, 2000]`)
 * do not restart timers on parent re-renders.
 */
export function useTimeouts(
  timeouts: number[] = [],
  active: boolean = true,
  resetKey?: string | number
): number {
  const timeoutsKey = timeouts.join(",");
  const [stageState, setStageState] = useState<{
    key: string;
    stage: number;
  }>({ key: `${resetKey ?? ""}::${timeoutsKey}`, stage: -1 });

  const currentKey = `${resetKey ?? ""}::${timeoutsKey}`;

  useEffect(() => {
    if (!active || !timeoutsKey) return;

    const parsed = timeoutsKey
      .split(",")
      .map(Number)
      .filter((n) => Number.isFinite(n) && n >= 0);

    if (!parsed.length) return;

    const timers = parsed.map((timeout, index) =>
      setTimeout(() => {
        setStageState({ key: currentKey, stage: index });
      }, timeout)
    );

    return () => {
      timers.forEach(clearTimeout);
    };
  }, [active, timeoutsKey, currentKey]);

  if (!active || !timeoutsKey) return -1;
  return stageState.key === currentKey ? stageState.stage : -1;
}
