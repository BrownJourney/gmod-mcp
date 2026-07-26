import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Bridge,
  BridgeTimeoutError,
  BridgeUnavailableError,
} from "../src/bridge.js";
import { realmDir } from "../src/paths.js";

let gmodDir: string;

function realmPath(realm: "sv" | "cl", ...rest: string[]): string {
  return path.join(realmDir(gmodDir, realm), ...rest);
}

function makeDirs(realm: "sv" | "cl"): void {
  for (const sub of ["in", "out", "done"]) {
    fs.mkdirSync(realmPath(realm, sub), { recursive: true });
  }
}

function beatNow(realm: "sv" | "cl", map = "gm_flatgrass"): void {
  fs.writeFileSync(
    realmPath(realm, "alive.json"),
    JSON.stringify({ realm, map, gamemode: "sandbox", time: 12.5 }),
  );
}

/** Answers the first request that appears, the way the Lua bridge does. */
function fakeGmod(realm: "sv" | "cl", reply: (req: any) => object): NodeJS.Timeout {
  return setInterval(() => {
    let names: string[];
    try {
      names = fs.readdirSync(realmPath(realm, "in"));
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -".json".length);
      const raw = fs.readFileSync(realmPath(realm, "in", name), "utf8");
      fs.rmSync(realmPath(realm, "in", name));
      const body = JSON.stringify({ id, ...reply(JSON.parse(raw)) });
      fs.writeFileSync(realmPath(realm, "out", `${id}.json`), body);
      fs.writeFileSync(realmPath(realm, "done", `${id}.json`), "1");
    }
  }, 10);
}

beforeEach(() => {
  gmodDir = fs.mkdtempSync(path.join(os.tmpdir(), "gmodmcp-"));
  makeDirs("sv");
  makeDirs("cl");
});

afterEach(() => {
  fs.rmSync(gmodDir, { recursive: true, force: true });
});

describe("heartbeat", () => {
  it("returns null when the file is missing", () => {
    expect(new Bridge(gmodDir).heartbeat("sv")).toBeNull();
  });

  it("returns the parsed heartbeat when fresh", () => {
    beatNow("sv");
    const beat = new Bridge(gmodDir).heartbeat("sv");
    expect(beat?.map).toBe("gm_flatgrass");
    expect(beat?.gamemode).toBe("sandbox");
    expect(beat?.ageMs).toBeLessThan(5000);
  });

  it("returns null when the heartbeat is older than the staleness window", () => {
    beatNow("sv");
    const stale = Date.now() - 60_000;
    fs.utimesSync(realmPath("sv", "alive.json"), stale / 1000, stale / 1000);
    expect(new Bridge(gmodDir).heartbeat("sv")).toBeNull();
  });

  it("returns null when the heartbeat is not valid JSON", () => {
    fs.writeFileSync(realmPath("sv", "alive.json"), "{ broken");
    expect(new Bridge(gmodDir).heartbeat("sv")).toBeNull();
  });

  it("keeps realms independent", () => {
    beatNow("cl");
    const bridge = new Bridge(gmodDir);
    expect(bridge.heartbeat("cl")).not.toBeNull();
    expect(bridge.heartbeat("sv")).toBeNull();
  });
});

describe("request", () => {
  it("round-trips a request and cleans up every file it touched", async () => {
    beatNow("sv");
    const timer = fakeGmod("sv", (req) => {
      expect(req.op).toBe("lua");
      expect(req.code).toBe("return 2+2");
      return { ok: true, result: "4", output: "" };
    });
    try {
      const res = await new Bridge(gmodDir).request("sv", {
        op: "lua",
        code: "return 2+2",
      });
      expect(res).toMatchObject({ ok: true, result: "4" });
    } finally {
      clearInterval(timer);
    }
    expect(fs.readdirSync(realmPath("sv", "in"))).toEqual([]);
    expect(fs.readdirSync(realmPath("sv", "out"))).toEqual([]);
    expect(fs.readdirSync(realmPath("sv", "done"))).toEqual([]);
    expect(
      fs.readdirSync(realmDir(gmodDir, "sv")).filter((n) => n.endsWith(".tmp")),
    ).toEqual([]);
  });

  it("returns a Lua error as a normal response rather than throwing", async () => {
    beatNow("sv");
    const timer = fakeGmod("sv", () => ({
      ok: false,
      error: "attempt to index a nil value",
      output: "",
    }));
    try {
      const res = await new Bridge(gmodDir).request("sv", { op: "lua", code: "x.y" });
      expect(res.ok).toBe(false);
      expect(res.error).toContain("nil value");
    } finally {
      clearInterval(timer);
    }
  });

  it("gives distinct ids to concurrent requests", async () => {
    beatNow("sv");
    const timer = fakeGmod("sv", (req) => ({ ok: true, result: req.code }));
    try {
      const bridge = new Bridge(gmodDir);
      const results = await Promise.all([
        bridge.request("sv", { op: "lua", code: "a" }),
        bridge.request("sv", { op: "lua", code: "b" }),
        bridge.request("sv", { op: "lua", code: "c" }),
      ]);
      expect(results.map((r) => r.result).sort()).toEqual(["a", "b", "c"]);
    } finally {
      clearInterval(timer);
    }
  });

  it("throws BridgeUnavailableError when the realm is dead", async () => {
    await expect(
      new Bridge(gmodDir).request("sv", { op: "ping" }),
    ).rejects.toBeInstanceOf(BridgeUnavailableError);
  });

  it("throws BridgeTimeoutError and removes the request file when nobody answers", async () => {
    beatNow("sv");
    await expect(
      new Bridge(gmodDir).request("sv", { op: "ping" }, 200),
    ).rejects.toBeInstanceOf(BridgeTimeoutError);
    expect(fs.readdirSync(realmPath("sv", "in"))).toEqual([]);
  });

  it("reports malformed response JSON clearly", async () => {
    beatNow("sv");
    const timer = setInterval(() => {
      for (const name of fs.readdirSync(realmPath("sv", "in"))) {
        const id = name.slice(0, -".json".length);
        fs.rmSync(realmPath("sv", "in", name));
        fs.writeFileSync(realmPath("sv", "out", `${id}.json`), "{ not json");
        fs.writeFileSync(realmPath("sv", "done", `${id}.json`), "1");
      }
    }, 10);
    try {
      await expect(
        new Bridge(gmodDir).request("sv", { op: "ping" }, 2000),
      ).rejects.toThrow(/malformed/i);
    } finally {
      clearInterval(timer);
    }
    expect(fs.readdirSync(realmPath("sv", "out"))).toEqual([]);
    expect(fs.readdirSync(realmPath("sv", "done"))).toEqual([]);
  });
});
