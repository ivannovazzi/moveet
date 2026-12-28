# Moveet UI

A React/TypeScript dashboard for the [Moveet](../simulator/) vehicle simulator. It renders a real-time, GPU-accelerated map of vehicle positions, routes, traffic, heat zones, incidents, geofences, and points of interest over the road network using deck.gl 9 (WebGL) — no Leaflet or Mapbox.

## Features

- **Real-time vehicle tracking** via WebSocket with exponential-backoff reconnection
- **WebGL map renderer** built on deck.gl 9 + luma.gl (`IconLayer`, `PathLayer`, `ScatterplotLayer`, `PolygonLayer`) over a `MapView` / `WebMercatorViewport`
- **Smooth vehicle animation** — a `requestAnimationFrame` hot path interpolates positions/headings between WebSocket ticks
- **Route visualization** with direction paths, multi-stop waypoints, and ETAs
- **Traffic on the roads** per direction (free, slow, heavy, jammed, closed), **heat zones**, and a **heatmap** of where traffic built up over the last ten minutes
- **Incidents, geofences (draw + alerts), POIs, speed-limit signs, breadcrumb trails**
- **Jobs** with load, time windows and service time, assigned by a built-in strategy or, when the simulator has one configured, an external dispatcher
- **One clock**: arrivals, alerts, events and live charts read in simulated time. Stored analytics history and device reports are in real time, and say so
- **Dispatch flow** — multi-select vehicles, set waypoints on the map, batch-dispatch with per-vehicle results
- **Record & replay** with scrubbing and speed control
- **Test lab** (Session console): play a scenario live, or in the background from a seed so that the result repeats, with the dispatch strategy and fleet size of your choice, see each assertion pass or fail, save a recording as a scenario, compare two finished runs, and edit scenarios on a timeline with coordinates picked from the map
- **Search** with typeahead over roads and POIs
- **Cursor-anchored map context menu** (right-click) with collision-aware positioning, keyboard nav, and typeahead, built on the Radix `DropdownMenu` primitive
- **Toast notifications** (sonner) on key async actions
- **Polished surface treatment** — refined easing, a layered shadow scale with built-in edge highlights, soft surface gradients, and curated entrance animations, all behind the reduced-motion guard

## Tech Stack

- **React 19**, **TypeScript**, **Vite 8**
- **deck.gl 9** (`@deck.gl/core|layers|react|aggregation-layers|extensions`) + **luma.gl 9** (`@luma.gl/core|webgl`, WebGL2 adapter) for all map rendering
- **Tailwind CSS v4** (`@tailwindcss/vite`) with an oklch design-token `@theme` (dark-only)
- **shadcn/ui** primitives (Radix-based) with the `cn()` class-merge helper (`clsx` + `tailwind-merge`)
- **lucide-react** icons, **cmdk** command palette, **sonner** toasts
- **Vitest** + **@testing-library/react** + **jsdom** for tests

## Getting Started

### Prerequisites

- Node.js (LTS recommended) and npm
- The [simulator](../simulator/) running on port 5010

### Install & run

```bash
npm install
npm run dev      # Vite dev server on http://localhost:5012 with HMR
```

### Environment

| Variable       | Default                 | Description                 |
| -------------- | ----------------------- | --------------------------- |
| `VITE_API_URL` | `http://localhost:5010` | Simulator REST API base URL |
| `VITE_WS_URL`  | `ws://localhost:5010`   | Simulator WebSocket URL     |
| `VITE_ADAPTER_URL` | `http://localhost:5011` | Adapter REST API base URL |
| `VITE_API_TOKEN` | _(empty)_ | Simulator API token, when the simulator sets `API_TOKEN` |
| `VITE_ADAPTER_API_TOKEN` | _(empty)_ | Adapter API token, when the adapter sets `API_TOKEN` |

Tokens are baked into the bundle at build time, so anyone who can load the UI can read them. When the UI is not served from one of the simulator's default origins, add its origin to `CORS_ORIGINS` on the simulator and the adapter.

## Available Commands

| Command                           | Description                                          |
| --------------------------------- | ---------------------------------------------------- |
| `npm run dev`                     | Vite dev server with HMR                             |
| `npm run build`                   | Type-check (`tsc -b`) and produce a production build |
| `npm run type-check`              | Type-check only (`tsc -b --noEmit`)                  |
| `npm test`                        | Run tests once (Vitest)                              |
| `npm run test:watch`              | Run tests in watch mode                              |
| `npm run test:coverage`           | Run tests with v8 coverage                           |

Linting and formatting are handled repo-wide by **Biome**; run `npm run lint` / `npm run format` from the monorepo root (there are no per-app lint/format scripts).

## Architecture Overview

