import { useCallback } from "react";
import { useRoadsContext } from "@/data/useData";
import { placeName } from "@/lib/streetNames";
import type { Position } from "@/types";

/** Names `[lat, lng]` places on the loaded map. See {@link placeName}. */
export function usePlaceName(): (position: Position, label?: string) => string {
  const { roads } = useRoadsContext();
  return useCallback((position, label) => placeName(roads, position, label), [roads]);
}
