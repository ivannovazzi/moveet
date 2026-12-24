import { z } from "zod";
import { HEAT_ZONE_DEFAULTS } from "../constants";
import { vehicleCountsSchema } from "../utils/vehicleTypes";

// ─── Shared primitives ──────────────────────────────────────────────

const coordinatePair = z.tuple([z.number(), z.number()]);

/**
 * A single GeoJSON position constrained to valid WGS84 ranges: longitude first
 * (-180..180), latitude second (-90..90). Rejecting out-of-range coordinates
 * (e.g. Web-Mercator metres, or swapped/garbage values) keeps a malicious or
 * malformed polygon from producing a bounding box that spans millions of
 * spatial-grid cells and freezes the event loop.
 */
const wgs84CoordinatePair = z.tuple([
  z
    .number()
    .min(-180, "longitude must be between -180 and 180")
    .max(180, "longitude must be between -180 and 180"),
  z
    .number()
    .min(-90, "latitude must be between -90 and 90")
    .max(90, "latitude must be between -90 and 90"),
]);

export const incidentTypeEnum = z.enum(["accident", "closure", "construction"], {
  message: "type must be one of: accident, closure, construction",
});

// ─── Simulation control ─────────────────────────────────────────────

export const trafficModelEnum = z.enum(["simple", "realistic"], {
  message: "trafficModel must be one of: simple, realistic",
});

export const startSchema = z
  .object({
    minSpeed: z.number().optional(),
    maxSpeed: z.number().optional(),
    speedVariation: z.number().min(0).max(1).optional(),
    acceleration: z.number().optional(),
    deceleration: z.number().optional(),
    turnThreshold: z.number().optional(),
    heatZoneSpeedFactor: z.number().min(0).max(1).optional(),
    updateInterval: z.number().positive().optional(),
    adapterSyncInterval: z.number().positive().optional(),
    trafficModel: trafficModelEnum.optional(),
    vehicleTypes: vehicleCountsSchema.optional(),
  })
  .strict()
  .optional()
  .default({});

export const optionsSchema = z.object({
  minSpeed: z.number(),
  maxSpeed: z.number(),
  speedVariation: z.number().min(0).max(1),
  acceleration: z.number(),
  deceleration: z.number(),
  turnThreshold: z.number(),
  heatZoneSpeedFactor: z.number().min(0).max(1),
  updateInterval: z.number().positive(),
  adapterSyncInterval: z.number().positive().optional(),
  trafficModel: trafficModelEnum.optional(),
});

// ─── Direction / waypoints ──────────────────────────────────────────

export const waypointRequestSchema = z.object({
  lat: z.number({ message: "'lat' must be a valid number" }),
  lng: z.number({ message: "'lng' must be a valid number" }),
  dwellTime: z.number().positive().optional(),
  label: z.string().optional(),
});

const directionItemSchema = z.object({
  id: z.string().min(1, "'id' must be a non-empty string"),
  lat: z.number().optional(),
  lng: z.number().optional(),
  waypoints: z.array(waypointRequestSchema).optional(),
});

export const directionSchema = z
  .array(directionItemSchema)
  .nonempty("Request body must be a non-empty array of direction requests")
  .max(100, "Maximum 100 direction requests per call");

// ─── Find node / find road ──────────────────────────────────────────

export const coordinatesSchema = coordinatePair;

// ─── Directions listing ─────────────────────────────────────────────

export const directionsQuerySchema = z.object({
  edges: z.enum(["true", "false"], "'edges' must be true or false").optional(),
});

// ─── Search ─────────────────────────────────────────────────────────

export const searchSchema = z.object({
  query: z.string().min(1, "'query' must be a non-empty string"),
});

// ─── Incidents ──────────────────────────────────────────────────────

/** Simulated ms, or null for an incident that stays until it is removed. */
const incidentDurationSchema = z
  .number({ message: "duration must be a positive number, or null to last until removed" })
  .positive("duration must be a positive number, or null to last until removed")
  .nullable();

const incidentSeveritySchema = z
  .number({ message: "severity must be a number between 0 and 1" })
  .min(0, "severity must be a number between 0 and 1")
  .max(1, "severity must be a number between 0 and 1");

export const createIncidentSchema = z.object({
  edgeIds: z.array(z.string()).nonempty("edgeIds must be a non-empty array of strings"),
  type: incidentTypeEnum,
  duration: incidentDurationSchema,
  severity: incidentSeveritySchema.optional(),
});

export const incidentAtPositionSchema = z.object({
  lat: z.number({ message: "lat and lng are required numbers" }),
  lng: z.number({ message: "lat and lng are required numbers" }),
  type: incidentTypeEnum,
  duration: incidentDurationSchema.optional(),
  severity: incidentSeveritySchema.optional(),
});

// ─── Weather (fleetsim-all-1ajn.5) ──────────────────────────────────