```
Simulator REST + WebSocket (port 5010)
    │
SimulationService (src/utils/client.ts) — singleton HttpClient + WebSocketClient,
    composed from per-domain segment classes in src/utils/client/
    │
    ├── vehicleStore (src/hooks/vehicleStore.ts) — external store; WS vehicle
    │     ticks land here directly (no React) and the deck.gl layer reads it
    │     on every RAF frame
    │
    └── DataProvider (src/data/) — React Context, split per domain
          (options, roads, pois, directions, heatzones, network, dataReady)
    │
App.tsx — layout, WS lifecycle, vehicle filters/selection, dispatch/geofence/…
    │
    ├── Dock (src/Dock/) — the bottom row: an action surface (new dispatch /
    │                      job / zone), the main dock (transport, tempo, and a
    │                      context slot that opens for an active mode, a replay
    │                      or a pending discard), and the sections dock whose
    │                      four keys unfold their own buttons and panel
    ├── Controls (src/Controls/) — the panel bodies (vehicles, fleets, jobs,
    │                              incidents, analytics, geofences, faults, …)
    ├── Map (src/Map/ + src/components/Map/) — deck.gl WebGL canvas + layers
    └── SearchBar / Zoom / legends / StatusLeds / SessionTimeline
```

### Dock anatomy

`Dock/dockSections.tsx` is the registry: each section (Fleet, Monitor, Session,
Settings) declares its buttons and its panel width, and nothing in it depends on
live data, so a section always unfolds to the same bar. Counts arrive separately
as badges on those fixed buttons. Every floating piece is a `DockSurface`. The sections open
in the console beside the map; Tempo is an `AnchoredPanel` over the button that
opened it, and the two can be open together. Health
lamps (`StatusLeds`) sit in the top-right corner rather than on the row, since
they are read and never pressed.

### Map modes

`InteractionMode` (`src/hooks/useInteractionMode.ts`) is the single answer to
"what does a click on the map mean right now": `browse`, `dispatch`,
`draw-geofence`, `place-job`, `draw-heatzone`, `edit-heatzone`. One descriptor
table (`src/Dock/modeDescriptors.tsx`) turns the active mode into the dock's
mode rail, the Escape/Enter routing, the launcher entries and the palette
actions, so those surfaces cannot describe the same mode differently. Entering a
mode goes through `useModeGuard`, which asks before discarding in-flight work
(an unfinished polygon, a dispatch selection, a half-placed job).

### Keyboard

Press `?` in the dashboard for this list. One dispatcher
(`useInteractionKeyboard` in `src/hooks/useInteractionMode.ts`) answers every key,
`src/lib/shortcuts.ts` is the list the dialog shows, and a test keeps the two in step.

| Key | Does |
| --- | --- |
| `Space` | Start or pause, also a replay |
| `[` `]` | Slower or faster tempo |
| `R` / `Shift+R` | Record / reset the run (asks first when there is a run to lose) |
| `/` / `Cmd+K` or `Ctrl+K` | Search the map / search everything, with actions |
| `D` `J` `G` `H` | Dispatch, place a job, draw a geofence, draw a heat zone |
| `Enter` / `Esc` | Confirm / leave the active tool, then the selection, then the panel |
| `+` `-` `0` `T` | Zoom in, zoom out, fit the network, tilt |

### Map system (deck.gl, no third-party map library)

`src/components/Map/components/DeckGLMap.tsx` is the WebGL canvas:

- A `MapView` with a controller; view state is managed by `useDeckViewState` (fit-to-bounds on first load, pan/zoom/`FlyToInterpolator`).
- A `WebMercatorViewport` is rebuilt from the view state and exposed through `useMapContext()` (`project`, `getZoom`, `getBoundingBox`, `viewport`/`viewState`).
- **Layers that change every frame** go through `useLayerPublisher(id)` instead, which hands them to deck.gl imperatively (`deck.setProps`) without a React render. The registry stays the single source: a React render composes its `layers` from it, so it never puts back an older frame.
- **Layer registry pattern**: feature components (`src/Map/**`) render `null` and register their deck.gl layers via `useRegisterLayers(id, layers)` (`src/components/Map/hooks/useDeckLayers.ts`). The manager batches register/unregister into one microtask-coalesced rebuild, sorts by a fixed z-order, and feeds a single `layers` array to `<DeckGL>`. Road layers are built directly in `DeckGLMap`.
- `DeckGLMap` is loaded lazily (`React.lazy` + `Suspense`) so the shell/controls paint before the deck.gl/luma.gl chunk is fetched and the GL context is created.

### Vehicle rendering hot path

Built for fleets of 10,000. A vehicle update creates no objects between the socket and the GPU, and React is not involved per frame:

