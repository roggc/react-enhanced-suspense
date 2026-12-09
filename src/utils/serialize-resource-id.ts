import type { ResourceId } from "../types/types.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function stableNormalize(
  value: unknown,
  seen: WeakSet<object> = new WeakSet()
): unknown {
  if (value === null || value === undefined) return value;

  const type = typeof value;
  if (type === "bigint") return `__bigint__:${value.toString()}`;
  if (type === "symbol") return `__symbol__:${String(value)}`;
  if (type === "function") {
    return `__fn__:${(value as { name?: string }).name || "anonymous"}`;
  }
  if (type !== "object") return value;

  const obj = value as object;
  if (seen.has(obj)) return "__circular__";
  seen.add(obj);

  try {
    if (value instanceof Date) return `__date__:${value.toISOString()}`;
    if (value instanceof RegExp) return `__regexp__:${value.toString()}`;
    if (value instanceof Map) {
      return {
        __map__: Array.from(value.entries()).map(([k, v]) => [
          stableNormalize(k, seen),
          stableNormalize(v, seen),
        ]),
      };
    }
    if (value instanceof Set) {
      return {
        __set__: Array.from(value.values()).map((v) =>
          stableNormalize(v, seen)
        ),
      };
    }
    if (Array.isArray(value)) {
      return value.map((item) => stableNormalize(item, seen));
    }
    if (isPlainObject(value)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(value).sort()) {
        sorted[key] = stableNormalize(value[key], seen);
      }
      return sorted;
    }
    return String(value);
  } finally {
    seen.delete(obj);
  }
}

/**
 * Serializes a `ResourceId` (`string` or array/tuple) into a deterministic string key.
 * Returns `undefined` when `resourceId` is `undefined`.
 */
export function serializeResourceId(
  resourceId: ResourceId | undefined
): string | undefined {
  if (resourceId === undefined) return undefined;
  if (typeof resourceId === "string") return resourceId;
  return JSON.stringify(stableNormalize(resourceId));
}
