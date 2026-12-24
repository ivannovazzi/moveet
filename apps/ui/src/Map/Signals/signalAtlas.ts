/**
 * The three signal heads as one PNG atlas, drawn pointing north. Shape and mark
 * tell them apart as well as colour: a red square with a bar, an amber diamond,
 * a green disc with an arrow. (A canvas, because IconLayer never renders SVG.)
 */
import { resolveMapColor } from "@/lib/mapColor";
import { CASING_TOKEN } from "@/lib/mapLabels";
import type { SignalColor } from "./signalHeads";

const CELL = 64;
const MID = CELL / 2;
const HEADS: readonly SignalColor[] = ["red", "amber", "green"];
const TOKENS: Record<SignalColor, string> = {
  red: "var(--color-status-error)",
  amber: "var(--color-status-warn)",
  green: "var(--color-status-ok)",
};

const css = (token: string) => `rgb(${resolveMapColor(token).slice(0, 3).join(",")})`;

const SHAPES: Record<SignalColor, (ctx: CanvasRenderingContext2D) => void> = {
  red: (ctx) => ctx.roundRect(10, 10, 44, 44, 8),
  amber: (ctx) => {
    ctx.moveTo(MID, 5);
    ctx.lineTo(59, MID);
    ctx.lineTo(MID, 59);
    ctx.lineTo(5, MID);
    ctx.closePath();
  },
  green: (ctx) => ctx.arc(MID, MID, 24, 0, Math.PI * 2),
};

const MARKS: Record<SignalColor, (ctx: CanvasRenderingContext2D) => void> = {
  red: (ctx) => {
    ctx.moveTo(20, MID);
    ctx.lineTo(44, MID);
  },
  amber: (ctx) => {
    ctx.moveTo(MID, 22);
    ctx.lineTo(MID, 42);
  },
  green: (ctx) => {
    ctx.moveTo(MID, 46);
    ctx.lineTo(MID, 20);
    ctx.moveTo(21, 30);
    ctx.lineTo(MID, 19);
    ctx.lineTo(43, 30);
  },
};

export interface SignalAtlas {
  iconAtlas: string;
  iconMapping: Record<
    SignalColor,
    { x: number; y: number; width: number; height: number; mask: boolean }
  >;
}

export function createSignalAtlas(): SignalAtlas {
  const cell = (i: number) => ({ x: i * CELL, y: 0, width: CELL, height: CELL, mask: false });
  const iconMapping = { red: cell(0), amber: cell(1), green: cell(2) };
  const canvas = document.createElement("canvas");
  canvas.width = CELL * HEADS.length;
  canvas.height = CELL;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { iconAtlas: "", iconMapping }; // jsdom

  const casing = css(CASING_TOKEN);
  HEADS.forEach((head, i) => {
    ctx.save();
    ctx.translate(i * CELL, 0);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    SHAPES[head](ctx);
    ctx.fillStyle = css(TOKENS[head]);
    ctx.strokeStyle = casing;
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.fill();
    ctx.beginPath();
    MARKS[head](ctx);
    ctx.stroke();
    ctx.restore();
  });
  return { iconAtlas: canvas.toDataURL(), iconMapping };
}