1. `wsClient` offers the `moveet.vehicles.v1` WebSocket subprotocol, so vehicle batches arrive as binary frames (layout in `packages/shared-types/src/vehicleFrame.ts`). JSON batches still work and are what a replay sends. Frames are decoded on the main thread: the columns are views on the received buffer, which is faster than handing the buffer to a worker and back.
2. `vehicleStore` keeps one typed array per field, indexed by slot. Vehicle objects are only built for callers that ask for them. `useVehicles` refreshes React's list once a second, updating one object per vehicle in place, so memoize on the array and copy a vehicle before memoizing on it. Trails are recorded only while the breadcrumb layer is mounted.
3. `vehicleMotion` keeps a track per vehicle: the points it was reported at and the corners in between, each with the simulator's time for it. `playbackClock` runs a little over one update behind, so the way to the next point is known when it is drawn, and a late message does not show. Nothing is drawn ahead of what was reported. Tracks run where vehicles are drawn, in their lanes: the simulator reports positions on the middle of the road, and beside them how far off that each vehicle is (`laneOffset`). Everything but the map goes by the position.
4. `VehiclesLayer` runs a `requestAnimationFrame` loop: it looks up each vehicle on its track, `vehicleInstances` writes the visible vehicles into reused buffers, and `vehicleLayers` wraps those as binary attributes: dots below zoom 13 and top-down sprites above it, both in an `IconLayer` with a lazily built canvas atlas, and close in one `VehicleMeshLayer` per vehicle type. In a queue, `QueueFit` keeps enlarged vehicles from overlapping. Positions are uploaded every frame, colours and icons only when the visible set or a vehicle's looks change (`vehicleStyles`).

**Heatmap.** Vehicles leave heat where they drive, and more of it where they stand, so a jam glows and a flowing road stays dim. Heat fades with simulated time and is mostly gone after ten minutes. Vehicles without a job, parked or loading at a stop add none. The scale adapts to the fleet: only places well above the usual traffic get the bright end. A change of the fleet or type filters starts it over. While it is on, vehicles and free-flowing roads step back and Density does not switch on by itself.

**Density view.** The Density key cycles Auto, On and Off, and starts on Auto until the page is reloaded. On Auto the map switches to hexagons when vehicles pile up on screen: 1,000 or more in view, four or more to a spot the size of a sprite, below zoom 14.5. It switches back at zoom 15, under 800 in view or under three to a spot. On works from 200 vehicles below zoom 15; closer in, the key says to zoom out.

**Roads.** Drawn at a width in metres from their OSM class, `lanes` and `width`, with a minimum in pixels, so they stay visible zoomed out and hold their vehicles close in. From far out minor roads are drawn thin and faint. Lane markings and one-way arrows show close up, and tunnels are dimmer than bridges. Street names show from zoom 15, turned along the road and kept clear of each other by `src/lib/mapLabels.ts`.

**Ground.** Water, parks, woods, business areas and airfields lie under the roads, when the map has them (`src/Map/Land/`, `GET /land`). Their colours stay close to the plain ground, which is all that a map without this data has.

**Light.** One sun, which follows the simulated clock, lights vehicles and buildings (`src/components/Map/light.ts`). At night it is a dim, cool one, with lamps and windows lit.

**Traffic.** Colours show how each direction of a road runs compared with free flow, in four steps that also get wider as they get worse. Main roads always have a colour: trunk and primary roads at every zoom, secondary ones from 11.5, tertiary ones from 13. Smaller roads show from zoom 14, and only while they are slow. A closed road has red and white bands, like a barrier, from the junction before the closure to the one after it. The two directions part from zoom 14.25, each on its driving side. States come from `GET /traffic` and then the `traffic` WebSocket channel, which carries only the roads that changed. During a replay the roads have no colours, because a recording does not say how they ran.

**Traffic signals.** In the realistic traffic model. From zoom 12 each signal has a round marker at its junction, whose ring has the colour of the main road and gets shorter as its time runs out. Markers are thinned out where they are close together. Between zoom 15.25 and 15.75 live traffic lights in 3D take over, one per approach, facing those who wait. Their scale is that of the vehicles in the same view (`vehicleScale`), so a light is always a little taller than a car is long. `SignalMeshLayer` works out size, lean and fading from the camera on every draw. A light stands where the front of the first waiting vehicle is drawn, at the kerb and clear of every other road (`signalHeads.ts`). The lit lamp has a halo and also shows on the sides and the back of the housing. Seen from above a light lies on its back along the lane; it is upright from a pitch of 35 degrees. States come from `GET /traffic/signals` and then the `signals` WebSocket channel, which is subscribed only from zoom 15. The Signals key turns them off.