export const weatherConditionEnum = z.enum(
  ["clear", "light_rain", "rain", "snow", "ice", "fog", "wind"],
  { message: "condition must be one of: clear, light_rain, rain, snow, ice, fog, wind" }
);

export const weatherOverrideSchema = z
  .object({
    condition: weatherConditionEnum.optional(),
    // (0, 1]: never a discount, never zero/negative (see clampWeatherFactor).
    factor: z
      .number()
      .gt(0, "factor must be greater than 0")
      .lte(1, "factor must be at most 1 (weather never speeds routing up)")
      .optional(),
  })
  .refine((data) => data.condition !== undefined || data.factor !== undefined, {
    message: "Provide 'condition' and/or 'factor'",
  });

// ─── Replay ─────────────────────────────────────────────────────────

export const replayStartSchema = z.object({
  file: z.string({ message: "file is required" }).min(1, "file is required"),
  speed: z.number().positive().optional(),
});

export const replaySeekSchema = z.object({
  timestamp: z.number({ message: "timestamp is required" }),
});

export const replaySpeedSchema = z.object({
  speed: z.number().positive().optional(),
});

// ─── Clock ──────────────────────────────────────────────────────────

export const clockSchema = z
  .object({
    speedMultiplier: z.number().min(0, "speedMultiplier must be a non-negative number").optional(),
    setTime: z.string().optional(),
  })
  .refine(
    (data) => {
      if (data.setTime !== undefined) {
        const t = new Date(data.setTime);
        return !isNaN(t.getTime());
      }
      return true;
    },
    { message: "setTime must be a valid ISO date string", path: ["setTime"] }
  );

// ─── Traffic profile ────────────────────────────────────────────────

export const trafficProfileSchema = z.object({
  name: z.string({ message: "name is required" }),
  timeRanges: z.array(
    z.object({
      start: z.number(),
      end: z.number(),
      demandMultiplier: z.number(),
      affectedHighways: z.array(z.string()),
    })
  ),
});

// ─── Heat zones ─────────────────────────────────────────────────────

/** Counts distinct [lng, lat] positions in a ring (a duplicated closing point counts once). */
function distinctPositionCount(coords: [number, number][]): number {
  return new Set(coords.map(([lng, lat]) => `${lng},${lat}`)).size;
}

/**
 * A GeoJSON-style Polygon carrying a single flat ring of positions, matching the
 * wire `Heatzone.geometry` shape (`coordinates: Position[]`). Requires a ring with
 * at least 3 distinct points so it encloses an area.
 */
const heatzonePolygonSchema = z
  .object({
    type: z.literal("Polygon", { message: "geometry.type must be 'Polygon'" }),
    coordinates: z
      .array(wgs84CoordinatePair, {
        message: "geometry.coordinates must be an array of [lng, lat] pairs",
      })
      .min(3, "polygon ring must have at least 3 positions"),
  })
  .refine((g) => distinctPositionCount(g.coordinates) >= 3, {
    message: "polygon ring must have at least 3 distinct points",
    path: ["coordinates"],
  });

export const createHeatzoneSchema = z.object({
  geometry: heatzonePolygonSchema,
  intensity: z
    .number()
    .min(0)
    .max(1, "intensity must be a number between 0 and 1")
    .default(HEAT_ZONE_DEFAULTS.DEFAULT_INTENSITY),
});

export const updateHeatzoneSchema = z
  .object({
    geometry: heatzonePolygonSchema.optional(),
    intensity: z.number().min(0).max(1, "intensity must be a number between 0 and 1").optional(),
  })
  .refine((b) => b.geometry !== undefined || b.intensity !== undefined, {
    message: "provide at least one of 'geometry' or 'intensity'",
  });

export const seedHeatzoneSchema = z
  .object({
    count: z.number().int().positive().max(200, "count must be between 1 and 200").optional(),
  })
  .strict()
  .optional()
  .default({});

// ─── Fleets ─────────────────────────────────────────────────────────

export const createFleetSchema = z.object({
  name: z.string({ message: "name is required" }).min(1, "name is required"),
  source: z.enum(["local", "external"]).optional(),
});

export const fleetAssignSchema = z.object({
  vehicleIds: z.array(z.string(), {
    message: "vehicleIds array is required",
  }),
});

// ─── Jobs ───────────────────────────────────────────────────────────

export const jobStopSchema = z.object({
  lat: z
    .number()
    .min(-90, "lat must be between -90 and 90")
    .max(90, "lat must be between -90 and 90"),
  lng: z
    .number()
    .min(-180, "lng must be between -180 and 180")
    .max(180, "lng must be between -180 and 180"),
  label: z.string().max(80).optional(),
  /** When the stop may be served, in seconds after the job is created. */
  window: z
    .object({
      startSeconds: z.number().min(0).max(604_800).optional(),
      endSeconds: z.number().min(0).max(604_800).optional(),
    })
    .refine((w) => (w.startSeconds ?? 0) <= (w.endSeconds ?? Number.POSITIVE_INFINITY), {
      message: "a window must not end before it starts",
      path: ["endSeconds"],
    })
    .optional(),
  /** Seconds the vehicle spends at the stop. */
  serviceSeconds: z.number().min(0).max(86_400).optional(),
});

