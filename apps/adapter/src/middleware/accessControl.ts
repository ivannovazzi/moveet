import cors from "cors";
import type { RequestHandler } from "express";
import { createOriginGuard, createTokenGuard, type AllowedOrigins } from "@moveet/server-kit";
import { createLogger } from "../utils/logger";

const logger = createLogger("accessControl");

/**
 * CORS, the server-side origin check and the optional API token, in the order
 * they must run: CORS first so preflights are answered and a refused browser
 * request still carries readable headers. Mount before any body parser.
 */
export function accessControl(access: {
  corsOrigins: AllowedOrigins;
  apiToken: string;
}): RequestHandler[] {
  const { corsOrigins, apiToken } = access;
  return [
    cors({ origin: corsOrigins === "*" ? "*" : [...corsOrigins] }),
    createOriginGuard({ allowedOrigins: corsOrigins, logger }),
    createTokenGuard({ token: apiToken }),
  ];
}
