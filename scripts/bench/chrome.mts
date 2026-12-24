/**
 * Minimal Chrome DevTools Protocol driver for the map benchmark.
 *
 * Speaks CDP over `ws` (already a simulator dependency) instead of pulling in
 * a browser-automation package for four commands.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

export interface TraceEvent {
  name: string;
  cat: string;
  ph: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  args?: Record<string, unknown>;
}

type Listener = (params: Record<string, unknown>) => void;

export class Chrome {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  private readonly listeners = new Map<string, Set<Listener>>();
  private sessionId: string | undefined;

  private constructor(
    private readonly process: ChildProcess,
    private readonly socket: WebSocket,
    private readonly profileDir: string
  ) {
    socket.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as {
        id?: number;
        result?: Record<string, unknown>;
        error?: { message: string };
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.id !== undefined) {
        const waiter = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) waiter?.reject(new Error(msg.error.message));
        else waiter?.resolve(msg.result ?? {});
      } else if (msg.method) {
        for (const listener of this.listeners.get(msg.method) ?? []) listener(msg.params ?? {});
      }
    });
  }

  static async launch(width: number, height: number): Promise<Chrome> {
    const binary = CANDIDATES.find((path) => path && existsSync(path));
    if (!binary) throw new Error("Chrome not found: set CHROME_PATH");
    const profileDir = mkdtempSync(join(tmpdir(), "moveet-bench-"));
    const child = spawn(
      binary,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profileDir}`,
        `--window-size=${width},${height}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--enable-gpu",
        "--ignore-gpu-blocklist",
        ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
        "about:blank",
      ],
      { stdio: "ignore" }
    );
    const portFile = join(profileDir, "DevToolsActivePort");
    for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
    await sleep(100);
    const [port, path] = readFileSync(portFile, "utf8").trim().split("\n");
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { maxPayload: 1 << 30 });
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const chrome = new Chrome(child, socket, profileDir);
    const { targetInfos } = (await chrome.send("Target.getTargets")) as {
      targetInfos: { targetId: string; type: string }[];
    };
    const page = targetInfos.find((t) => t.type === "page");
    if (!page) throw new Error("Chrome started without a page");
    const attached = await chrome.send("Target.attachToTarget", {
      targetId: page.targetId,
      flatten: true,
    });
    chrome.sessionId = attached.sessionId as string;
    await chrome.send("Page.enable");
    await chrome.send("Runtime.enable");
    await chrome.send("Performance.enable");
    return chrome;
  }

  send(method: string, params: object = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, sessionId: this.sessionId }));
    });
  }

  on(method: string, listener: Listener): () => void {
    const set = this.listeners.get(method) ?? new Set();
    set.add(listener);
    this.listeners.set(method, set);
    return () => set.delete(listener);
  }

  async evaluate<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = (await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as {
      result: { value: T };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    };
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }
    return result.value;
  }

  async waitFor(expression: string, timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.evaluate<boolean>(`Boolean(${expression})`)) return;
      await sleep(200);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }

  async trace(durationMs: number): Promise<TraceEvent[]> {
    const events: TraceEvent[] = [];
    const off = this.on("Tracing.dataCollected", (p) => {
      for (const event of p.value as TraceEvent[]) events.push(event);
    });
    const done = new Promise<void>((resolve) => {
      const stop = this.on("Tracing.tracingComplete", () => {
        stop();
        resolve();
      });
    });
    await this.send("Tracing.start", {
      transferMode: "ReportEvents",
      traceConfig: {
        includedCategories: [
          "devtools.timeline",
          "disabled-by-default-devtools.timeline",
          "v8",
          "__metadata",
        ],
        excludedCategories: ["*"],
      },
    });
    await sleep(durationMs);
    await this.send("Tracing.end");
    await done;
    off();
    return events;
  }

  async heapUsed(): Promise<number> {
    const { metrics } = (await this.send("Performance.getMetrics")) as {
      metrics: { name: string; value: number }[];
    };
    return metrics.find((m) => m.name === "JSHeapUsedSize")?.value ?? 0;
  }

  async screenshot(): Promise<Buffer> {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    return Buffer.from(data as string, "base64");
  }

  async close(): Promise<void> {
    const exited = new Promise((resolve) => this.process.once("exit", resolve));
    this.socket.close();
    this.process.kill();
    await Promise.race([exited, sleep(5000)]);
    rmSync(this.profileDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
