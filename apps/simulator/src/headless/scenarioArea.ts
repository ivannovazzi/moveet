import type { Scenario } from "../modules/scenario/types";
import type { ScenarioRunModules, ScenarioRunObserver } from "./ScenarioRunner";

/**
 * How far outside the map's bounding box a position may lie, in degrees
 * (~250 m): enough for a stop just off the last road, not for another suburb.
 */
const MARGIN_DEG = 0.00225;

interface ScenarioPosition {
  at: number;
  what: string;
  lat: number;
  lng: number;
}

/** Every coordinate a scenario's timeline mentions. */
export function scenarioPositions(scenario: Scenario): ScenarioPosition[] {
  const out: ScenarioPosition[] = [];
  for (const { at, action } of scenario.events) {
    const add = (what: string, p: { lat: number; lng: number; label?: string }) =>
      out.push({ at, what: p.label ? `${what} "${p.label}"` : what, lat: p.lat, lng: p.lng });

    switch (action.type) {
      case "create_job":
        add("pickup", action.pickup);
        add("dropoff", action.dropoff);
        break;
      case "create_incident":
        if (action.position) add("incident", action.position);
        break;
      case "dispatch":
        for (const waypoint of action.waypoints) add("waypoint", waypoint);
        break;
      case "relocate_vehicle":
        add("relocation", { lat: action.position[0], lng: action.position[1] });
        if (action.destination) {
          add("destination", { lat: action.destination[0], lng: action.destination[1] });
        }
        break;
    }
  }
  return out;
}

/**
 * Refuses to run a scenario on a map that does not cover it. Positions snap to
 * the nearest road, so a stop in another district would silently become a point
 * on the map's edge and the run would grade trips nobody wrote.
 */
export class ScenarioAreaCheck implements ScenarioRunObserver {
  constructor(
    private readonly scenario: Scenario,
    /** What to do about it, for whoever started the run. */
    private readonly remedy = "Pass the map the scenario was written for with --network, or --allow-off-map to snap them to its edge."
  ) {}

  onStart({ roadNetwork }: ScenarioRunModules): void {
    const box = roadNetwork.getBoundingBox();
    const positions = scenarioPositions(this.scenario);
    const outside = positions.filter(
      ({ lat, lng }) =>
        lat < box.minLat - MARGIN_DEG ||
        lat > box.maxLat + MARGIN_DEG ||
        lng < box.minLon - MARGIN_DEG ||
        lng > box.maxLon + MARGIN_DEG
    );
    if (outside.length === 0) return;
    const listed = outside
      .slice(0, 5)
      .map(({ at, what, lat, lng }) => `${what} at ${at}s (${lat}, ${lng})`)
      .join("; ");
    throw new Error(
      `${outside.length} of ${positions.length} scenario positions are outside the map: ${listed}. ${this.remedy}`
    );
  }
}
