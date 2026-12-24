#!/usr/bin/env node
// ─── Where traffic keeps left ───────────────────────────────────────
//
// Builds src/modules/roadnetwork/leftHandTraffic.ts from Natural Earth's 1:10m
// admin-0 countries (public domain, https://www.naturalearthdata.com):
//
//   curl -fsSLo ne_10m.geojson \
//     https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_10m_admin_0_countries.geojson
//   node apps/simulator/scripts/build-left-hand-traffic.mjs ne_10m.geojson
//
// The countries are drawn on a grid of 1/20 degree (about 5 km), and widened by
// ten cells into the sea so that harbours, bridges and small islands count as
// land. The output is committed; rerun only to change the data.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Natural Earth's codes (ADM0_A3) of the countries and territories that drive on the left. */
const LEFT = new Set(
  (
    "ATG AIA AUS BGD BHS BMU BRB BRN BTN BWA CNM COK CYM CYN CYP DMA ESB FJI FLK GBR GGY GRD " +
    "GUY HKG IDN IMN IND IOA IRL JAM JEY JPN KAS KEN KIR KNA LCA LKA LSO MAC MDV MLT MOZ MSR " +
    "MUS MWI MYS NAM NFK NIU NPL NRU NZL PAK PCN PNG SGP SGS SHN SLB SUR SWZ SYC TCA THA TLS " +
    "TON TTO TUV TZA UGA VCT VGB VIR WSB WSM ZAF ZMB ZWE"
  ).split(" ")
);

const PER_DEGREE = 20;
const NORTH = 72;
const SOUTH = -58;
const WIDEN = 10;
const ROWS = (NORTH - SOUTH) * PER_DEGREE;
const COLUMNS = 360 * PER_DEGREE;
const [SEA, RIGHT_SIDE, LEFT_SIDE] = [0, 1, 2];

const OUT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/modules/roadnetwork/leftHandTraffic.ts"
);

const input = process.argv[2];
if (!input) {
  console.error("usage: build-left-hand-traffic.mjs <ne_10m_admin_0_countries.geojson>");
  process.exit(1);
}

const grid = new Uint8Array(ROWS * COLUMNS);

/** Fills a polygon, holes left out, by the cell centres inside it. */
function fill(rings, side) {
  const latitudes = rings[0].map(([, lat]) => lat);
  const top = Math.max(0, Math.floor((NORTH - Math.max(...latitudes)) * PER_DEGREE) - 1);
  const bottom = Math.min(ROWS - 1, Math.ceil((NORTH - Math.min(...latitudes)) * PER_DEGREE));
  let filled = false;
  for (let row = top; row <= bottom; row++) {
    const lat = NORTH - (row + 0.5) / PER_DEGREE;
    const crossings = [];
    for (const ring of rings) {
      for (let i = 1; i < ring.length; i++) {
        const [x1, y1] = ring[i - 1];
        const [x2, y2] = ring[i];
        if (y1 > lat !== y2 > lat) crossings.push(x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1));
      }
    }
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const from = Math.max(0, Math.ceil((crossings[i] + 180) * PER_DEGREE - 0.5));
      const to = Math.min(COLUMNS - 1, Math.floor((crossings[i + 1] + 180) * PER_DEGREE - 0.5));
      for (let column = from; column <= to; column++) {
        grid[row * COLUMNS + column] = side;
        filled = true;
      }
    }
  }
  if (filled) return;
  // An island smaller than a cell.
  const [lng, lat] = rings[0][0];
  const row = Math.floor((NORTH - lat) * PER_DEGREE);
  const column = Math.min(COLUMNS - 1, Math.floor((lng + 180) * PER_DEGREE));
  if (row >= 0 && row < ROWS) grid[row * COLUMNS + column] ||= side;
}

const seen = new Set();
for (const { properties, geometry } of JSON.parse(fs.readFileSync(input, "utf8")).features) {
  const code = properties.ADM0_A3;
  seen.add(code);
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  for (const rings of polygons) fill(rings, LEFT.has(code) ? LEFT_SIDE : RIGHT_SIDE);
}
const unknown = [...LEFT].filter((code) => !seen.has(code));
if (unknown.length > 0) throw new Error(`Not in the data: ${unknown.join(" ")}`);

let front = [];
for (let i = 0; i < grid.length; i++) if (grid[i] !== SEA) front.push(i);
for (let distance = 0; distance < WIDEN; distance++) {
  const next = [];
  for (const i of front) {
    const column = i % COLUMNS;
    const west = column > 0 ? i - 1 : i + COLUMNS - 1;
    const east = column < COLUMNS - 1 ? i + 1 : i - COLUMNS + 1;
    for (const j of [west, east, i - COLUMNS, i + COLUMNS]) {
      if (j < 0 || j >= grid.length || grid[j] !== SEA) continue;
      grid[j] = grid[i];
      next.push(j);
    }
  }
  front = next;
}

const rows = [];
let previous;
for (let row = 0; row < ROWS; row++) {
  const runs = [];
  let last = RIGHT_SIDE;
  let from = 0;
  for (let column = 0; column < COLUMNS; column++) {
    // The open sea goes with what is west of it, which takes no run of its own.
    const side = grid[row * COLUMNS + column] || last;
    if (side === last) continue;
    runs.push((column - from).toString(36));
    from = column;
    last = side;
  }
  const text = runs.join(" ");
  rows.push(text === previous ? "=" : text);
  previous = text;
}

const source = fs.readFileSync(OUT, "utf8");
const [head] = source.split('  "');
fs.writeFileSync(OUT, `${head}  "${rows.join(",")}";\n`);
