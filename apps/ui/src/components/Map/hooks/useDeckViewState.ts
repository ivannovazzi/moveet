import { useState, useCallback, useRef, useEffect } from "react";
import { flushSync } from "react-dom";
import { WebMercatorViewport, FlyToInterpolator } from "@deck.gl/core";
import type { InteractionState, MapViewState } from "@deck.gl/core";
import type { RoadNetwork, Position } from "@/types";
import { networkBounds } from "@/utils/coordinates";
import type { PanToOptions, DeckViewStateControls } from "../providers/types";
import { vehicleStore } from "@/hooks/vehicleStore";
import { announceMapTarget, fitPadding, getInsets, visibleCentre } from "../mapInsets";
import { stopFollowing, useFollowing } from "../follow";

export type { DeckViewStateControls };

const DEFAULT_ZOOM = 12;

/**
 * How many zoom levels one button press / keyboard shortcut moves. A full level
 * per press (matching Google Maps / Mapbox) — the previous 0.5 barely changed
 * the view and read as an unresponsive control.
 */
const ZOOM_STEP = 1;

/**
 * How far past the full-network fit the user may zoom out (levels). The floor is
 * derived from the fitted zoom on load so it tracks the actual network + the
 * current viewport; this margin just grants a little breathing room around it.
 * Prevents zooming out to empty ocean/continent around a single city.
 */
const MIN_ZOOM_MARGIN = 1;

/** Air left around a fitted bounding box, on top of whatever the chrome claims. */
const FIT_PADDING = 24;

/**
 * How far the camera may lean back (degrees). deck.gl's own ceiling is 60; past
 * roughly that the horizon enters the frame and the road network stretches into
 * a haze of near-parallel lines, which costs a lot of geometry to draw and says
 * nothing about where the vehicles are.
 */
const MAX_PITCH = 60;

/**
 * Ease-in-out for camera flies. deck.gl's transition manager defaults to a
 * linear ramp, which starts and stops abruptly (FlyToInterpolator only shapes
 * the path, not the timing), so a fly reads as a lurch at both ends.
 */
export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/** How long the camera takes to get to the vehicle it is told to follow. */
const FOLLOW_FLY_MS = 500;
/** How quickly it then makes up for what is left between them. */
const FOLLOW_EASE_MS = 180;
/** Closer than this it is there. */
const FOLLOW_REST_PX = 0.1;

/** The pitch the tilt key and the `t` shortcut lean to from flat. */
const TILT_PITCH = 45;

/**
 * The camera centre that puts [lng, lat] in the middle of the part of the map
 * the chrome is *not* covering (see `mapInsets`).
 *
 * The dock, the search bar, the inspector and an open section panel all float
 * over the canvas, so the viewport's centre is frequently underneath one of
 * them. Deck's own viewport maths does the conversion: `panByPosition` — the
 * same call the drag controller uses — asks which map centre puts a given
 * coordinate under a given pixel, which is exactly the question here with the
 * pixel being the visible rect's centre rather than the viewport's. Falls back
 * to the target itself when the viewport has no size yet, or when the chrome
 * leaves too little room for the shift to be an improvement.
 */
function centreForTarget(
  lng: number,
  lat: number,
  { zoom, pitch = 0, bearing = 0 }: Pick<MapViewState, "zoom" | "pitch" | "bearing">,
  width: number,
  height: number
): { longitude: number; latitude: number } {
  const centre = visibleCentre(width, height, getInsets());
  if (!centre) return { longitude: lng, latitude: lat };
  const vp = new WebMercatorViewport({
    width,
    height,
    longitude: lng,
    latitude: lat,
    zoom,
    pitch,
    bearing,
  });
  const panned = vp.panByPosition([lng, lat], centre);
  if (panned.longitude == null || panned.latitude == null) return { longitude: lng, latitude: lat };
  return { longitude: panned.longitude, latitude: panned.latitude };
}

/**
 * The camera one frame on, behind a vehicle that was at `from` in the last frame
 * and is at `to` in this one. It takes the vehicle's own step in full, so that
 * the vehicle stands still on screen at any speed, and closes a part of whatever
 * lies between the two. Zoom, tilt and bearing stay the operator's.
 */