**What is subscribed.** `useSubscribeFilter` asks the simulator for the vehicles in the visible area and half a screen around it, and asks again before the view reaches the edge of that (`viewportCoverage`), also while the map keeps moving. The vehicles outside it arrive at a quarter of the rate, for the list, the counts and the inspector, and are not drawn. Hidden fleets and types are only left off the map: the simulator is not told.

To measure a change here, run `npm run bench:map` from the monorepo root: the built dashboard in headless Chrome with a synthetic fleet, frame times taken from the trace.

### Styling

- Tailwind v4 utilities + an oklch `@theme` palette in `src/index.css` (dark-only). A small motion scale (`duration-fast|normal|slow`) maps to `--transition-duration-*`; the 700 ms entrance animation is reserved for the one-time `[data-ready]` reveal.
- One type scale (`text-badge|micro|meta|label|body|title`, 10 to 15 px), two radii (`rounded-control`, `rounded-surface`), three neutral states (`bg-hover|press|selected`) and one focus ring (`focus-ring`, `focus-ring-inset`). Text is sentence case; figures use the interface font with `tabular-nums` (`mono` in `Dock/DockPanelKit.tsx`).
- Panels are built from two shared modules. `Controls/PanelPrimitives.tsx` has the toolbar with the one create button, and the empty, loading, error and progress states; `Dock/DockPanelKit.tsx` has the header, `LRow`, `Chip`, `Tag` and `SegTabs`. Rows run edge to edge, with their text on the 16 px gutter.
- Below 640 px (`usePhone`, the `phone:` variant) the console is a sheet that opens low and can be made tall, the layer keys fold behind one key (`Map/MapInstruments`), each legend is a line (the `legend-line:` variant, also for a low map), and a base rule gives every control 40 px. A control drawn smaller on purpose stretches its hit area with `after:`.
- Every length of time goes through `utils/duration.ts`: `formatDuration` (an estimate, "6 min"), `formatExactDuration` ("1 min 30 s"), `formatClock` ("5:46").
- A polish token layer in `src/index.css` adds refined easing curves (`--ease-*`), a layered shadow scale with a built-in edge highlight (`shadow-raised|elevated|floating|glow-accent`), whisper-soft surface gradient utilities (`surface-glass|raised|accent`), and curated entrance animations, all under a `prefers-reduced-motion` guard. Applied across panels, the icon rail, floating overlays, and the shadcn input primitives.
- The map's ground is CSS, not WebGL: deck.gl clears its canvas transparent, so the `map-backdrop` utility on the map surface paints it: a lifted field (`--color-map-ground|lift|edge`), a tiled inline-SVG graticule (32 px hairline grid + a crosshair every 160 px), and a vignette. All static paint, so panning costs nothing extra.
- `src/styles/tokens.css` holds the few domain color tokens read at runtime by canvas/deck.gl code that can't use Tailwind classes (POI category fills, `--color-vehicle-*`).
- Components compose classes with `cn()` (`src/lib/utils.ts`); shadcn/ui primitives live in `src/components/ui/`.

### Key hooks

- `useVehicles` — vehicle list state; throttled React snapshot of `vehicleStore`, text/visibility filtering. Selection/hover are scalar (`filters.selected`/`filters.hovered`), not folded into the array.
- `useDirections` — route data as `Map<vehicleId, DirectionState>` driven by WS messages
- `useNetwork`, `useRoads`, `usePois`, `useHeatzones`, `useTraffic`, `useIncidents`, `useFleets`, `useGeofenceManager`, `useAnalytics`, `useDispatchFlow`, `useRecording`, `useReplay`

### Communication

- `src/utils/httpClient.ts` — typed fetch wrapper returning `ApiResponse<T>` (never throws; returns `{ error }`)
- `src/utils/wsClient.ts`: WebSocket with exponential-backoff reconnection; text frames are JSON, binary frames are vehicle batches
- `src/utils/wsTypes.ts` — discriminated union of WS message types + runtime type guard
- `src/utils/client.ts` — `SimulationService` singleton that composes per-domain segment classes from `src/utils/client/` (`connection`, `simulation`, `fleets`, `geofences`, `incidents`, `recording`, `scenarios`, `telemetry`, `types`) and re-exposes their bound methods, so the public API is unchanged

Path alias: `@/` → `./src/` (configured in `vite.config.ts` and `tsconfig.app.json`).

## Trademarks

The product logos beside the sources and sinks (`src/Controls/Adapter/PluginIcon.tsx`) are trademarks of their owners and only show which products Moveet can talk to. Moveet is not endorsed by, supported by or affiliated with any of them.

Redis is a registered trademark of Redis Ltd. Any rights therein are reserved to Redis Ltd. NATS is a trademark of The Linux Foundation. GraphQL is a trademark of LF Projects, LLC. Redpanda is a trademark of Redpanda Data, Inc.

## License

MIT
