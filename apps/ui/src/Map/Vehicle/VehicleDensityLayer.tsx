import { useEffect, useMemo, useRef, useState } from "react";
import type { Fleet, RoadNetwork, VehicleType } from "@/types";
import { vehicleStore } from "@/hooks/vehicleStore";
import { LayersIcon } from "@/components/Icons";
import { useMapContext } from "@/components/Map/hooks";
import { FLAT_ON_GROUND } from "@/components/Map/flatOnGround";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { networkBounds } from "@/utils/coordinates";
import ScaleLegend from "../ScaleLegend";
import { renderInSlot, useLegendSlot, type LegendSlot } from "../LegendStack";
import { DensityLayer } from "./DensityLayer";
import { densityGate } from "./densityGate";
import { densityColorRange, hexRadiusMetersForZoom, shouldAggregate } from "./densityView";
import { FleetCount } from "./fleetCount";
import { GroundPlane } from "./hexCount";

export const DENSITY_LAYER_ID = "vehicle-density";

/**
 * How often the vehicles are counted, in ms. A plate over a whole city does not
 * visibly change faster, and the change from one count to the next is drawn.
 */
const COUNT_INTERVAL_MS = 1000;
/** For how many vehicles a frame, which takes about half a millisecond. */
const VEHICLES_PER_FRAME = 10_000;

interface VehicleDensityLayerProps {
  network: RoadNetwork;
  vehicleFleetMap: Map<string, Fleet>;
  hiddenFleetIds: Set<string>;
  hiddenVehicleTypes: Set<VehicleType>;
  /** On by itself (see `densityGate`), so the gate has already made the decision. */
  auto?: boolean;
  /** Where the legend is portalled; inline when absent (tests, no stack yet). */
  legendSlot?: LegendSlot;
}

/** What the plate on the map shows. */
interface Scale {
  /** The fewest and the most vehicles in a hexagon, which the colours span. */
  domain: [number, number];
  /** Middle to corner of a hexagon, m. */
  radius: number;
}

/** Bin size, phrased for a human reading the legend. */
function formatBinSize(radiusMeters: number): string {
  return radiusMeters >= 1000
    ? `~${(radiusMeters / 1000).toFixed(radiusMeters >= 10000 ? 0 : 1)} km hexagons`
    : `~${radiusMeters} m hexagons`;
}

/**
 * How many vehicles are where right now, in hexagons, for high vehicle counts.
 *
 * Mounted from `Map.tsx` behind the `showDensity` visibility toggle. Once
 * mounted it still only draws when `shouldAggregate()` says individual sprites
 * have stopped being readable. `VehiclesLayer` goes by the same predicate, and
 * keeps its sprites until `densityGate` hears that the plate is up.
 */
export default function VehicleDensityLayer(props: VehicleDensityLayerProps) {
  const { network, legendSlot } = props;
  const slot = useLegendSlot();
  const propsRef = useRef(props);
  propsRef.current = props;
  const map = useMapContext();
  const mapRef = useRef(map);
  mapRef.current = map;
  const [scale, setScale] = useState<Scale | null>(null);

  // The one ramp. The identical array goes to the layer and to the legend, so
  // that they cannot differ.
  const colorRange = densityColorRange();
  // One layer for as long as the map is the same: it is told what changes, and
  // never made anew.
  const layer = useMemo(() => {
    const bounds = networkBounds(network);
    if (!bounds) return null;
    const [[west, south], [east, north]] = bounds;
    return new DensityLayer({
      ...FLAT_ON_GROUND,
      id: DENSITY_LAYER_ID,
      plane: new GroundPlane((west + east) / 2, (south + north) / 2),
      colorRange,
      pickable: false,
    });
  }, [network, colorRange]);
  useRegisterLayers(
    DENSITY_LAYER_ID,
    useMemo(() => (layer ? [layer] : []), [layer])
  );

  useEffect(() => {
    if (!layer) return;
    const count = new FleetCount(layer.props.plane);
    let radius = 0;
    let lastCount = 0;
    let isShown = false;
    let shownScale: Scale | null = null;
    let rafId = 0;

    const tell = (domain: [number, number] | null) => {
      if (
        domain &&
        shownScale?.radius === radius &&
        shownScale.domain[0] === domain[0] &&
        shownScale.domain[1] === domain[1]
      ) {
        return;
      }
      shownScale = domain && { domain, radius };
      setScale(shownScale);
    };

    const hide = () => {
      if (isShown) {
        layer.hide();
        tell(null);
      }
      isShown = false;
      count.isCounting = false;
    };

    const frame = (now: number) => {
      rafId = requestAnimationFrame(frame);
      if (!layer.isReady) return;
      const { vehicleFleetMap, hiddenFleetIds, hiddenVehicleTypes, auto } = propsRef.current;
      const zoom = mapRef.current.getZoom();
      // The whole fleet, as `VehiclesLayer` counts it, whatever the filters hide.
      const vehicleCount = vehicleStore.size;
      if (!auto && !shouldAggregate({ enabled: true, zoom, vehicleCount })) {
        hide();
        radius = 0; // count at once when it comes back
        densityGate.setCovered(false);
        return;
      }

      let { filter } = count;
      if (
        filter?.fleets !== vehicleFleetMap ||
        filter.hiddenFleets !== hiddenFleetIds ||
        filter.hiddenTypes !== hiddenVehicleTypes
      ) {
        filter = {
          fleets: vehicleFleetMap,
          hiddenFleets: hiddenFleetIds,
          hiddenTypes: hiddenVehicleTypes,
        };
      }
      const wanted = hexRadiusMetersForZoom(zoom);
      const isOutdated = wanted !== radius || filter !== count.filter;
      if (isOutdated || (!count.isCounting && now - lastCount >= COUNT_INTERVAL_MS)) {
        radius = wanted;
        lastCount = now;
        count.begin(radius, filter, vehicleStore.slots);
      }
      if (count.isCounting && count.proceed(vehicleStore, VEHICLES_PER_FRAME)) {
        const domain = count.now.range();
        if (domain) {
          layer.show(count.now, count.before);
          isShown = true;
          tell(domain);
        } else {
          hide();
        }
      }
      // Only now may the sprites go, so that there is no frame with neither.
      densityGate.setCovered(layer.isCovering);
    };
    rafId = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(rafId);
      densityGate.setCovered(false);
      setScale(null);
    };
  }, [layer]);

  if (!scale) return null;

  return renderInSlot(
    legendSlot ?? slot,
    "density",
    <ScaleLegend
      testId="density-legend"
      title="Vehicles per hexagon"
      subtitle={formatBinSize(scale.radius)}
      icon={LayersIcon}
      colorRange={colorRange}
      domain={scale.domain}
    />
  );
}
