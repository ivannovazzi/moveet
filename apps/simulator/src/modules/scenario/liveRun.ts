import type { ScenarioRunSetup, ScenarioStartOptions } from "@moveet/shared-types";
import type { JobManager } from "../JobManager";
import type { SimulationController } from "../SimulationController";
import type { VehicleManager } from "../VehicleManager";
import type { ScenarioManager } from "./ScenarioManager";

export interface LiveRunModules {
  scenarioManager: ScenarioManager;
  simulationController: SimulationController;
  vehicleManager: VehicleManager;
  jobManager: JobManager;
}

/** Vehicles a run may be started with. */
export const MAX_RUN_VEHICLES = 10_000;

/** What a live run that starts now is started with. */
export function liveRunSetup(jobs: JobManager, vehicles: VehicleManager): ScenarioRunSetup {
  return {
    mode: "live",
    strategy: jobs.defaultStrategy,
    forced: jobs.isStrategyForced,
    vehicles: vehicles.getVehicles().length,
  };
}

/**
 * Starts the loaded scenario in the live simulation. Strategy and tempo are
 * borrowed for the run: whichever way it ends, the ones from before are back.
 *
 * @throws {Error} When the run cannot start; nothing has changed then.
 */
export async function startLiveRun(
  { scenarioManager, simulationController, vehicleManager, jobManager }: LiveRunModules,
  { strategy, vehicles, speedMultiplier }: ScenarioStartOptions
): Promise<void> {
  const clock = simulationController.getClock();
  const { state, scenario } = scenarioManager.getStatus();
  // Starting over from a pause ends the paused run, which puts its tempo back.
  if (scenario && state === "paused") scenarioManager.stop();
  const tempo = clock.getState().speedMultiplier;

  if (vehicles !== undefined) {
    if (!scenario) throw new Error("No scenario loaded");
    if (state === "running") throw new Error("Scenario is already running");
    if (vehicleManager.adapterSync.isEnabled()) {
      throw new Error("The fleet comes from the adapter, so a run cannot set its size");
    }
  }
  const release = strategy && jobManager.forceStrategy(strategy);
  try {
    if (vehicles !== undefined) {
      const wasRunning = vehicleManager.isRunning();
      await simulationController.reset(vehicles);
      if (wasRunning) await simulationController.start({});
      // A reset sets the tempo to 1.
      simulationController.setTempo(tempo);
    }
    scenarioManager.start(() => {
      release?.();
      const during = clock.getState().speedMultiplier;
      simulationController.setTempo(tempo);
      return { tempo: { during, after: tempo } };
    });
  } catch (error) {
    release?.();
    throw error;
  }
  if (speedMultiplier !== undefined) simulationController.setTempo(speedMultiplier);
}
