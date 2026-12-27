/** No answer came in time, and the request was aborted. */
export class RequestTimeoutError extends Error {
  /** @param unconfirmed The request was to change something, and may have done so. */
  constructor(readonly unconfirmed: boolean) {
    super(`request timed out${unconfirmed ? "; it may still have been carried out" : ""}`);
    this.name = "RequestTimeoutError";
  }
}

/**
 * The one way out to a server: `fetch` and `read`, which takes what it needs
 * from the answer, together within `timeout` ms. Past that the request is
 * aborted and a `RequestTimeoutError` thrown. It is never sent again from here:
 * a change may have been made although nobody said so.
 */
export async function request<T>(
  url: string,
  init: RequestInit | undefined,
  timeout: number,
  read: (res: Response) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeout);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, controller.signal])
    : controller.signal;
  try {
    return await read(await fetch(url, { ...init, signal }));
  } catch (err) {
    if (timedOut) throw new RequestTimeoutError((init?.method ?? "GET") !== "GET");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The message to surface for a rejected request.
 *
 * The simulator answers a rejected request with `{ error, details? }` — the part
 * an operator can act on ("pickup is outside the road network bounds"). A bare
 * `POST /jobs failed with status 400` tells them nothing, so prefer the body and
 * keep the status line only as the fallback for an absent or unparseable one.
 */
export async function readErrorMessage(
  res: { status: number; json?: () => Promise<unknown> },
  label: string
): Promise<string> {
  const fallback = `${label} failed with status ${res.status}`;
  try {
    const body = (await res.json?.()) as { error?: unknown; details?: unknown } | undefined;
    if (!body || typeof body !== "object") return fallback;
    const base = typeof body.error === "string" ? body.error : undefined;
    const details = Array.isArray(body.details)
      ? body.details.filter((d): d is string => typeof d === "string").join("; ")
      : undefined;
    if (base && details) return `${base}: ${details}`;
    return base ?? fallback;
  } catch {
    // A non-JSON error body is no worse than no body — fall back to the status.
    return fallback;
  }
}

/** What a request that got no usable answer comes back as. */
export function describeError(err: unknown, label: string): { error: string; unconfirmed?: true } {
  if (err instanceof RequestTimeoutError) {
    const error = `${label}: ${err.message}`;
    return err.unconfirmed ? { error, unconfirmed: true } : { error };
  }
  return { error: err instanceof Error ? err.message : String(err) };
}

/** `prefix`, which says what failed, and why. Without it when it may have worked after all. */
export function failureText(
  prefix: string,
  { error, unconfirmed }: { error?: string; unconfirmed?: boolean }
): string {
  return unconfirmed && error ? error : `${prefix}${error}`;
}
