import fs from "fs";
import { promisify } from "util";

const read = promisify(fs.read);
const CHUNK_BYTES = 1 << 20;

/**
 * The line that spells out the roads the next routes run over. A route is
 * hundreds of roads and thousands of vehicles share them, so each is written
 * once and a route holds their numbers, counted over all these lines from 0.
 */
export const ROADS_LINE = "roads";

/** Where each event that carries a route keeps it. */
const ROUTE_FIELD: Record<string, string | undefined> = {
  direction: "route",
  "vehicle:rerouted": "newRoute",
};

type Data = Record<string, unknown>;

/** `data` with the edges of its route replaced, or as it is without a route. */
function mapEdges(type: string, data: Data, map: (edge: unknown) => unknown): Data {
  const field = ROUTE_FIELD[type];
  const route = field ? (data?.[field] as { edges?: unknown } | undefined) : undefined;
  if (!field || !Array.isArray(route?.edges)) return data;
  return { ...data, [field]: { ...route, edges: route.edges.map(map) } };
}

/** Numbers the roads of a recording as its routes first run over them. */
export class RoadNumbers {
  private readonly numbers = new Map<unknown, number>();

  /** The event with numbers for roads, and the roads that were not numbered before. */
  pack(type: string, data: Data): { data: Data; roads: unknown[] } {
    const roads: unknown[] = [];
    const packed = mapEdges(type, data, (edge) => {
      let number = this.numbers.get(edge);
      if (number === undefined) {
        number = this.numbers.size;
        this.numbers.set(edge, number);
        roads.push(edge);
      }
      return number;
    });
    return { data: packed, roads };
  }
}

/** The roads of a recording by number. */
export class RoadTable {
  private readonly roads: unknown[] = [];

  /** Takes in the payload of a {@link ROADS_LINE}. */
  add(data: { edges?: unknown[] }): void {
    for (const edge of data.edges ?? []) this.roads.push(edge);
  }

  /** The event with its roads spelled out. Version 1 wrote them that way already. */
  unpack(type: string, data: Data): Data {
    return mapEdges(type, data, (edge) => (typeof edge === "number" ? this.roads[edge] : edge));
  }
}

export interface RecordingLine {
  /** Bytes before the line. */
  offset: number;
  bytes: Buffer;
  /** False for a last line without a line break: the writer may have been cut off. */
  ended: boolean;
}

/** The lines of a file that are not blank. No line is held longer than it is used. */
export async function* readLines(fd: number): AsyncGenerator<RecordingLine> {
  let parts: Buffer[] = [];
  let offset = 0;
  const take = (ended: boolean): RecordingLine => {
    const line = { offset, bytes: Buffer.concat(parts), ended };
    parts = [];
    offset += line.bytes.length + 1;
    return line;
  };
  for (let position = 0; ; ) {
    const { bytesRead, buffer } = await read(
      fd,
      Buffer.alloc(CHUNK_BYTES),
      0,
      CHUNK_BYTES,
      position
    );
    if (bytesRead === 0) break;
    position += bytesRead;
    const chunk = buffer.subarray(0, bytesRead);
    let from = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, from)) {
      parts.push(chunk.subarray(from, end));
      from = end + 1;
      const line = take(true);
      if (!isBlank(line.bytes)) yield line;
    }
    if (from < chunk.length) parts.push(chunk.subarray(from));
  }
  const last = take(false);
  if (!isBlank(last.bytes)) yield last;
}

function isBlank(bytes: Buffer): boolean {
  return bytes.length < 100 && bytes.toString().trim() === "";
}

const LINE_HEAD = /^\{"timestamp":(-?\d+(?:\.\d+)?),"type":"([^"]+)",/;

/**
 * The time and type of a line as {@link RecordingManager} writes it, without
 * parsing the megabytes behind them. Undefined for a line laid out otherwise.
 */
export function readLineHead(bytes: Buffer): { timestamp: number; type: string } | undefined {
  const match = LINE_HEAD.exec(bytes.toString("latin1", 0, 100));
  return match ? { timestamp: Number(match[1]), type: match[2] } : undefined;
}
