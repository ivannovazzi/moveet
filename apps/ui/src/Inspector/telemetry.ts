import { useEffect, useState } from "react";
import { isSilentDevice } from "@moveet/shared-types";
import { vehicleStore } from "@/hooks/vehicleStore";
import { simulatedNow } from "@/lib/simulatedTime";

/**
 * Telemetry sampling for the inspector's sparklines.
 *
 * **Why polling and not a subscription.** Vehicle position ticks land in
 * `vehicleStore` precisely so React never runs per frame — the map reads the
 * store from a RAF loop instead. The inspector must not undo that, so it never
 * subscribes to the store; it *polls* it on a 1 Hz interval while a vehicle is
 * selected. Worst case that is one React commit per second on a leaf component,
 * regardless of how fast ticks arrive.
 */

/** Sampling cadence (ms). One sample per second — a sparkline needs no more. */
export const TELEMETRY_SAMPLE_MS = 1000;

/** Ring size: 60 samples at 1 Hz, a minute of watching. Hard bound. */
export const TELEMETRY_CAPACITY = 60;

export interface TelemetrySample {
  /** Simulated timestamp the sample was taken at. */
  t: number;
  /** Reported speed in km/h, or null while the device reports nothing. */
  speed: number | null;
  /**
   * Remaining time to destination in seconds as reported by the simulator, or
   * null when the vehicle has no route or its device reports nothing.
   *
   * It used to be derived here as `remaining route distance / current speed`,
   * which made the ETA sparkline a mirror image of the speed sparkline
   * directly above it — the same reciprocal-of-speed bug the simulator's own
   * ETA had. The simulator now prices the remaining route with the routing
   * cost model (learned or free-flow edge speeds, node control delays, turn
   * manoeuvres, weather) and sends it on every vehicle sample, so this is read
   * rather than guessed.
   */
  eta: number | null;
}

const EMPTY: TelemetrySample[] = [];

/**
 * How much simulated time the samples stand for, in seconds. Each one stands for
 * the time up to the next, so 60 samples a second apart are a minute at 1x and
 * ten minutes at 10x.
 */
export function spanSeconds(samples: TelemetrySample[]): number {
  if (samples.length < 2) return 0;
  const gaps = samples.length - 1;
  return ((samples[gaps].t - samples[0].t) / 1000) * (samples.length / gaps);
}

/**
 * Append to a bounded buffer, evicting the oldest samples past `capacity`.
 * Returns a new array (so `useSyncExternalStore`/`useState` see a change).
 */
export function pushSample(
  buffer: TelemetrySample[],
  sample: TelemetrySample,
  capacity: number = TELEMETRY_CAPACITY
): TelemetrySample[] {
  const next = buffer.length >= capacity ? buffer.slice(buffer.length - capacity + 1) : [...buffer];
  next.push(sample);
  return next;
}

/**
 * A bounded, 1 Hz rolling telemetry series for one vehicle, polled straight out
 * of `vehicleStore`. Resets when the selected vehicle changes; stops sampling
 * entirely when nothing is selected.
 */
export function useVehicleTelemetry(vehicleId: string | undefined): TelemetrySample[] {
  const [samples, setSamples] = useState<TelemetrySample[]>(EMPTY);

  useEffect(() => {
    if (!vehicleId) {
      setSamples(EMPTY);
      return;
    }

    let buffer: TelemetrySample[] = [];
    const take = () => {
      // Direct read of the external store — no subscription, so vehicle ticks
      // between polls cost React nothing.
      const dto = vehicleStore.get(vehicleId);
      if (!dto) return;
      const t = simulatedNow();
      const last = buffer[buffer.length - 1];
      // Time stands still: there is nothing new to add.
      if (last?.t === t) return;
      // A replay that went back, or a restart: another series.
      if (last && t < last.t) buffer = [];
      // An offline device's last report is no reading of now.
      const silent = isSilentDevice(dto.faults);
      buffer = pushSample(buffer, {
        t,
        speed: silent ? null : dto.speed,
        // Absent for an unrouted vehicle: a gap in the series, not a zero.
        eta: silent ? null : (dto.etaSeconds ?? null),
      });
      setSamples(buffer);
    };

    setSamples(EMPTY);
    take();
    const interval = setInterval(take, TELEMETRY_SAMPLE_MS);
    return () => clearInterval(interval);
  }, [vehicleId]);

  return samples;
}
