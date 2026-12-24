/** Longest wait for an idle moment; a busy map may never have one. */
const MAX_WAIT_MS = 3000;

/** Runs `task` when the browser has nothing better to do. Returns a cancel. */
export function whenIdle(task: () => void): () => void {
  // Safari has no `requestIdleCallback`.
  if (typeof requestIdleCallback === "undefined") {
    const timer = setTimeout(task, 1000);
    return () => clearTimeout(timer);
  }
  const handle = requestIdleCallback(task, { timeout: MAX_WAIT_MS });
  return () => cancelIdleCallback(handle);
}