export function followCamera(
  camera: MapViewState,
  from: Position | null,
  to: Position,
  elapsedMs: number,
  width: number,
  height: number
): MapViewState {
  const pxPerDegree = (512 * 2 ** camera.zoom) / 360;
  const pxBetween = (a: Pick<MapViewState, "longitude" | "latitude">, b: typeof a) =>
    Math.max(Math.abs(a.longitude - b.longitude), Math.abs(a.latitude - b.latitude)) * pxPerDegree;

  const goal = centreForTarget(to[0], to[1], camera, width, height);
  // Nothing to do, and no render for it.
  if (pxBetween(goal, camera) < FOLLOW_REST_PX) return camera;
  const last = from ? centreForTarget(from[0], from[1], camera, width, height) : goal;
  // A vehicle set down somewhere else did not drive there: go after it instead.
  const jumped = pxBetween(goal, last) > width / 2;
  const start = jumped ? goal : last;
  const left = Math.exp(-elapsedMs / FOLLOW_EASE_MS);
  const longitude = goal.longitude + (camera.longitude - start.longitude) * left;
  const latitude = goal.latitude + (camera.latitude - start.latitude) * left;
  return {
    ...camera,
    longitude,
    latitude,
    transitionDuration: 0,
    transitionInterpolator: undefined,
  };
}

/**
 * The camera before a network has been loaded. It carries no city: the centre
 * comes from the network's own bounds, so hardcoding one here would pin the map
 * to whichever city happened to ship first (it was Nairobi) and show a frame of
 * it every time the simulator serves a different one. Null island is a
 * deliberate placeholder — `fitted` stays false until the first fit lands and
 * the canvas is hidden until then, so this view state is never seen.
 */
const DEFAULT_VIEW_STATE: MapViewState = {
  longitude: 0,
  latitude: 0,
  zoom: DEFAULT_ZOOM,
  pitch: 0,
  bearing: 0,
  // Conservative floor until the network loads and we derive a tighter one from
  // its fitted bounds (see the fit-to-bounds effect).
  minZoom: 8,
  maxZoom: 20,
  // The controller clamps a rotate drag to this, so a gesture cannot lean past
  // the horizon even though it is free to lean.
  maxPitch: MAX_PITCH,
};

type Bounds = [Position, Position];

/** The camera that shows the whole of `bounds`. */
function cameraForBounds(bounds: Bounds, width: number, height: number) {
  const { longitude, latitude, zoom } = new WebMercatorViewport({ width, height }).fitBounds(
    bounds,
    // Clear of the chrome, as every other fit: the edges of the city ran under
    // the search bar and the dock, and "Fit network" then moved the camera.
    { padding: fitPadding(width, height, getInsets(), FIT_PADDING) }
  );
  return { longitude, latitude, zoom };
}

/**
 * True when the camera shows none of the network and its centre is more than
 * one network's width or height past the edge: an empty screen with nothing on
 * it to steer back by. Looking just past the last road is not lost.
 */
function isCameraLost(
  [[west, south], [east, north]]: Bounds,
  camera: MapViewState,
  width: number,
  height: number
): boolean {
  const { longitude, latitude } = camera;
  const far =
    longitude < west - (east - west) ||
    longitude > east + (east - west) ||
    latitude < south - (north - south) ||
    latitude > north + (north - south);
  if (!far) return false;
  const [w, s, e, n] = new WebMercatorViewport({ ...camera, width, height }).getBounds();
  return e < west || w > east || n < south || s > north;
}

/** Whether a hand or a running transition is moving the camera right now. */
function isCameraMoving(state: InteractionState): boolean {
  return Boolean(
    state.isDragging || state.isPanning || state.isZooming || state.isRotating || state.inTransition
  );
}

/** Whether a hand (or an arrow key) is moving the map along, and not only zooming. */
function isPanned({ isPanning, isZooming }: InteractionState): boolean {
  return Boolean(isPanning && !isZooming);
}

interface UseDeckViewStateOptions {
  data: RoadNetwork | null;
  width: number;
  height: number;
}

