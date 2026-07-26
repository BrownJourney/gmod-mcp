import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { logInfo, readLog, waitForLine } from "../src/console-log.js";

let dir: string;
let log: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gmodlog-"));
  log = path.join(dir, "console.log");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("logInfo", () => {
  it("reports a missing file", () => {
    expect(logInfo(log).exists).toBe(false);
  });

  it("reports size for an existing file", () => {
    fs.writeFileSync(log, "hello\n");
    const info = logInfo(log);
    expect(info.exists).toBe(true);
    expect(info.sizeBytes).toBe(6);
  });
});

describe("readLog", () => {
  it("returns the last N lines", () => {
    fs.writeFileSync(log, "one\ntwo\nthree\nfour\n");
    expect(readLog(log, 2)).toEqual(["three", "four"]);
  });

  it("returns every line when the file is shorter than N", () => {
    fs.writeFileSync(log, "only\n");
    expect(readLog(log, 50)).toEqual(["only"]);
  });

  it("handles CRLF line endings", () => {
    fs.writeFileSync(log, "a\r\nb\r\nc\r\n");
    expect(readLog(log, 2)).toEqual(["b", "c"]);
  });

  it("handles a file with no trailing newline", () => {
    fs.writeFileSync(log, "a\nb");
    expect(readLog(log, 2)).toEqual(["a", "b"]);
  });

  it("returns an empty array for a missing file", () => {
    expect(readLog(log, 10)).toEqual([]);
  });

  it("reads correctly across the internal chunk boundary", () => {
    const filler = Array.from({ length: 20000 }, (_, i) => `line ${i}`).join("\n");
    fs.writeFileSync(log, `${filler}\n`);
    expect(readLog(log, 3)).toEqual(["line 19997", "line 19998", "line 19999"]);
  });

  it("does not corrupt multi-byte characters split across chunks", () => {
    const filler = "ы".repeat(80_000);
    fs.writeFileSync(log, `${filler}\nтail\n`);
    expect(readLog(log, 1)).toEqual(["тail"]);
  });

  it("filters across the whole file and then takes the last N matches", () => {
    fs.writeFileSync(
      log,
      "[ERROR] first\nnoise\nnoise\n[ERROR] second\nnoise\n[ERROR] third\n",
    );
    expect(readLog(log, 2, "\\[ERROR\\]")).toEqual(["[ERROR] second", "[ERROR] third"]);
  });

  it("matches the filter case-insensitively", () => {
    fs.writeFileSync(log, "Lua Error: boom\n");
    expect(readLog(log, 10, "lua error")).toEqual(["Lua Error: boom"]);
  });
});

describe("waitForLine", () => {
  it("resolves when a matching line is appended after the call started", async () => {
    fs.writeFileSync(log, "old line\n");
    const pending = waitForLine(log, "hello", 3000, 2, 20);
    setTimeout(() => fs.appendFileSync(log, "before\nhello world\n"), 60);
    const hit = await pending;
    expect(hit?.line).toBe("hello world");
    expect(hit?.context).toContain("before");
  });

  it("ignores lines that were already in the file", async () => {
    fs.writeFileSync(log, "hello world\n");
    expect(await waitForLine(log, "hello", 200, 2, 20)).toBeNull();
  });

  it("returns null on timeout", async () => {
    fs.writeFileSync(log, "");
    expect(await waitForLine(log, "never", 200, 2, 20)).toBeNull();
  });

  it("waits for a file that does not exist yet", async () => {
    const pending = waitForLine(log, "spawned", 3000, 2, 20);
    setTimeout(() => fs.writeFileSync(log, "spawned prop\n"), 60);
    expect((await pending)?.line).toBe("spawned prop");
  });

  it("re-reads from the start when the log shrinks, which means GMod restarted", async () => {
    fs.writeFileSync(log, "a lot of old content here\n");
    const pending = waitForLine(log, "fresh", 3000, 2, 20);
    setTimeout(() => fs.writeFileSync(log, "fresh start\n"), 60);
    expect((await pending)?.line).toBe("fresh start");
  });
});
