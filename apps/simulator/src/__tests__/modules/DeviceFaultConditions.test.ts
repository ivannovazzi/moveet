import { describe, it, expect } from "vitest";
import { DeviceFaultManager, type FaultLayerSource } from "../../modules/faults/DeviceFaultManager";
import { ConditionManager } from "../../modules/conditions";
import { calculateDistance } from "../../utils/helpers";
import type { DeviceFaultProfile, VehicleDTO } from "../../types";

const T0 = 1_700_000_000_000;

function dto(overrides: Partial<VehicleDTO> = {}): VehicleDTO {
  return {
    id: "v1",
    name: "V1",
    type: "car",
    position: [-1.3, 36.85],
    speed: 40,
    heading: 90,
    ...overrides,
  };
}

/** A fixed layer per vehicle id, standing in for the condition manager. */
function layers(map: Record<string, DeviceFaultProfile[]>): FaultLayerSource {
  return {
    hasAny: () => Object.keys(map).length > 0,
    faultLayers: (id) => map[id] ?? [],
  };
}

/** Distance between two [lat, lon] fixes, metres. */
function meters(a: [number, number], b: [number, number]): number {
  return calculateDistance(a, b) * 1000;
}

describe("DeviceFaultManager with condition layers", () => {
  describe("activation and layering", () => {
    it("arms on condition layers alone, without FAULTS_ENABLED", () => {
      const manager = new DeviceFaultManager({
        seed: 1,
        layers: layers({ v1: [{ clockSkew: { offsetMs: 500 } }] }),
      });

      expect(manager.isActive()).toBe(true);
      const [sample] = manager.report(dto(), T0);
      expect(sample.timestamp).toBe(T0 + 500);
      expect(sample.faults?.active).toEqual(["clock_skew"]);
    });

    it("layers condition groups over the base profile, group by group", () => {
      const manager = new DeviceFaultManager({
        enabled: true,
        seed: 1,
        default: {
          clockSkew: { offsetMs: 100 },
          battery: { initialPercent: 90, drainPercentPerHour: 0, dieAtPercent: 5 },
        },
        layers: layers({
          v1: [
            { clockSkew: { offsetMs: 200 } },
            { battery: { initialPercent: 15, drainPercentPerHour: 0, dieAtPercent: 5 } },
          ],
        }),
      });

      const [layered] = manager.report(dto(), T0);
      expect(layered.faults).toMatchObject({ skewMs: 200, battery: 15 });
      // A vehicle without layers keeps the base profile.
      const [plain] = manager.report(dto({ id: "v2" }), T0);
      expect(plain.faults).toMatchObject({ skewMs: 100, battery: 90 });
    });

    it("combines several conditions on one vehicle in the same sample", () => {
      let now = T0;
      const conditions = new ConditionManager({ now: () => now });
      const manager = new DeviceFaultManager({ seed: 3, layers: conditions });
      conditions.add({ target: { vehicleIds: ["v1"] }, faults: { clockSkew: { offsetMs: 900 } } });
      conditions.add({
        target: { all: true },
        faults: { gpsDrift: { sigmaMeters: 10, tauSeconds: 30 } },
      });
      conditions.add({
        target: { vehicleIds: ["v1"] },
        faults: { battery: { initialPercent: 20, drainPercentPerHour: 60, dieAtPercent: 5 } },
      });

      const [sample] = manager.report(dto(), now);
      expect(sample.faults?.active).toEqual(expect.arrayContaining(["gps_drift", "clock_skew"]));
      expect(sample.faults?.battery).toBe(20);

      // 15 minutes on, the low battery has drained to 5 % and the device dies.
      now += 15 * 60_000;
      expect(manager.report(dto(), now)).toEqual([]);
      expect(manager.getStatus().dead).toBe(1);
    });

    it("drains a battery armed mid-run from the moment it is armed", () => {
      const map: Record<string, DeviceFaultProfile[]> = { v1: [{ clockSkew: { offsetMs: 1 } }] };
      const manager = new DeviceFaultManager({ seed: 1, layers: layers(map) });
      manager.report(dto(), T0);

      map.v1 = [{ battery: { initialPercent: 50, drainPercentPerHour: 10, dieAtPercent: 1 } }];
      const [sample] = manager.report(dto(), T0 + 3_600_000);
      expect(sample.faults?.battery).toBe(50);
      const [later] = manager.report(dto(), T0 + 2 * 3_600_000);
      expect(later.faults?.battery).toBe(40);
    });
  });

  describe("battery origin", () => {
    const BASE = { initialPercent: 100, drainPercentPerHour: 10, dieAtPercent: 5 };

    it("keeps draining the base battery from first sight across a config edit", () => {
      const manager = new DeviceFaultManager({
        enabled: true,
        seed: 1,
        default: { battery: BASE },
      });
      manager.report(dto(), T0);
      manager.configure({ default: { battery: { ...BASE } } });
      manager.configure({ vehicles: { other: { clockSkew: { offsetMs: 1 } } } });
      const [sample] = manager.report(dto(), T0 + 3_600_000);
      expect(sample.faults?.battery).toBe(90);
    });

    it("resumes the base drain when a low-battery layer ends", () => {
      const map: Record<string, DeviceFaultProfile[]> = {};
      const manager = new DeviceFaultManager({
        enabled: true,
        seed: 1,
        default: { battery: BASE },
        layers: layers(map),
      });
      manager.report(dto(), T0);

      map.v1 = [{ battery: { initialPercent: 20, drainPercentPerHour: 0, dieAtPercent: 5 } }];
      expect(manager.report(dto(), T0 + 3_600_000)[0].faults?.battery).toBe(20);

      delete map.v1;
      expect(manager.report(dto(), T0 + 2 * 3_600_000)[0].faults?.battery).toBe(80);
    });
  });

  describe("gps_drift", () => {
    it("wanders around the truth within a few sigma, correlated over time", () => {
      const manager = new DeviceFaultManager({
        seed: 11,
        layers: layers({ v1: [{ gpsDrift: { sigmaMeters: 5, tauSeconds: 60 } }] }),
      });
      const truth: [number, number] = [-1.3, 36.85];
      const errors: number[] = [];
      const steps: number[] = [];
      let prev: [number, number] | null = null;
      for (let i = 0; i < 200; i++) {
        const [sample] = manager.report(dto({ position: truth }), T0 + i * 1000);
        errors.push(meters(sample.position, truth));
        if (prev) steps.push(meters(sample.position, prev));
        prev = sample.position;
      }
      const meanError = errors.reduce((a, b) => a + b, 0) / errors.length;
      const meanStep = steps.reduce((a, b) => a + b, 0) / steps.length;
      expect(Math.max(...errors)).toBeLessThan(30);
      expect(meanError).toBeGreaterThan(1);
      // Correlated: consecutive fixes move much less than the error itself.
      expect(meanStep).toBeLessThan(meanError / 2);
    });

    it("is reproducible under a seed", () => {
      const run = () => {
        const manager = new DeviceFaultManager({
          seed: 5,
          layers: layers({ v1: [{ gpsDrift: { sigmaMeters: 5, tauSeconds: 10 } }] }),
        });
        return [0, 1, 2].map((i) => manager.report(dto(), T0 + i * 1000)[0].position);
      };
      expect(run()).toEqual(run());
    });

    it("leaves a frozen fix exactly where it was latched", () => {
      const manager = new DeviceFaultManager({
        seed: 2,
        layers: layers({
          v1: [
            {
              gpsDrift: { sigmaMeters: 50, tauSeconds: 5 },
              frozenGps: { probability: 1, minDurationMs: 10_000, maxDurationMs: 10_000 },
            },
          ],
        }),
      });
      const [first] = manager.report(dto(), T0);
      const [second] = manager.report(dto({ position: [-1.31, 36.86] }), T0 + 1000);
      expect(second.position).toEqual(first.position);
      expect(second.faults?.active).toContain("frozen_gps");
      expect(second.faults?.active).not.toContain("gps_drift");
    });
  });

  describe("signal", () => {
    it("drops samples while offline without store-and-forward", () => {
      const manager = new DeviceFaultManager({
        seed: 1,
        layers: layers({ v1: [{ signal: { lossProbability: 1, storeAndForward: false } }] }),
      });
      expect(manager.report(dto(), T0)).toEqual([]);
      expect(manager.report(dto(), T0 + 1000)).toEqual([]);
      expect(manager.getStatus()).toMatchObject({ buffered: 0, signalLost: 1 });
      expect(manager.getStatus().counts.signal_loss).toBe(2);
    });

    it("buffers while offline and flushes back-dated samples, oldest first, on recovery", () => {
      const map: Record<string, DeviceFaultProfile[]> = {
        v1: [{ signal: { lossProbability: 1, storeAndForward: true } }],
      };
      const manager = new DeviceFaultManager({ seed: 1, layers: layers(map) });
      manager.report(dto({ position: [-1.3, 36.85] }), T0);
      manager.report(dto({ position: [-1.301, 36.85] }), T0 + 1000);
      expect(manager.getStatus().buffered).toBe(2);
      expect(manager.drainTelemetry()).toEqual([]);

      // The condition ends: the uplink is back.
      delete map.v1;
      const out = manager.report(dto({ position: [-1.302, 36.85] }), T0 + 2000);
      expect(out.map((s) => s.timestamp ?? T0 + 2000)).toEqual([T0, T0 + 1000, T0 + 2000]);
      expect(out[0].faults?.active).toContain("signal_loss");
      expect(out[2].faults).toBeUndefined();
      expect(manager.getStatus().buffered).toBe(0);
      expect(manager.drainTelemetry()).toHaveLength(3);
    });

    it("caps the store-and-forward buffer, dropping the oldest", () => {
      const manager = new DeviceFaultManager({
        seed: 1,
        layers: layers({
          v1: [{ signal: { lossProbability: 1, storeAndForward: true, maxBuffered: 2 } }],
        }),
      });
      for (let i = 0; i < 5; i++) manager.report(dto(), T0 + i * 1000);
      expect(manager.getStatus().buffered).toBe(2);
    });

    it("serves pollers the last fix that got through while the uplink is down", () => {
      const map: Record<string, DeviceFaultProfile[]> = { v1: [{ clockSkew: { offsetMs: 1 } }] };
      const manager = new DeviceFaultManager({ seed: 1, layers: layers(map) });
      manager.report(dto({ position: [-1.3, 36.85] }), T0);
      map.v1 = [{ signal: { lossProbability: 1, storeAndForward: false } }];
      manager.report(dto({ position: [-1.31, 36.86] }), T0 + 1000);

      const seen = manager.view(dto({ position: [-1.32, 36.87] }), T0 + 1500);
      expect(seen.position).toEqual([-1.3, 36.85]);
      expect(seen.faults?.active).toContain("signal_loss");
    });

    it("does not leak the true position to pollers before any sample got through", () => {
      const manager = new DeviceFaultManager({
        seed: 1,
        layers: layers({ v1: [{ signal: { lossProbability: 1, storeAndForward: false } }] }),
      });
      manager.report(dto({ position: [-1.3, 36.85] }), T0);
      manager.report(dto({ position: [-1.31, 36.86] }), T0 + 1000);

      const seen = manager.view(dto({ position: [-1.32, 36.87] }), T0 + 1500);
      expect(seen.position).toEqual([-1.3, 36.85]);
      expect(seen.faults?.active).toContain("signal_loss");
    });

    it("loses roughly the configured share of samples", () => {
      const manager = new DeviceFaultManager({
        seed: 9,
        layers: layers({ v1: [{ signal: { lossProbability: 0.3, storeAndForward: false } }] }),
      });
      let delivered = 0;
      for (let i = 0; i < 1000; i++) delivered += manager.report(dto(), T0 + i).length;
      expect(delivered).toBeGreaterThan(620);
      expect(delivered).toBeLessThan(780);
    });
  });

  describe("takeSilence", () => {
    const offline: DeviceFaultProfile = { signal: { lossProbability: 1, storeAndForward: false } };
    const setup = (profile: DeviceFaultProfile) => {
      const map: Record<string, DeviceFaultProfile[]> = { v1: [profile] };
      const manager = new DeviceFaultManager({ seed: 1, layers: layers(map) });
      const tick = (t: number, over: Partial<VehicleDTO> = {}) => {
        const sent = manager.report(dto(over), T0 + t);
        return { sent, silence: manager.takeSilence(dto(over), T0 + t) };
      };
      return { map, manager, tick };
    };

    it("says once that an offline device went silent, with its last fix", () => {
      const { manager, tick } = setup(offline);
      const first = tick(0);
      expect(first.sent).toEqual([]);
      expect(first.silence).toMatchObject({ position: [-1.3, 36.85], timestamp: T0 });
      expect(first.silence?.faults?.active).toEqual(["signal_loss"]);
      expect(tick(1000, { position: [-1.31, 36.86] }).silence).toBeUndefined();
      expect(manager.drainTelemetry()).toEqual([]);
    });

    it("says so again after the device was back", () => {
      const { map, tick } = setup(offline);
      tick(0);
      delete map.v1;
      expect(tick(1000).silence).toBeUndefined();
      map.v1 = [offline];
      expect(tick(2000, { position: [-1.4, 36.9] }).silence).toMatchObject({
        position: [-1.4, 36.9],
        timestamp: T0 + 2000,
      });
    });

    it("says so of a flat battery, also of one that was never charged", () => {
      const { tick } = setup({
        battery: { initialPercent: 5, drainPercentPerHour: 0, dieAtPercent: 5 },
      });
      const { silence } = tick(0);
      expect(silence).toMatchObject({ timestamp: T0, faults: { battery: 0 } });
      expect(silence?.faults?.active).toEqual(["battery_dead"]);
      expect(tick(1000, { position: [-1.31, 36.86] }).silence).toBeUndefined();
    });

    it("is quiet about a weak uplink, which lets the next sample through", () => {
      const { tick } = setup({ signal: { lossProbability: 0.9, storeAndForward: false } });
      for (let i = 0; i < 50; i++) expect(tick(i * 1000).silence).toBeUndefined();
    });

    it("does not go back to a fix from an earlier condition", () => {
      const { map, manager, tick } = setup({ clockSkew: { offsetMs: 1 } });
      tick(0);
      delete map.v1;
      expect(manager.isActive()).toBe(false); // nobody asks it for reports meanwhile
      map.v1 = [offline];
      expect(tick(600_000, { position: [-1.4, 36.9] }).silence?.position).toEqual([-1.4, 36.9]);
    });
  });

  describe("reporting cadence", () => {
    it("reports only once per period", () => {
      const manager = new DeviceFaultManager({
        seed: 1,
        layers: layers({ v1: [{ reporting: { periodMs: 5000 } }] }),
      });
      const reported: number[] = [];
      for (let t = 0; t <= 20_000; t += 1000) {
        if (manager.report(dto(), T0 + t).length > 0) reported.push(t);
      }
      expect(reported).toEqual([0, 5000, 10_000, 15_000, 20_000]);
    });

    it("jitters each period within the configured bound", () => {
      const manager = new DeviceFaultManager({
        seed: 4,
        layers: layers({ v1: [{ reporting: { periodMs: 5000, jitterMs: 1000 } }] }),
      });
      const reported: number[] = [];
      for (let t = 0; t <= 60_000; t += 100) {
        if (manager.report(dto(), T0 + t).length > 0) reported.push(t);
      }
      const gaps = reported.slice(1).map((t, i) => t - reported[i]);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(4000);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(6100);
      expect(new Set(gaps).size).toBeGreaterThan(1);
    });
  });

  it("reports whether a vehicle has any profile, for the adapter push", () => {
    const manager = new DeviceFaultManager({
      layers: layers({ v1: [{ clockSkew: { offsetMs: 1 } }] }),
    });
    expect(manager.hasProfile("v1", T0)).toBe(true);
    expect(manager.hasProfile("v2", T0)).toBe(false);
  });
});
