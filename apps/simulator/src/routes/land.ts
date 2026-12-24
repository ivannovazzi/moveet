import fs from "fs";
import path from "path";
import { Router } from "express";
import { asyncHandler } from "./helpers";

/**
 * Optional ground of the active map: water, parks, woods, business areas and
 * airfields as one GeoJSON file, written by the network pipeline
 * (`npx tsx apps/network/src/cli.ts land <region>`).
 *
 * A map without it is as good as any, so that answers with an empty collection
 * and not with an error.
 */

export interface LandRoutesOptions {
  /** The active map's file, asked on every request, or null when it has none. */
  file: () => string | null;
}

export function createLandRoutes({ file }: LandRoutesOptions): Router {
  const router = Router();

  router.get(
    "/land",
    asyncHandler(async (_req, res) => {
      const land = file();
      if (!land) {
        res.json({ type: "FeatureCollection", features: [] });
        return;
      }
      const absolute = path.resolve(land);
      await fs.promises.access(absolute, fs.constants.R_OK);
      // With a root, so that a dot-directory above it does not count as hidden.
      res.sendFile(path.basename(absolute), {
        root: path.dirname(absolute),
        headers: { "Content-Type": "application/json" },
      });
    })
  );

  return router;
}
