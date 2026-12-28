/**
 * A rectangle of the ground that a texture is laid over.
 *
 * Textures fixed to the ground are laid out in web mercator, like the map: `u`
 * runs from 0 in the west to 1 in the east and `v` from 0 in the south to 1 in
 * the north, so a quad between the corners fits them exactly.
 */
import type { Position } from "@/types";

const METERS_PER_DEGREE = 111_320;
const RADIANS = Math.PI / 180;

function mercator(lat: number): number {
  return Math.asinh(Math.tan(lat * RADIANS));
}

/** A part of the frame, in its own coordinates. */
export interface GroundWindow {
  west: number;
  south: number;
  east: number;
  north: number;
}

export class GroundFrame {
  /** Size of the ground it covers, m. */
  readonly width: number;
  readonly height: number;
  private readonly west: number;
  private readonly perLng: number;
  private readonly bottom: number;
  private readonly perMercator: number;
  // Mercator as a cubic round the middle: exact to millimetres across a city,
  // and without the logarithm and the tangent for every vehicle.
  private readonly middle: number;
  private readonly c0: number;
  private readonly c1: number;
  private readonly c2: number;
  private readonly c3: number;

  /** `margin`: how far it reaches past `bounds`, m. */
  constructor([[west, south], [east, north]]: [Position, Position], margin: number) {
    const middle = (south + north) / 2;
    const cos = Math.cos(middle * RADIANS);
    const marginLat = margin / METERS_PER_DEGREE;
    const marginLng = marginLat / cos;
    this.west = west - marginLng;
    this.perLng = 1 / (east - west + 2 * marginLng);
    this.bottom = mercator(south - marginLat);
    this.perMercator = 1 / (mercator(north + marginLat) - this.bottom);
    this.width = METERS_PER_DEGREE * cos * (east - west) + 2 * margin;
    this.height = METERS_PER_DEGREE * (north - south) + 2 * margin;

    const tan = Math.tan(middle * RADIANS);
    const sec = 1 / cos;
    this.middle = middle;
    this.c0 = (mercator(middle) - this.bottom) * this.perMercator;
    this.c1 = sec * RADIANS * this.perMercator;
    this.c2 = ((sec * tan) / 2) * RADIANS ** 2 * this.perMercator;
    this.c3 = ((sec * (sec * sec + tan * tan)) / 6) * RADIANS ** 3 * this.perMercator;
  }

  u(lng: number): number {
    return (lng - this.west) * this.perLng;
  }

  v(lat: number): number {
    const d = lat - this.middle;
    return this.c0 + d * (this.c1 + d * (this.c2 + d * this.c3));
  }

  lng(u: number): number {
    return this.west + u / this.perLng;
  }

  lat(v: number): number {
    return Math.atan(Math.sinh(this.bottom + v / this.perMercator)) / RADIANS;
  }
}