export function useDeckViewState({ data, width, height }: UseDeckViewStateOptions) {
  const [viewState, setViewState] = useState<MapViewState>(DEFAULT_VIEW_STATE);
  const [fitted, setFitted] = useState(false);
  // The bounds the camera was last fitted to, as a comparable key. A resize
  // must not re-fit (it would throw away the user's pan/zoom on every dock
  // toggle), but a *different* network must — the simulator can be pointed at
  // another city, and the old centre is then in the wrong hemisphere.
  const fittedBoundsRef = useRef<string | null>(null);

  // Live view-state ref so stable callbacks (getZoom) can read the current
  // value without re-creating on every pan/zoom.
  const viewStateRef = useRef(viewState);
  useEffect(() => {
    viewStateRef.current = viewState;
  }, [viewState]);

  // The map's size, for the camera controls. They are handed out through a module
  // ref (`useMapControls`), and a holder that does not render when the console
  // opens beside the map would go on fitting to the width there was before.
  const sizeRef = useRef({ width, height });
  sizeRef.current = { width, height };

  const boundsRef = useRef<Bounds | null>(null);
  const movingRef = useRef(false);
  // Until when a move started from here runs. Deck reports it a frame late.
  const flightEndsRef = useRef(0);

  /** Bring a camera that has come to rest far from the network back to it. */
  const recoverCamera = useCallback(() => {
    const bounds = boundsRef.current;
    if (!bounds || movingRef.current || !width || !height) return;
    if (!isCameraLost(bounds, viewStateRef.current, width, height)) return;
    setViewState((prev) => ({
      ...prev,
      ...cameraForBounds(bounds, width, height),
      transitionDuration: 500,
      transitionInterpolator: new FlyToInterpolator(),
      transitionEasing: easeInOutCubic,
    }));
  }, [width, height]);

  // Declared before the fit: in the commit that fits a network the camera is
  // still the old one, and must not be judged against the new bounds.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a camera that moved is the trigger; it is read through the ref.
  useEffect(recoverCamera, [recoverCamera, viewState]);

  // Centre on the network the simulator actually served — on load, and again
  // whenever its bounds change.
  useEffect(() => {
    if (!data || !width || !height) return;

    // null for an empty network or one with no valid coordinates: nothing to
    // aim at, so leave the camera (and `fitted`) alone rather than flying to
    // an infinite box.
    const bounds = networkBounds(data);
    if (!bounds) return;

    const key = bounds.flat().join(",");
    if (fittedBoundsRef.current === key) return;

    const fit = cameraForBounds(bounds, width, height);

    setViewState((prev) => ({
      ...prev,
      ...fit,
      // Floor the zoom-out at (fit − margin) so the network always roughly
      // fills the viewport and you can't zoom out into empty space around it.
      minZoom: fit.zoom - MIN_ZOOM_MARGIN,
    }));
    fittedBoundsRef.current = key;
    boundsRef.current = bounds;
    setFitted(true);
  }, [data, width, height]);

  /**
   * Deck reports a camera for two reasons: something is moving it, or the canvas
   * changed size and the controller "corrected" the camera it was last handed.
   * The second is only an echo, and during load it can be the placeholder from
   * before the first fit, which used to leave the map on null island for good.
   * Nothing is lost by ignoring it: a gesture has already reported its last
   * position by the time it reports that it ended.
   */
  const onViewStateChange = useCallback(
    ({
      viewState: newViewState,
      interactionState,
    }: {
      viewState: MapViewState;
      interactionState?: InteractionState;
    }) => {
      if (interactionState) {
        movingRef.current = isCameraMoving(interactionState);
        if (!movingRef.current) return;
        // Where the map is moved to by hand is where the operator wants to look.
        if (isPanned(interactionState)) stopFollowing();
      }
      setViewState(newViewState);
    },
    []
  );

  const onInteractionStateChange = useCallback(
    (state: InteractionState) => {
      movingRef.current = isCameraMoving(state);
      recoverCamera();
    },
    [recoverCamera]
  );

  // Control methods. Zoom buttons/keyboard shortcuts ease with the same
  // FlyToInterpolator as panTo/focusOn (200ms — short enough to feel like a
  // direct response, long enough not to snap) instead of jumping instantly.
  const zoomIn = useCallback(() => {
    flightEndsRef.current = performance.now() + 200;
    setViewState((prev) => ({
      ...prev,
      zoom: Math.min((prev.zoom ?? 1) + ZOOM_STEP, prev.maxZoom ?? 20),
      transitionDuration: 200,
      transitionInterpolator: new FlyToInterpolator(),
    }));
  }, []);

  const zoomOut = useCallback(() => {
    flightEndsRef.current = performance.now() + 200;
    setViewState((prev) => ({
      ...prev,
      zoom: Math.max((prev.zoom ?? 1) - ZOOM_STEP, prev.minZoom ?? 1),
      transitionDuration: 200,
      transitionInterpolator: new FlyToInterpolator(),
    }));
  }, []);

  const panTo = useCallback((lng: number, lat: number, options: PanToOptions) => {
    announceMapTarget();
    stopFollowing();
    const { width, height } = sizeRef.current;
    setViewState((prev) => ({
      ...prev,
      ...centreForTarget(lng, lat, prev, width, height),
      transitionDuration: options?.duration ?? 300,
      transitionInterpolator: new FlyToInterpolator(),
      transitionEasing: easeInOutCubic,
    }));
  }, []);

  const setZoom = useCallback((zoom: number) => {
    setViewState((prev) => ({ ...prev, zoom }));
  }, []);

  const getZoom = useCallback(() => viewStateRef.current.zoom ?? DEFAULT_ZOOM, []);

  /**
   * Lean the camera to an absolute pitch, clamped to what the drag gesture is
   * allowed to reach so the key and the drag cannot disagree about the ceiling.
   */
  const setPitch = useCallback((pitch: number) => {
    flightEndsRef.current = performance.now() + 200;
    setViewState((prev) => ({
      ...prev,
      pitch: Math.min(Math.max(pitch, 0), MAX_PITCH),
      transitionDuration: 200,
      transitionInterpolator: new FlyToInterpolator(),
    }));
  }, []);

  const getPitch = useCallback(() => viewStateRef.current.pitch ?? 0, []);

  /**
   * The tilt key and the `t` shortcut: flat ⇄ leaning. A toggle rather than a
   * stepper because the tilt is a way of *looking* at the map (flyovers,
   * stacked interchanges) rather than a value to dial in — and any pitch a drag
   * left behind counts as "leaning", so one press always gets you back to flat.
   */
  const toggleTilt = useCallback(() => {
    setPitch(getPitch() > 0 ? 0 : TILT_PITCH);
  }, [setPitch, getPitch]);

  const setBounds = useCallback((bounds: [Position, Position]) => {
    const { width, height } = sizeRef.current;
    if (!width || !height) return;
    announceMapTarget();
    stopFollowing();
    const [[x0, y0], [x1, y1]] = bounds;
    const vp = new WebMercatorViewport({ width, height });
    const fit = vp.fitBounds(
      [
        [x0, y0],
        [x1, y1],
      ],
      // Per-side padding, so a box fitted while the Fleet panel is open sits
      // in the strip of map the panel leaves rather than behind it.
      { padding: fitPadding(width, height, getInsets(), FIT_PADDING) }
    );
    setViewState((prev) => ({
      ...prev,
      longitude: fit.longitude,
      latitude: fit.latitude,
      zoom: fit.zoom,
    }));
  }, []);

  const focusOn = useCallback((lng: number, lat: number, zoom: number, options: PanToOptions) => {
    announceMapTarget();
    stopFollowing();
    const { width, height } = sizeRef.current;
    const duration = options?.duration ?? 500;
    flightEndsRef.current = performance.now() + duration;
    setViewState((prev) => ({
      ...prev,
      ...centreForTarget(lng, lat, { ...prev, zoom }, width, height),
      zoom,
      transitionDuration: duration,
      transitionInterpolator: new FlyToInterpolator(),
      transitionEasing: easeInOutCubic,
    }));
  }, []);

  // ── Following a vehicle ─────────────────────────────────────────
  const following = useFollowing();
  useEffect(() => {
    if (following === null) return;
    let frame = 0;
    let from: Position | null = null;
    let last = performance.now();

    const locate = (): Position | null => {
      const drawn = vehicleStore.getDrawnPosition(following);
      return drawn ? [drawn[1], drawn[0]] : null;
    };

    const step = () => {
      frame = requestAnimationFrame(step);
      const now = performance.now();
      const elapsed = now - last;
      last = now;
      const { width, height } = sizeRef.current;
      const to = locate();
      if (!to || !width || !height) return;
      const before = from;
      from = to;
      // A zoom or a tilt goes first. What the vehicle drove meanwhile is made up
      // for afterwards.
      if (movingRef.current || now < flightEndsRef.current) return;
      // In this frame, with the vehicles that were moved in it. A frame later the
      // vehicle would twitch, by as much as it drives in one.
      flushSync(() =>
        setViewState((prev) => followCamera(prev, before, to, elapsed, width, height))
      );
    };

    // Unless a fly to the vehicle is what started it, the way there is one.
    const { width, height } = sizeRef.current;
    const at = locate();
    if (at && width && height && last >= flightEndsRef.current) {
      announceMapTarget();
      flightEndsRef.current = last + FOLLOW_FLY_MS;
      setViewState((prev) => ({
        ...prev,
        ...centreForTarget(at[0], at[1], prev, width, height),
        transitionDuration: FOLLOW_FLY_MS,
        transitionInterpolator: new FlyToInterpolator(),
        transitionEasing: easeInOutCubic,
      }));
    }
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [following]);

  const controls: DeckViewStateControls = {
    zoomIn,
    zoomOut,
    panTo,
    setZoom,
    getZoom,
    setBounds,
    focusOn,
    setPitch,
    getPitch,
    toggleTilt,
  };

  return { viewState, onViewStateChange, onInteractionStateChange, controls, fitted };
}
