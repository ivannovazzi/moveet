import { isValidElement, memo, type ComponentType } from "react";

/** Deep enough for `badges.jobs.count`; past it, an object is equal only to itself. */
const MAX_DEPTH = 3;

function isPlain(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype &&
    !isValidElement(value)
  );
}

function same(a: unknown, b: unknown, arrays: boolean, depth: number): boolean {
  if (Object.is(a, b)) return true;
  if (depth === 0) return false;
  if (arrays && Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => same(item, b[i], arrays, depth - 1));
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key in b && same(a[key], b[key], arrays, depth - 1))
  );
}

/**
 * `memo` for a component whose props are partly object literals, as App's are:
 * those are compared by what is in them. Everything else is compared by
 * identity, and so are arrays unless `arrays` is set: the vehicles are updated
 * in place and only the array around them is new (see `useVehicles`), so
 * looking inside it would find no change.
 */
export function memoProps<P extends object>(
  Component: ComponentType<P>,
  { arrays = false }: { arrays?: boolean } = {}
) {
  return memo(Component, (prev, next) => same(prev, next, arrays, MAX_DEPTH));
}
