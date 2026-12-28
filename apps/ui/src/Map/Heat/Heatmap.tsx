import { useEffect, useMemo, useRef, useState } from "react";
import type { Fleet, ReplayStatus, RoadNetwork, VehicleType } from "@/types";
import { Flame } from "@/components/Icons";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { FLAT_ON_GROUND } from "@/components/Map/flatOnGround";
import { onWorldChange } from "@/data/worldChange";
import { vehicleStore } from "@/hooks/vehicleStore";
import type { VehicleMark } from "@/lib/conditions";
import { networkBounds } from "@/utils/coordinates";
import { renderInSlot, useLegendSlot, type LegendSlot } from "../LegendStack";
import ScaleLegend from "../ScaleLegend";
import { VehicleStyles, type StyleInputs } from "../Vehicle/vehicleStyles";
import { RAMP_TEXELS, sampleRamp } from "./colorRamp";
import { GroundFrame } from "./groundFrame";
import { HeatClock } from "./heatClock";
import { HeatField, MEMORY_MS } from "./heatField";
import { HeatLayer } from "./HeatLayer";
import { HEAT_STOPS } from "./heatRamp";
import { RoadWeights } from "./roadWeights";

/** Heat reaches this far past the last road, m. */
const MARGIN_M = 600;
/** Heat is added at most this often, ms, ... */
const STEP_MS = 200;
/** ... and only for this much simulated time or more, which is plenty to see it move. */
const MIN_STEP_SIM_MS = 1000;
/** Without a frame for this long nobody saw where the vehicles went. */
const UNWATCHED_MS = 2000;
/** How many vehicles are looked at in one frame, which takes about half a millisecond. */
const VEHICLES_PER_FRAME = 10_000;

const LEGEND_COLORS = 64;
const ENDS = ["Low", "High"] as const;

interface HeatmapProps {
  network: RoadNetwork;
  vehicleFleetMap: Map<string, Fleet>;
  hiddenFleetIds: Set<string>;
  hiddenVehicleTypes: Set<VehicleType>;
  conditionMarks?: ReadonlyMap<string, VehicleMark>;
  /** The recording being played, whose time the heat goes by. */
  replay?: ReplayStatus;
  /** Whether the vehicles are drawn too, which keeps their motion going. */
  vehiclesShown: boolean;
  /** Where the legend is portalled; inline when absent (tests, no stack yet). */
  legendSlot?: LegendSlot;
}

function describe(minutes: number): string {
  return minutes <= 1 ? "Traffic, last minute" : `Traffic, last ${minutes} minutes`;
}

/** Where traffic builds up: heat that vehicles leave on the ground and that fades. */
export default function Heatmap(props: HeatmapProps) {
  const { network, hiddenFleetIds, hiddenVehicleTypes, legendSlot } = props;
  const slot = useLegendSlot();
  const propsRef = useRef(props);
  propsRef.current = props;
  const [minutes, setMinutes] = useState(1);

  // One layer for as long as the map is the same: it is told what changes, and
  // never made anew.
  const layer = useMemo(() => {
    const bounds = networkBounds(network);
    if (!bounds) return null;
    const frame = new GroundFrame(bounds, MARGIN_M);
    return new HeatLayer({
      ...FLAT_ON_GROUND,
      id: "heatmap",
      field: new HeatField(frame, new RoadWeights(frame, network.features)),
      ramp: sampleRamp(HEAT_STOPS, RAMP_TEXELS),
      pickable: false,
    });
  }, [network]);
  useRegisterLayers(
    "heatmap",
    useMemo(() => (layer ? [layer] : []), [layer])
  );

  // The heat of a filter that is gone cannot be told apart any more, so another
  // one starts over, as another run does.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new filter is the reason to run
  useEffect(() => layer?.clear(), [layer, hiddenFleetIds, hiddenVehicleTypes]);
  useEffect(() => {
    if (!layer) return;
    const { field } = layer.props;
    const clock = new HeatClock();
    const styles = new VehicleStyles();
    let inputs: StyleInputs | undefined;
    let passed = 0;
    let lastStep = 0;
    let lastFrame = performance.now();
    let unseen = false;
    let rafId = 0;

    const begin = () => {
      const { vehicleFleetMap, hiddenFleetIds, hiddenVehicleTypes, conditionMarks } =
        propsRef.current;
      if (
        inputs?.fleets !== vehicleFleetMap ||
        inputs.hiddenFleets !== hiddenFleetIds ||
        inputs.hiddenTypes !== hiddenVehicleTypes ||
        inputs.marks !== conditionMarks
      ) {
        inputs = {
          fleets: vehicleFleetMap,
          hiddenFleets: hiddenFleetIds,
          hiddenTypes: hiddenVehicleTypes,
          marks: conditionMarks,
        };
      }
      styles.refresh(vehicleStore, inputs);
      field.begin(passed, vehicleStore.slots);
    };

    const show = () => {
      layer.take();
      setMinutes(
        Math.min(MEMORY_MS, Math.max(1, Math.ceil(field.elapsed / 60_000)) * 60_000) / 60_000
      );
    };

    const frame = () => {
      rafId = requestAnimationFrame(frame);
      if (!layer.isReady) return;
      const now = performance.now();
      if (!propsRef.current.vehiclesShown) vehicleStore.motion.advance(now);
      // Hidden tabs get no frames. What the vehicles did meanwhile is not known.
      if (now - lastFrame > UNWATCHED_MS) unseen = true;
      lastFrame = now;
      passed += clock.read(now, propsRef.current.replay);
      if (unseen) {
        field.skip(passed);
        unseen = false;
        passed = 0;
        lastStep = now;
        show();
      } else if (!field.isCollecting && now - lastStep >= STEP_MS && passed >= MIN_STEP_SIM_MS) {
        begin();
        passed = 0;
        lastStep = now;
      }
      if (field.isCollecting && field.collect(vehicleStore, styles, VEHICLES_PER_FRAME)) {
        field.finish();
        show();
      }
      layer.follow();
    };
    rafId = requestAnimationFrame(frame);
    const stopListening = onWorldChange(() => {
      clock.reset();
      passed = 0;
      layer.clear();
    });
    return () => {
      stopListening();
      cancelAnimationFrame(rafId);
    };
  }, [layer]);

  const colors = useMemo(() => sampleRamp(HEAT_STOPS, LEGEND_COLORS), []);
  return renderInSlot(
    legendSlot ?? slot,
    "heat",
    <ScaleLegend
      testId="heat-legend"
      title="Heatmap"
      subtitle={describe(minutes)}
      icon={Flame}
      colorRange={colors}
      domain={null}
      ends={ENDS}
    />
  );
}
