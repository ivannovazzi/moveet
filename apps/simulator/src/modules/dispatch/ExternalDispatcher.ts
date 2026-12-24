import { z } from "zod";
import { dispatchAnswerSchema, type DispatchAnswer, type DispatchSnapshot } from "./protocol";

/** What went wrong with a request to the dispatcher. */
export type DispatchFailureKind =
  | "timeout"
  | "unreachable"
  | "http_error"
  | "redirect"
  | "invalid_answer";

/**
 * A request that brought no usable answer. The message ends up in logs, job rows
 * and reports, so it never has the URL (which can hold a secret) or the token.
 */
export class DispatchError extends Error {
  constructor(
    readonly kind: DispatchFailureKind,
    message: string
  ) {
    super(message);
    this.name = "DispatchError";
  }
}

export interface ExternalDispatcherOptions {
  url: string;
  /** Sent as a bearer token when not empty. */
  token?: string;
  timeoutMs: number;
}

/** Largest answer read, in bytes. */
const MAX_ANSWER_BYTES = 8 * 1024 * 1024;

/** Longest validation message kept. */
const MAX_DETAIL_CHARS = 400;

/**
 * Asks the operator's dispatcher over HTTP.
 *
 * One attempt per question: a retry would answer a question about a past the
 * simulation has left, and the next round asks again anyway. Redirects are
 * refused, not followed, so the snapshot and the token only ever go to the host
 * the operator configured.
 */
export class ExternalDispatcher {
  constructor(private readonly options: ExternalDispatcherOptions) {}

  /** @throws {DispatchError} */
  async ask(snapshot: DispatchSnapshot, signal?: AbortSignal): Promise<DispatchAnswer> {
    const { url, token, timeoutMs } = this.options;
    const timeout = AbortSignal.timeout(timeoutMs);
    let text: string;
    try {
      const response = await fetch(url, {
        method: "POST",
        redirect: "manual",
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": "moveet-dispatch/1",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(snapshot),
      });
      if (response.status >= 300) {
        void response.body?.cancel().catch(() => undefined);
        if (response.status < 400) {
          throw new DispatchError("redirect", "The dispatcher answered with a redirect");
        }
        throw new DispatchError("http_error", `The dispatcher answered HTTP ${response.status}`);
      }
      text = await readBody(response);
    } catch (error) {
      if (error instanceof DispatchError) throw error;
      if (timeout.aborted) {
        throw new DispatchError("timeout", `The dispatcher took longer than ${timeoutMs} ms`);
      }
      const code = (error as { cause?: { code?: unknown } }).cause?.code;
      const detail = typeof code === "string" ? ` (${code})` : "";
      throw new DispatchError("unreachable", `The dispatcher could not be reached${detail}`);
    }
    return parseAnswer(text);
  }
}

async function readBody(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      throw new DispatchError("invalid_answer", "The dispatcher's answer is too large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseAnswer(text: string): DispatchAnswer {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new DispatchError("invalid_answer", "The dispatcher's answer is not JSON");
  }
  const parsed = dispatchAnswerSchema.safeParse(json);
  if (parsed.success) return parsed.data;
  const detail = z.prettifyError(parsed.error).replace(/\s+/g, " ").slice(0, MAX_DETAIL_CHARS);
  throw new DispatchError("invalid_answer", `The dispatcher's answer is invalid: ${detail}`);
}
