import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { defaultTab, sectionHasTab, type DockSectionId, type DockTabId } from "@/Dock/dockSections";

/**
 * What the dock row is showing.
 *
 * `expanded` is the section that has turned itself into a dock; `tab` is the
 * button selected inside it, which is also the panel that is open. There is no
 * separate "panel open" flag: a section is expanded or it is a pill, and an
 * expanded section always has exactly one tab selected. That is what makes the
 * row deterministic — no state where the bar is expanded but showing nothing,
 * and no state where a panel floats over a collapsed pill.
 *
 * Tempo is deliberately not a section: its button lives in the main dock and
 * anchors its own panel there, because tempo is a clock control rather than a
 * place to go.
 */
export interface DockNavigation {
  /** The section currently expanded into a dock, or `null`. */
  expanded: DockSectionId | null;
  /** The selected tab of the expanded section, or `null` when collapsed. */
  tab: DockTabId | null;
  /** True while the Tempo details panel is open (main dock, not a section). */
  tempoOpen: boolean;
  /** True while the deck's "New" mode launcher menu is open. */
  launcherOpen: boolean;

  /** Expand `section`, optionally jumping straight to one of its tabs. */
  open: (section: DockSectionId, tab?: DockTabId) => void;
  /** Collapse whichever section is expanded. */
  close: () => void;
  /** Close the Tempo details panel. */
  closeTempo: () => void;
  /** Close one surface: what floats over the map first, then the section. */
  dismissTop: () => void;
  /** Expand `section` if it isn't the expanded one; collapse it if it is. */
  toggle: (section: DockSectionId) => void;
  /** Select a tab within the expanded section. */
  selectTab: (tab: DockTabId) => void;
  /** Open/close the main dock's Tempo details panel. */
  toggleTempo: () => void;
  /** Open/close the deck's mode launcher. Opening it closes Tempo. */
  setLauncherOpen: (open: boolean) => void;
  /** Toggle the launcher from its own key. */
  toggleLauncher: () => void;

  isExpanded: (section: DockSectionId) => boolean;
  /** True when any panel surface is open — Escape's lowest-priority target. */
  panelOpen: boolean;
}

/**
 * Which section the console was showing when the tab was last closed.
 *
 * The console is a docked surface, not a popover, so it comes back the way it
 * was left — the same reason its width is remembered (see `useConsoleSize`).
 * The *tab* within the section is deliberately not persisted: it is remembered
 * for the session, but a new session should land on the section's first view
 * rather than on whatever was open when the browser was closed.
 */
const SECTION_KEY = "moveet.console.section";

const SECTION_IDS: DockSectionId[] = ["fleet", "monitor", "session", "settings"];

function readStoredSection(): DockSectionId | null {
  try {
    const raw = window.localStorage.getItem(SECTION_KEY);
    return SECTION_IDS.find((id) => id === raw) ?? null;
  } catch {
    return null;
  }
}

function writeStoredSection(section: DockSectionId | null): void {
  try {
    if (section) window.localStorage.setItem(SECTION_KEY, section);
    else window.localStorage.removeItem(SECTION_KEY);
  } catch {
    // A preference that cannot be saved is not worth failing a click over.
  }
}

/**
 * `dispatching` lights Fleet's Dispatch tab for as long as a dispatch is being
 * made, wherever it was started. That tab is never the remembered one: it has
 * nothing to show without a dispatch, and Fleet goes back to the view before it.
 */
export function useDockNavigation({
  dispatching = false,
}: {
  dispatching?: boolean;
} = {}): DockNavigation {
  const [expanded, setExpanded] = useState<DockSectionId | null>(readStoredSection);
  const [tempoOpen, setTempoOpen] = useState(false);
  const [launcherOpen, setLauncher] = useState(false);
  // Remembered per section so coming back to Monitor lands where you left it.
  // The section's *shape* never varies; only which of its fixed buttons is lit.
  const [lastTab, setLastTab] = useState<Partial<Record<DockSectionId, DockTabId>>>({});

  // The console takes space beside the map and Tempo floats over the map, so
  // the two have nothing to fight over: reading a panel while changing the
  // speed is the point of having both. The launcher is a menu, and a menu goes
  // when the operator turns to something else.
  const open = useCallback((section: DockSectionId, tab?: DockTabId) => {
    setLauncher(false);
    setExpanded(section);
    if (tab && tab !== "dispatch" && sectionHasTab(section, tab)) {
      setLastTab((prev) => ({ ...prev, [section]: tab }));
    }
  }, []);

  const close = useCallback(() => {
    setExpanded(null);
    setLauncher(false);
  }, []);

  const closeTempo = useCallback(() => setTempoOpen(false), []);

  const toggle = useCallback((section: DockSectionId) => {
    setLauncher(false);
    setExpanded((current) => (current === section ? null : section));
  }, []);

  // Read through refs rather than nesting a setState inside another updater —
  // under StrictMode an updater runs twice, so a side effect in one fires twice.
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const tempoRef = useRef(tempoOpen);
  tempoRef.current = tempoOpen;
  const launcherRef = useRef(launcherOpen);
  launcherRef.current = launcherOpen;

  const selectTab = useCallback((tab: DockTabId) => {
    const section = expandedRef.current;
    if (!section || tab === "dispatch" || !sectionHasTab(section, tab)) return;
    setLastTab((prev) => ({ ...prev, [section]: tab }));
  }, []);

  const toggleTempo = useCallback(() => {
    const opening = !tempoRef.current;
    // Tempo and the launcher open over the same few pixels above the deck.
    if (opening) setLauncher(false);
    setTempoOpen(opening);
  }, []);

  const dismissTop = useCallback(() => {
    if (tempoRef.current || launcherRef.current) {
      setTempoOpen(false);
      setLauncher(false);
      return;
    }
    setExpanded(null);
  }, []);

  const setLauncherOpen = useCallback((next: boolean) => {
    if (next) setTempoOpen(false);
    setLauncher(next);
  }, []);

  const toggleLauncher = useCallback(() => {
    setLauncherOpen(!launcherRef.current);
  }, [setLauncherOpen]);

  useEffect(() => {
    writeStoredSection(expanded);
  }, [expanded]);

  const isExpanded = useCallback((section: DockSectionId) => expanded === section, [expanded]);

  const remembered = expanded ? (lastTab[expanded] ?? defaultTab(expanded)) : null;
  const tab = expanded === "fleet" && dispatching ? "dispatch" : remembered;

  return useMemo(
    () => ({
      expanded,
      tab,
      tempoOpen,
      launcherOpen,
      open,
      close,
      closeTempo,
      dismissTop,
      toggle,
      selectTab,
      toggleTempo,
      setLauncherOpen,
      toggleLauncher,
      isExpanded,
      panelOpen: expanded !== null || tempoOpen || launcherOpen,
    }),
    [
      expanded,
      tab,
      tempoOpen,
      launcherOpen,
      open,
      close,
      closeTempo,
      dismissTop,
      toggle,
      selectTab,
      toggleTempo,
      setLauncherOpen,
      toggleLauncher,
      isExpanded,
    ]
  );
}
