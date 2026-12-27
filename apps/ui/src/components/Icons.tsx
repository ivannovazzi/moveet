import { forwardRef } from "react";
import {
  Flame as FlameBase,
  Navigation as NavigationBase,
  AlertTriangle as AlertTriangleBase,
  Fuel as FuelBase,
  BatteryLow as BatteryLowBase,
  ZoomIn as ZoomInBase,
  ZoomOut as ZoomOutBase,
  RotateCcw as RotateCcwBase,
  Pause as PauseBase,
  Play as PlayBase,
  MapPin as MapPinBase,
  Route as RouteBase,
  Settings as SettingsBase,
  Search as SearchBase,
  Bus as BusBase,
  TriangleAlert as TriangleAlertBase,
  Circle as CircleBase,
  Square as SquareBase,
  FastForward as FastForwardBase,
  Car as CarBase,
  Layers as LayersBase,
  Bell as BellBase,
  CircleDot as CircleDotBase,
  Eye as EyeBase,
  Gauge as GaugeBase,
  ChartLine as ChartLineBase,
  Hexagon as HexagonBase,
  ClipboardList as ClipboardListBase,
  Clock as ClockBase,
  Package as PackageBase,
  X as XBase,
  Pencil as PencilBase,
  Sparkles as SparklesBase,
  Trash2 as Trash2Base,
  TrafficCone as TrafficConeBase,
  Footprints as FootprintsBase,
  Truck as TruckBase,
  Ambulance as AmbulanceBase,
  Bike as BikeBase,
  Funnel as FunnelBase,
  Crosshair as CrosshairBase,
  Locate as LocateBase,
  LocateFixed as LocateFixedBase,
  Maximize as MaximizeBase,
  Rotate3d as Rotate3dBase,
  Building2 as Building2Base,
  Flag as FlagBase,
  Timer as TimerBase,
  Plus as PlusBase,
  Shuffle as ShuffleBase,
  PanelLeftClose as PanelLeftCloseBase,
  PanelLeftOpen as PanelLeftOpenBase,
  Thermometer as ThermometerBase,
  Check as CheckBase,
  ChevronDown as ChevronDownBase,
  ChevronRight as ChevronRightBase,
  ChevronUp as ChevronUpBase,
  createLucideIcon,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";

/**
 * Thin aliases over `lucide-react`. The public component names are kept
 * identical to the previous hand-rolled SVG components so the dozens of
 * importers don't need to change. Every icon renders an `<svg>` and accepts
 * `size`, `color`, `className`, and standard SVG props. Icons are
 * `aria-hidden` by default; callers can override any prop.
 */
function aliasIcon(Base: LucideIcon): LucideIcon {
  const Aliased = forwardRef<SVGSVGElement, LucideProps>((props, ref) => (
    <Base aria-hidden ref={ref} {...props} />
  ));
  Aliased.displayName = (Base as { displayName?: string }).displayName ?? "Icon";
  return Aliased as unknown as LucideIcon;
}

export const HeatZone = aliasIcon(FlameBase);
export const Flame = aliasIcon(FlameBase);
export const Directions = aliasIcon(NavigationBase);
export const EngineIssues = aliasIcon(AlertTriangleBase);
export const LowFuel = aliasIcon(FuelBase);
export const LowBattery = aliasIcon(BatteryLowBase);
export const ZoomIn = aliasIcon(ZoomInBase);
export const ZoomOut = aliasIcon(ZoomOutBase);
export const Reset = aliasIcon(RotateCcwBase);
export const Pause = aliasIcon(PauseBase);
export const Play = aliasIcon(PlayBase);
export const POI = aliasIcon(MapPinBase);
export const Road = aliasIcon(RouteBase);
export const Gear = aliasIcon(SettingsBase);
export const Search = aliasIcon(SearchBase);
export const Bus = aliasIcon(BusBase);
export const WarningTriangle = aliasIcon(TriangleAlertBase);
export const Record = aliasIcon(CircleBase);
export const Stop = aliasIcon(SquareBase);
export const FastForward = aliasIcon(FastForwardBase);
export const CarIcon = aliasIcon(CarBase);
export const ExpandIcon = aliasIcon(ChevronUpBase);
export const ShrinkIcon = aliasIcon(ChevronDownBase);
export const SpreadIcon = aliasIcon(ChevronRightBase);
export const LayersIcon = aliasIcon(LayersBase);
export const AlertIcon = aliasIcon(BellBase);
export const RecordCircleIcon = aliasIcon(CircleDotBase);
export const EyeIcon = aliasIcon(EyeBase);
export const GaugeIcon = aliasIcon(GaugeBase);
export const ChartIcon = aliasIcon(ChartLineBase);
export const GeofenceIcon = aliasIcon(HexagonBase);
export const ScenarioIcon = aliasIcon(ClipboardListBase);
export const ClockIcon = aliasIcon(ClockBase);
export const JobIcon = aliasIcon(PackageBase);
export const CloseIcon = aliasIcon(XBase);
export const DrawIcon = aliasIcon(PencilBase);
export const SeedIcon = aliasIcon(SparklesBase);
export const TrashIcon = aliasIcon(Trash2Base);
export const TrafficIcon = aliasIcon(TrafficConeBase);
export const TrailIcon = aliasIcon(FootprintsBase);
export const TruckIcon = aliasIcon(TruckBase);
export const AmbulanceIcon = aliasIcon(AmbulanceBase);
export const MotorcycleIcon = aliasIcon(BikeBase);
export const FilterIcon = aliasIcon(FunnelBase);
export const FitIcon = aliasIcon(MaximizeBase);
export const TiltIcon = aliasIcon(Rotate3dBase);
/** Lucide has a traffic cone but no traffic light. The map draws this one too. */
export const SIGNAL_GLYPH: [tag: "rect" | "circle", attrs: Record<string, string>][] = [
  ["rect", { x: "7", y: "2", width: "10", height: "20", rx: "3", key: "case" }],
  ["circle", { cx: "12", cy: "7", r: "1.5", key: "red" }],
  ["circle", { cx: "12", cy: "12", r: "1.5", key: "amber" }],
  ["circle", { cx: "12", cy: "17", r: "1.5", key: "green" }],
];
export const SignalIcon = aliasIcon(createLucideIcon("TrafficLight", SIGNAL_GLYPH));
export const BuildingIcon = aliasIcon(Building2Base);
export const InspectIcon = aliasIcon(CrosshairBase);
export const FollowIcon = aliasIcon(LocateBase);
export const FollowingIcon = aliasIcon(LocateFixedBase);
export const FlagIcon = aliasIcon(FlagBase);
export const TimerIcon = aliasIcon(TimerBase);
export const PlusIcon = aliasIcon(PlusBase);
export const ReassignIcon = aliasIcon(ShuffleBase);
export const HeatmapIcon = aliasIcon(ThermometerBase);
export const HideNamesIcon = aliasIcon(PanelLeftCloseBase);
export const ShowNamesIcon = aliasIcon(PanelLeftOpenBase);
export const CheckIcon = aliasIcon(CheckBase);
