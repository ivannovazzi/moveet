import { memo, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import type { ReplayStatus, SimulationStatus, StartOptions } from "@/types";
import type { DockNavigation } from "@/hooks/useDockNavigation";
import type { InteractionModeKind } from "@/hooks/useInteractionMode";
import type { ModeGuard } from "@/hooks/useModeGuard";
import { useClock } from "@/hooks/useClock";
import { useReachedSpeed } from "@/hooks/useReachedSpeed";
import AnchoredPanel from "./AnchoredPanel";
import DockSurface from "./DockSurface";
import DockDeck, { dockActivity } from "./DockDeck";
import TempoPanel from "./TempoPanel";
import SectionRailView from "./SectionRail";
import { stepPreset } from "./tempoScale";
import { setTempoStep } from "./tempoStep";
import { useStackedRow } from "./useStackedRow";
import { PanelHeaderRow } from "./DockPanelKit";
import type { DockBadges } from "./dockSections";
import type { ModeDescriptor } from "./modeDescriptors";

// The clock ticks every second and is drawn in the deck only.
const SectionRail = memo(SectionRailView);

/**
 * The dock row: three columns across the map, bottom aligned.
 *
 * Equal side tracks put the deck's centre on the map's centre line, and the
 * sections wing sits hard against the right edge of its own half. The wing's
 * track never goes below its four keys, so as the map narrows (a wide deck, an
 * open console, a zoomed browser) the row gives way in this order, and the two
 * never overlap:
 *
 *   1. the deck leaves the centre line and moves left;
 *   2. the row takes two lines, the deck above and the section keys below it,
 *      still at the right edge (see `useStackedRow`);
 *   3. the deck wraps its own keys.
 *
 * The grid itself is click-through; only the surfaces take pointer events (see
 * `DockSurface`), so the empty map either side of the docks still pans.
 */
const ROW_CLASS = cn(
  // The shell grid's bottom row (see `ShellGrid`) gives it the 12px outer
  // margin and, more to the point, reserves its height — so everything in the
  // row above clears the dock without being told how tall it is.
  "pointer-events-none relative grid items-end gap-2",
  "grid-cols-[minmax(0,1fr)_auto_minmax(auto,1fr)]",
  "data-[stacked=true]:grid-cols-[minmax(0,1fr)] data-[stacked=true]:justify-items-center",
  "translate-y-3.5 opacity-0 transition-[opacity,translate] duration-700 ease-emphasized",
  "[[data-ready]_&]:translate-y-0 [[data-ready]_&]:opacity-100"
);

export interface DockProps {
  /**
   * Which section is expanded into its own dock and which of its buttons is
   * lit. Owned by `App.tsx` so the command palette drives the very same state
   * and the keyboard dispatcher can collapse the row on Escape.
   */
  navigation: DockNavigation;

  connected: boolean;
  status: SimulationStatus;
  options: StartOptions;
  isRecording: boolean;
  onStartRecording: () => Promise<void>;
  onStopRecording: () => Promise<unknown>;
  /** Resets the run, asking first when there is one to lose. */
  onReset: () => void;

  /**
   * The active map mode as words, tone and actions (null while browsing), plus
   * the guard that holds a mode switch when the current one is carrying work.
   */
  modeDescriptor: ModeDescriptor | null;
  guard: ModeGuard;
  onStartMode: (kind: InteractionModeKind) => void;

  replayStatus: ReplayStatus;
  onPauseReplay: () => Promise<void>;
  onResumeReplay: () => Promise<void>;
  onStopReplay: () => Promise<void>;
  onSeekReplay: (timestamp: number) => Promise<void>;
  onSetReplaySpeed: (speed: number) => Promise<void>;

  /**
   * Live counts for the section keys. Built by App (see `dockBadges`) so the
   * dock's rolled-up counts and the console's per-tab ones can never be two
   * different readings of the same data.
   */
  badges: DockBadges;

  className?: string;
}

/**
 * The dock row: two docks, and one rule that holds them apart.
 *
 *   deck     — the centre, on the viewport's centre line. Its contents are the
 *              current activity's keys and nothing else: watching the run, in a
 *              mode, replaying, or being asked to discard (see `DockDeck`). It is
 *              as wide as that key set needs and no wider.
 *   sections — right wing: Fleet / Monitor / Session / Settings keys; selecting
 *              one lights that key and opens its panel above. Pinned to the
 *              viewport's right edge, so no deck activity ever moves it.
 *
 * Health lamps are not here at all — they live in the top-right corner, where
 * nothing is pressed.
 *
 * Owns the shared `useClock` so the tempo readout and its panel cannot disagree.
 * Adapter state arrives from App, which shares it with the corner health lamps.
 */
export default function Dock({
  navigation,
  connected,
  status,
  options,
  isRecording,
  onStartRecording,
  onStopRecording,
  onReset,
  modeDescriptor,
  guard,
  onStartMode,
  replayStatus,
  onPauseReplay,
  onResumeReplay,
  onStopReplay,
  onSeekReplay,
  onSetReplaySpeed,
  badges,
  className,
}: DockProps) {
  const { tempoOpen, toggleTempo, closeTempo } = navigation;
  const { launcherOpen, setLauncherOpen } = navigation;
  const { clock, setSpeedMultiplier } = useClock();
  const reached = useReachedSpeed(clock, status.running);

  // The `[` and `]` keys. Through a ref: the clock ticks every second, and the
  // registration should not follow it.
  const speedRef = useRef(clock.speedMultiplier);
  speedRef.current = clock.speedMultiplier;
  const setSpeedRef = useRef(setSpeedMultiplier);
  setSpeedRef.current = setSpeedMultiplier;
  useEffect(() => {
    setTempoStep((direction) => {
      const next = stepPreset(speedRef.current, direction);
      if (next !== speedRef.current) void setSpeedRef.current(next);
    });
    return () => setTempoStep(null);
  }, []);

  // The deck is the tempo panel's positioning origin.
  const mainRef = useRef<HTMLDivElement>(null);
  const tempoBtnRef = useRef<HTMLButtonElement>(null);

  // Exposed on the surface as `data-activity` so what the dock is currently for
  // is inspectable from the DOM (and assertable in tests) without reading classes.
  const deckActivity = dockActivity({
    pendingDiscard: guard.pending !== null,
    replaying: replayStatus.mode === "replay",
    inMode: modeDescriptor !== null,
  });

  const rowRef = useRef<HTMLDivElement>(null);
  const wingRef = useRef<HTMLDivElement>(null);
  const stacked = useStackedRow(
    rowRef,
    mainRef,
    wingRef,
    `${deckActivity}:${modeDescriptor?.kind ?? ""}`
  );

  return (
    <div ref={rowRef} data-stacked={stacked} className={cn(ROW_CLASS, className)}>
      {/* The left column is deliberately empty: it is what keeps the deck's
          centre on the viewport's centre line while the right wing grows. */}
      {!stacked && <div aria-hidden />}

      {/* The tempo panel is a sibling of the bar rather than a child: the bar clips
          what leaves it (see `AnchoredPanel`). */}
      <div className="relative flex min-w-0 max-w-full phone:w-full">
        <DockSurface
          ref={mainRef}
          data-dock="deck"
          data-activity={deckActivity}
          // Sized to the key set it is holding, and centred, so the bar is
          // exactly as wide as the work at hand: two keys while drawing a heat
          // zone, the run's five while watching it. What stays put is the dock's
          // centre — the eye finds it in the same place in every activity. On a
          // phone it is one of two rows, both from edge to edge.
          className="relative phone:w-full min-w-0 max-w-full shrink items-center overflow-hidden"
        >
          <DockDeck
            connected={connected}
            running={status.running}
            options={options}
            isRecording={isRecording}
            onStartRecording={onStartRecording}
            onStopRecording={onStopRecording}
            onReset={onReset}
            launcherOpen={launcherOpen}
            onLauncherOpenChange={setLauncherOpen}
            clock={clock}
            reached={reached}
            tempoOpen={tempoOpen}
            onToggleTempo={toggleTempo}
            tempoButtonRef={tempoBtnRef}
            modeDescriptor={modeDescriptor}
            guard={guard}
            onStartMode={onStartMode}
            replayStatus={replayStatus}
            onPauseReplay={onPauseReplay}
            onResumeReplay={onResumeReplay}
            onStopReplay={onStopReplay}
            onSeekReplay={onSeekReplay}
            onSetReplaySpeed={onSetReplaySpeed}
          />
        </DockSurface>

        <AnchoredPanel
          open={tempoOpen}
          id="dock-tempo-panel"
          aria-label="Tempo"
          header={<PanelHeaderRow title="Tempo" onClose={closeTempo} closeLabel="Close Tempo" />}
          anchorRef={tempoBtnRef}
          originRef={mainRef}
          width="w-[340px]"
          positionKey="tempo"
          onClose={closeTempo}
        >
          <TempoPanel clock={clock} reached={reached} onSetMultiplier={setSpeedMultiplier} />
        </AnchoredPanel>
      </div>

      {/* Right wing, pinned to the viewport's right edge (the row is inset by
          8px either side). It is deliberately NOT packed against the deck: a
          wing that starts where the deck ends slides left and right by 100px
          every time the deck changes activity — dispatch's rail is wider than
          the live run's keys, the guard prompt is wider again — and the four
          section keys are exactly the targets that must never move. The deck
          keeps the centre line; the wing keeps the right edge; neither can
          push the other. */}
      <div data-dock-wing="sections" className="flex w-full justify-end">
        <div ref={wingRef} className="flex phone:w-full">
          <SectionRail navigation={navigation} badges={badges} />
        </div>
      </div>
    </div>
  );
}
