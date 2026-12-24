import type { ScenarioIssue } from "@/types";

/** The parts of JSON Schema the scenario format uses. */
export interface JsonSchema {
  type?: string | string[];
  const?: unknown;
  enum?: string[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema | false;
  prefixItems?: JsonSchema[];
  oneOf?: JsonSchema[];
  additionalProperties?: JsonSchema | boolean;
}

export type Path = Array<string | number>;

/** Which control a schema gets. */
export type FieldKind =
  | "number"
  | "text"
  | "toggle"
  | "choice" // one of a fixed set
  | "choices" // several of a fixed set
  | "words" // list of free strings
  | "point" // {lat, lng, ...}
  | "pair" // [lat, lng]
  | "counts" // name to number
  | "list"
  | "group";

export function kindOf(schema: JsonSchema): FieldKind {
  if (schema.enum) return "choice";
  if (schema.type === "number" || schema.type === "integer") return "number";
  if (schema.type === "boolean") return "toggle";
  if (schema.type === "array") {
    if (schema.prefixItems) return "pair";
    const items = schema.items || {};
    if (items.enum) return "choices";
    return items.type === "string" ? "words" : "list";
  }
  if (schema.type === "object") {
    if (schema.properties?.lat && schema.properties.lng) return "point";
    return schema.properties ? "group" : "counts";
  }
  return "text";
}

/**
 * What a new value starts as: its required parts only. Numbers and points stay
 * unset, because a made-up one would validate and then quietly do the wrong
 * thing.
 */
export function initialValue(schema: JsonSchema): unknown {
  if (schema.const !== undefined) return schema.const;
  switch (kindOf(schema)) {
    case "choice":
      return schema.enum?.[0];
    case "text":
      return "";
    case "toggle":
      return false;
    case "choices":
    case "words":
    case "list":
      return [];
    case "counts":
      return {};
    case "group": {
      const value: Record<string, unknown> = {};
      for (const key of schema.required ?? []) {
        const part = initialValue(schema.properties?.[key] ?? {});
        if (part !== undefined) value[key] = part;
      }
      return value;
    }
    default:
      return undefined;
  }
}

/** The types of a union that is told apart by `type`, in schema order. */
export function variantsOf(schema: JsonSchema | undefined): Map<string, JsonSchema> {
  return new Map(
    (schema?.oneOf ?? []).map((variant) => [String(variant.properties?.type?.const), variant])
  );
}

type Typed = { type: string } & Record<string, unknown>;

/** `value` as another variant, keeping the fields both have in the same form. */
export function switchVariant(value: Typed, from: JsonSchema | undefined, to: JsonSchema): Typed {
  const next = initialValue(to) as Typed;
  for (const [key, schema] of Object.entries(to.properties ?? {})) {
    const before = from?.properties?.[key];
    if (key === "type" || value[key] === undefined || !before) continue;
    if (kindOf(before) === "choice" || kindOf(before) !== kindOf(schema)) continue;
    next[key] = value[key];
  }
  return next;
}

/**
 * A copy of `root` with `value` at `path`; `undefined` removes the key. When
 * the path no longer leads anywhere (its event was removed while a map pick was
 * waiting), `root` comes back as it was.
 */
export function setIn<T>(root: T, path: Path, value: unknown): T {
  if (path.length === 0) return value as T;
  if (typeof root !== "object" || root === null) return root;
  const [key, ...rest] = path;
  const current = (root as Record<string | number, unknown>)[key];
  if (Array.isArray(root) && !(typeof key === "number" && key < root.length)) return root;
  const next = rest.length === 0 ? value : setIn(current, rest, value);
  if (next === current) return root;
  if (Array.isArray(root)) return root.map((item, i) => (i === key ? next : item)) as T;
  const { [key]: _removed, ...others } = root as Record<string | number, unknown>;
  if (next === undefined) return others as T;
  return { ...root, [key]: next };
}

const LABELS: Record<string, string> = {
  at: "Time (s)",
  duration: "Duration (s)",
  dwellTime: "Dwell (s)",
  heading: "Heading (degrees)",
  edgeIds: "Road ids",
  slaSeconds: "SLA (s)",
  idleSeconds: "Idle for (s)",
  lessThanSeconds: "Less than (s)",
  atLeastKph: "At least (km/h)",
  atMostKph: "At most (km/h)",
  minSpeed: "Min speed (km/h)",
  maxSpeed: "Max speed (km/h)",
  updateInterval: "Update interval (ms)",
  adapterSyncInterval: "Adapter sync interval (ms)",
  start: "Start (hour)",
  end: "End (hour)",
  frozenGps: "Frozen GPS",
  gpsDrift: "GPS drift",
};

const UNITS: Array<[RegExp, string]> = [
  [/Ms$/, "ms"],
  [/Seconds$/, "s"],
  [/Meters$/, "m"],
  [/Percent$/, "%"],
];

/** `minDurationMs` as "Min duration (ms)". */
export function labelOf(key: string): string {
  if (LABELS[key]) return LABELS[key];
  const unit = UNITS.find(([suffix]) => suffix.test(key));
  const words = (unit ? key.replace(unit[0], "") : key)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
  const label = words.charAt(0).toUpperCase() + words.slice(1);
  return unit ? `${label} (${unit[1]})` : label;
}

export const pathKey = (path: Path) => path.join(".");

/** The first message for each path, in words that suit a form. */
export function indexIssues(issues: ScenarioIssue[]): Map<string, string> {
  const byPath = new Map<string, string>();
  for (const { path, message } of issues) {
    const key = pathKey(path);
    if (byPath.has(key)) continue;
    byPath.set(key, /received undefined$/.test(message) ? "Required" : message);
  }
  return byPath;
}
