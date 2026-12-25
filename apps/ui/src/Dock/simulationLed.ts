import { CircleQuestionMark, Pause, Play } from "lucide-react";
import type { ReplayStatus } from "@/types";
import type { StatusLed } from "./StatusLeds";

/**
 * The lamp for what drives the vehicles on the map: the simulation, or the
 * recording that plays in its place. The simulation stands still behind a
 * replay, and saying that it is paused would be about vehicles nobody sees.
 */
export function simulationLed(
  connected: boolean,
  running: boolean,
  replay: Pick<ReplayStatus, "mode" | "paused">
): StatusLed {
  // Without a connection the last status is a memory, not a reading.
  if (!connected) {
    return {
      key: "sim",
      icon: CircleQuestionMark,
      tone: "idle",
      title: "Simulation state unknown",
    };
  }
  const replaying = replay.mode === "replay";
  const moving = replaying ? !replay.paused : running;
  const subject = replaying ? "Replay" : "Simulation";
  const state = replaying && moving ? "playing" : moving ? "running" : "paused";
  return {
    key: "sim",
    icon: moving ? Play : Pause,
    tone: moving ? "ok" : "idle",
    text: replaying ? (moving ? "Replay" : "Replay paused") : moving ? "Running" : "Paused",
    title: `${subject} ${state}`,
  };
}
