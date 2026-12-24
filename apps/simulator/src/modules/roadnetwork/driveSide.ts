import type { Node, Position } from "../../types";
import { DEFAULT_DRIVE_SIDE, type DriveSide } from "../pathfinding/turns";
import { LEFT_HAND_ROWS } from "./leftHandTraffic";

/** Latitude of the first row, and rows and columns per degree. */
const NORTH = 72;
const PER_DEGREE = 20;

/** Nodes of a map that are looked up. A city lies in one country, but may touch another. */
const SAMPLE = 200;

let rows: string[] | undefined;

/** The side traffic keeps to at a place, by country. */
export function driveSideAt([lat, lng]: Position): DriveSide {
  rows ??= LEFT_HAND_ROWS.split(",");
  let row = Math.floor((NORTH - lat) * PER_DEGREE);
  while (rows[row] === "=") row--;
  const runs = rows[row];
  if (!runs) return DEFAULT_DRIVE_SIDE;
  const column = (lng + 180) * PER_DEGREE;
  let end = 0;
  let side: DriveSide = "left";
  for (const run of runs.split(" ")) {
    side = side === "left" ? "right" : "left";
    end += Number.parseInt(run, 36);
    if (column < end) return side;
  }
  return side === "left" ? "right" : "left";
}

/** The side traffic keeps to on a map: that of most of its roads. */
export function driveSideOf(nodes: ReadonlyMap<string, Node>): DriveSide {
  const every = Math.max(1, Math.floor(nodes.size / SAMPLE));
  let left = 0;
  let right = 0;
  let i = 0;
  for (const { coordinates } of nodes.values()) {
    if (i++ % every !== 0) continue;
    if (driveSideAt(coordinates) === "left") left++;
    else right++;
  }
  return left > right ? "left" : "right";
}
