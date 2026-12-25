/**
 * Every keyboard shortcut, as the shortcuts dialog lists them and the tooltips
 * print them. `press` is the `KeyboardEvent.key` the one dispatcher
 * (`useInteractionKeyboard`) answers to; a test holds the two together, so
 * this list cannot promise a key that does nothing. Entries without it are
 * answered elsewhere, or only inside a mode.
 */
export interface Shortcut {
  keys: string[];
  label: string;
  press?: string;
}

export interface ShortcutGroup {
  title: string;
  shortcuts: Shortcut[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "Simulation",
    shortcuts: [
      { keys: ["Space"], label: "Start or pause, also a replay", press: " " },
      { keys: ["["], label: "Slower tempo", press: "[" },
      { keys: ["]"], label: "Faster tempo", press: "]" },
      { keys: ["R"], label: "Start or stop recording", press: "r" },
      { keys: ["Shift", "R"], label: "Reset the run", press: "R" },
    ],
  },
  {
    title: "Find",
    shortcuts: [
      { keys: ["/"], label: "Search the map", press: "/" },
      { keys: ["⌘ or Ctrl", "K"], label: "Search everything, with actions" },
      { keys: ["?"], label: "Show this list", press: "?" },
    ],
  },
  {
    title: "Map tools",
    shortcuts: [
      { keys: ["D"], label: "Dispatch vehicles", press: "d" },
      { keys: ["J"], label: "Place a job", press: "j" },
      { keys: ["G"], label: "Draw a geofence", press: "g" },
      { keys: ["H"], label: "Draw a heat zone", press: "h" },
      { keys: ["Enter"], label: "Confirm the active tool" },
      {
        keys: ["Esc"],
        label: "Leave the tool, then the selection, then the panel",
        press: "Escape",
      },
    ],
  },
  {
    title: "Camera",
    shortcuts: [
      { keys: ["+"], label: "Zoom in", press: "+" },
      { keys: ["-"], label: "Zoom out", press: "-" },
      { keys: ["0"], label: "Fit the network", press: "0" },
      { keys: ["T"], label: "Tilt", press: "t" },
      { keys: ["F"], label: "Follow the selected vehicle", press: "f" },
    ],
  },
];
