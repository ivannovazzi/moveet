import { z } from "zod";
import { faultProfileSchema } from "../faults/schema";
import type { ConditionSpec, StartPoint } from "../../types";
import { MAX_CONDITIONS } from "./ConditionManager";

/**
 * Zod schemas for conditions and start points.
 *
 * ONE validation story, as for fault profiles: the same schemas validate the
 * `CONDITIONS` / `START_POINTS` env vars at startup, the REST bodies at runtime
 * and the scenario actions. Objects are `.strict()` so a mistyped key is an
 * error rather than a condition that silently targets nothing.
 */

export const vehicleTypeSchema = z.enum(["car", "truck", "motorcycle", "ambulance", "bus"]);

/** [latitude, longitude], range-checked. */
export const latLonSchema = z.tuple([
  z
    .number()
    .min(-90, "latitude must be between -90 and 90")
    .max(90, "latitude must be between -90 and 90"),
  z
    .number()
    .min(-180, "longitude must be between -180 and 180")
    .max(180, "longitude must be between -180 and 180"),
]);

const idList = z.array(z.string().min(1)).min(1).max(10_000);

export const conditionTargetSchema = z
  .object({
    all: z.boolean().optional(),
    vehicleIds: idList.optional(),
    fleetIds: idList.optional(),
    vehicleTypes: z.array(vehicleTypeSchema).min(1).optional(),
    fraction: z.number().gt(0).max(1).optional(),
  })
  .strict()
  .refine(
    (t) =>
      t.all === true ||
      t.vehicleIds !== undefined ||
      t.fleetIds !== undefined ||
      t.vehicleTypes !== undefined,
    { message: "target needs all: true, vehicleIds, fleetIds or vehicleTypes" }
  );

export const parkSpecSchema = z
  .object({
    jitterMeters: z.number().min(0).max(100).optional(),
  })
  .strict();

export const conditionSpecSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9._:-]+$/, "id may only contain letters, digits and . _ : -")
      .optional(),
    label: z.string().max(200).optional(),
    target: conditionTargetSchema,
    faults: faultProfileSchema.optional(),
    park: parkSpecSchema.optional(),
    delayMs: z.number().int().min(0).optional(),
    durationMs: z.number().int().min(1).optional(),
  })
  .strict()
  .refine((c) => (c.faults !== undefined && Object.keys(c.faults).length > 0) || c.park, {
    message: "a condition needs at least one fault group or park",
  });

export const conditionListSchema = z.array(conditionSpecSchema).max(MAX_CONDITIONS);

export const startPointSchema = z
  .object({
    vehicleIds: idList.optional(),
    vehicleTypes: z.array(vehicleTypeSchema).min(1).optional(),
    all: z.boolean().optional(),
    position: latLonSchema,
    spreadMeters: z.number().min(0).max(50_000).optional(),
    heading: z.number().min(0).max(360).optional(),
    destination: latLonSchema.optional(),
  })
  .strict()
  .refine((p) => p.all === true || p.vehicleIds !== undefined || p.vehicleTypes !== undefined, {
    message: "start point needs all: true, vehicleIds or vehicleTypes",
  });

export const startPointListSchema = z.array(startPointSchema).max(10_000);

/** Body of `PUT /start-points`. */
export const startPointsBodySchema = z.object({ startPoints: startPointListSchema }).strict();

function parseJsonEnv<T>(name: string, raw: string, schema: z.ZodType<T>): T | undefined {
  if (!raw.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${name} is not valid JSON: ${message}`);
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid ${name}:\n${issues}`);
  }
  return result.data;
}

/**
 * Parses the `CONDITIONS` env var (a JSON array of condition specs). Throws on
 * malformed JSON or a schema violation: a condition that silently armed
 * nothing because of a typo is worse than a boot failure.
 */
export function parseConditionsEnv(raw: string): ConditionSpec[] {
  return (parseJsonEnv("CONDITIONS", raw, conditionListSchema) ?? []) as ConditionSpec[];
}

/** Parses the `START_POINTS` env var (a JSON array of start points). Throws when invalid. */
export function parseStartPointsEnv(raw: string): StartPoint[] {
  return (parseJsonEnv("START_POINTS", raw, startPointListSchema) ?? []) as StartPoint[];
}
