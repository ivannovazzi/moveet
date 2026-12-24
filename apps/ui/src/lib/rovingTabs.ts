/**
 * Keyboard for a `role="tablist"`: one tab stop, arrows and Home/End inside.
 *
 * Moving focus does not select. Some of this app's tabs start a map mode or a
 * request when chosen, and walking past one should do neither; Enter and Space
 * choose, as they would on any button.
 */
export function onTabListKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const at = tabs.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  const target = {
    ArrowRight: (at + 1) % tabs.length,
    ArrowLeft: (at - 1 + tabs.length) % tabs.length,
    Home: 0,
    End: tabs.length - 1,
  }[event.key];
  if (target === undefined) return;
  event.preventDefault();
  tabs[target].focus();
}

/** `tabIndex` for one tab: only the selected one is a stop. */
export const tabStop = (selected: boolean) => (selected ? 0 : -1);