/** Vehicle capacity a job takes up. */
export const jobDemandSchema = z.number().int().min(1).max(100_000);

export const jobStrategyEnum = z.enum(["nearest", "best_eta", "insertion", "external", "manual"], {
  message: "strategy must be one of: nearest, best_eta, insertion, external, manual",
});

export const createJobSchema = z
  .object({
    pickup: jobStopSchema,
    dropoff: jobStopSchema,
    demand: jobDemandSchema.optional(),
    strategy: jobStrategyEnum.optional(),
    vehicleId: z.string().min(1).optional(),
    slaSeconds: z.coerce.number().int().min(1).max(86_400).optional(),
  })
  .refine((body) => body.strategy !== "manual" || !!body.vehicleId, {
    message: "vehicleId is required when strategy is manual",
    path: ["vehicleId"],
  });

export const assignJobSchema = z
  .object({
    strategy: jobStrategyEnum.optional(),
    vehicleId: z.string().min(1).optional(),
  })
  .refine((body) => body.strategy !== "manual" || !!body.vehicleId, {
    message: "vehicleId is required when strategy is manual",
    path: ["vehicleId"],
  });

// ─── Learned speed profiles ─────────────────────────────────────────

/** A profile file as written by `GET /speed-profiles/export`. */
export const speedProfileFileSchema = z
  .object({
    format: z.literal("moveet-speed-profiles"),
    version: z.literal(1),
    period: z.enum(["week", "day"]),
    bucketHours: z.number().int().min(1).max(168),
    exportedAt: z.string().optional(),
    edges: z.array(
      z.object({
        id: z.string().min(1),
        way: z.string().optional(),
        b: z.array(
          z.tuple([
            z.number().int().min(0),
            z.number().positive(),
            z.number().int().min(1).max(65535),
          ])
        ),
      })
    ),
  })
  .refine((f) => (f.period === "week" ? 168 : 24) % f.bucketHours === 0, {
    message: "bucketHours must divide the period (168 for week, 24 for day)",
    path: ["bucketHours"],
  });

export const speedProfileImportQuerySchema = z.object({
  mode: z.enum(["merge", "replace"]).optional(),
});

/** `:id` of a map library entry: its directory name, so path-safe by construction. */
export const mapIdParamsSchema = z.object({
  id: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9_-]{0,63}$/,
      "map id must be 1-64 lowercase letters, digits, '-' or '_', starting with a letter or digit"
    ),
});

/** `[west, south, east, north]`; ordering and the area cap are checked by the build manager. */
const bboxTuple = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);

/** A Geofabrik extract path (`europe/italy/nord-ovest`), never a URL. */
const geofabrikPath = z
  .string()
  .max(200)
  .regex(
    /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/,
    "geofabrik must be an extract path such as europe/italy/nord-ovest"
  );

const mapLabel = z.string().trim().min(1, "label must not be empty").max(80);

const buildFlags = {
  buildings: z.boolean().default(true),
  activate: z.boolean().default(false),
};

/** `POST /maps`: a `regions.json` preset, or a bbox (and optionally the extract to cut it from). */
export const mapBuildBodySchema = z.union([
  z.strictObject({ preset: z.string().min(1).max(64), label: mapLabel.optional(), ...buildFlags }),
  z.strictObject({
    label: mapLabel,
    bbox: bboxTuple,
    geofabrik: geofabrikPath.optional(),
    ...buildFlags,
  }),
]);

/** `:id` of a map build job. */
export const mapJobIdParamsSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/, "invalid job id"),
});

/** `?bbox=w,s,e,n` */
export const bboxQuerySchema = z.object({
  bbox: z
    .string()
    .transform((v) => v.split(",").map((p) => (p.trim() === "" ? Number.NaN : Number(p))))
    .pipe(bboxTuple.refine(([w, s, e, n]) => w < e && s < n, "bbox must be west,south,east,north")),
});

/** `?q=...` */
export const geocodeQuerySchema = z.object({
  q: z.string().trim().min(2, "q must be at least 2 characters").max(200),
});

/** Real position fixes for the adapter speed-profile source. */
export const speedProfileObservationsSchema = z.object({
  fixes: z
    .array(
      z.object({
        vehicleId: z.string().min(1),
        position: z.tuple([
          z.number().min(-90, "latitude must be between -90 and 90").max(90),
          z.number().min(-180, "longitude must be between -180 and 180").max(180),
        ]),
        timestamp: z.number().int().nonnegative(),
      })
    )
    .max(10_000),
});
