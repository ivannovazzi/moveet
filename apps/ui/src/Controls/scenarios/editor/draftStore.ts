import { useSyncExternalStore } from "react";
import { setIn, type Path } from "@/lib/scenarioSchema";
import type { ScenarioDocument } from "@/types";

/**
 * The scenario being edited. Kept outside the panel, like the map library, so
 * that a draft survives a switch of console tab, a map pick that arrives while
 * the panel is closed, and a look at the run it was just used for.
 */

export type ItemList = "events" | "assertions";

export interface Draft {
  doc: ScenarioDocument;
  /** The library file it came from or was last saved as. */
  fileName: string | null;
  /** The document as opened or last saved, to tell whether it changed. */
  saved: string;
}

export interface DraftState {
  draft: Draft | null;
  /** Whether the editor shows. A hidden draft is kept. */
  open: boolean;
  /** The event or assertion whose form is open. */
  selected: { list: ItemList; index: number } | null;
}

const EMPTY: DraftState = { draft: null, open: false, selected: null };

let state: DraftState = EMPTY;
const listeners = new Set<() => void>();

function set(next: DraftState): void {
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getDraftState = () => state;

export function useDraft(): DraftState {
  return useSyncExternalStore(subscribe, getDraftState, getDraftState);
}

export function isDirty(draft: Draft | null): boolean {
  return draft !== null && JSON.stringify(draft.doc) !== draft.saved;
}

function change(update: (doc: ScenarioDocument) => ScenarioDocument): void {
  if (!state.draft) return;
  const doc = update(state.draft.doc);
  if (doc !== state.draft.doc) set({ ...state, draft: { ...state.draft, doc } });
}

const NEW_SCENARIO: ScenarioDocument = {
  name: "New scenario",
  duration: 300,
  events: [],
  assertions: [],
};

export function openDraft(doc: ScenarioDocument = NEW_SCENARIO, fileName: string | null = null) {
  set({ draft: { doc, fileName, saved: JSON.stringify(doc) }, open: true, selected: null });
}

export const showDraft = () => set({ ...state, open: state.draft !== null });
export const hideDraft = () => set({ ...state, open: false });
export const discardDraft = () => set(EMPTY);

export function draftSaved(fileName: string, doc: ScenarioDocument): void {
  if (state.draft)
    set({ ...state, draft: { ...state.draft, fileName, saved: JSON.stringify(doc) } });
}

export const select = (selected: DraftState["selected"]) => set({ ...state, selected });

export const setAt = (path: Path, value: unknown) => change((doc) => setIn(doc, path, value));

type Item =
  | ScenarioDocument["events"][number]
  | NonNullable<ScenarioDocument["assertions"]>[number];

/** Adds an event or assertion and opens its form. */
export function addItem(list: ItemList, item: Item): void {
  const index = state.draft?.doc[list]?.length ?? 0;
  change((doc) => ({ ...doc, [list]: [...(doc[list] ?? []), item] }));
  select({ list, index });
}

export function removeItem(list: ItemList, index: number): void {
  change((doc) => ({ ...doc, [list]: (doc[list] ?? []).filter((_, i) => i !== index) }));
  select(null);
}
