import type { Position } from "../../types";

/** How a batch of vehicle updates came about: what one tick of the game loop did. */
export interface VehicleStep {
  /**
   * When the vehicles were where the batch puts them: epoch ms on a clock that
   * advances by the loop interval per tick, however late the timer fired.
   */
  at: number;
  /** When the tick before had them where they were. */
  from: number;
  /** Simulated time the tick covered, ms. */
  simMs: number;
  /** Corners each vehicle went around on the way, by vehicle id; absent for none. */
  paths: ReadonlyMap<string, readonly Position[]>;
}
