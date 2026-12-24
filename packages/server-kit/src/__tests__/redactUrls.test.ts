import { describe, it, expect } from "vitest";
import { Writable } from "node:stream";
import pino from "pino";
import { redactUrlSecrets } from "../redactUrls";
import { createLogScrubHook } from "../logger";
import { HttpTimeoutError } from "../httpClient";

describe("redactUrlSecrets", () => {
  it("removes userinfo from every URL in a text", () => {
    expect(redactUrlSecrets("tried redis://user:pw@h1:6379/0 then postgresql://:pw2@h2/db")).toBe(
      "tried redis://••••••@h1:6379/0 then postgresql://••••••@h2/db"
    );
  });

  it("removes secret query parameters and keeps the others", () => {
    expect(redactUrlSecrets("https://h/x?limit=5&api_key=abc&access_token=def#f")).toBe(
      "https://h/x?limit=5&api_key=••••••&access_token=••••••#f"
    );
  });

  it("leaves ordinary URLs, paths with @ and plain text alone", () => {
    for (const text of ["https://host:8080/@scope/pkg?page=2", "mail me@example.com", ""]) {
      expect(redactUrlSecrets(text)).toBe(text);
    }
  });

  it("takes time proportional to the input, without backtracking blow-ups", () => {
    const input = (n: number) => `://${"a".repeat(n)}?${"key".repeat(n)}=`;
    const small = input(1_000);
    const large = input(10_000);
    // CPU time, and the best of several tries, so a busy machine does not count.
    const cost = (run: () => void): number => {
      let best = Infinity;
      for (let i = 0; i < 7; i++) {
        const start = process.cpuUsage();
        run();
        const { user, system } = process.cpuUsage(start);
        best = Math.min(best, user + system);
      }
      return best;
    };
    const tenSmall = cost(() => {
      for (let i = 0; i < 10; i++) redactUrlSecrets(small);
    });
    const oneLarge = cost(() => redactUrlSecrets(large));
    // The same number of characters: about equal when the scan is linear, about
    // ten times the cost when it is quadratic.
    expect(oneLarge / Math.max(tenSmall, 1)).toBeLessThan(4);
  });
});

describe("log scrubbing", () => {
  function capture(scrub?: (line: string) => string) {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(chunk.toString());
        cb();
      },
    });
    return { logger: pino({ hooks: { streamWrite: createLogScrubHook(scrub) } }, stream), lines };
  }

  it("cleans URLs in messages, fields and error stacks", () => {
    const { logger, lines } = capture();
    const err = new Error("connect failed: redis://user:hunter22@cache:6379");
    logger.error({ err, url: "https://u:hunter22@api.example/x" }, "at https://u:hunter22@h/");
    expect(lines.join("")).not.toContain("hunter22");
    expect(JSON.parse(lines[0]).err.message).toBe("connect failed: redis://••••••@cache:6379");
  });

  it("applies the caller's scrubber too", () => {
    const { logger, lines } = capture((line) => line.replaceAll("literal-secret", "x"));
    logger.info("header literal-secret");
    expect(JSON.parse(lines[0]).msg).toBe("header x");
  });
});

describe("HttpTimeoutError", () => {
  it("does not repeat URL credentials", () => {
    const err = new HttpTimeoutError("https://user:hunter22@slow.example/path", 50);
    expect(err.message).toBe("Request to https://••••••@slow.example/path timed out after 50ms");
  });
});
