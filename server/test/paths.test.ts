import { describe, expect, it } from "vitest";
import {
  consoleLogPath,
  dataPath,
  findGmodDir,
  realmDir,
  resolveGmodDir,
  toMountedLuaPath,
} from "../src/paths.js";

describe("findGmodDir", () => {
  it("walks up to the garrysmod directory", () => {
    const start = "C:/Games/GarrysMod/garrysmod/addons/gmod_mcp/server/dist";
    expect(findGmodDir(start).replace(/\\/g, "/")).toMatch(/GarrysMod\/garrysmod$/);
  });

  it("returns the directory itself when it is already garrysmod", () => {
    const start = "C:/Games/GarrysMod/garrysmod";
    expect(findGmodDir(start).replace(/\\/g, "/")).toMatch(/GarrysMod\/garrysmod$/);
  });

  it("throws with an actionable message when there is no garrysmod above", () => {
    expect(() => findGmodDir("C:/Users/someone/projects")).toThrow(/GMOD_DIR/);
  });
});

describe("resolveGmodDir", () => {
  it("prefers GMOD_DIR when set", () => {
    const resolved = resolveGmodDir({ GMOD_DIR: "D:/gm/garrysmod" }, "C:/irrelevant");
    expect(resolved.replace(/\\/g, "/")).toBe("D:/gm/garrysmod");
  });

  it("ignores an empty GMOD_DIR and falls back to the walk", () => {
    const start = "C:/Games/GarrysMod/garrysmod/addons/gmod_mcp";
    expect(resolveGmodDir({ GMOD_DIR: "" }, start).replace(/\\/g, "/")).toMatch(
      /garrysmod$/,
    );
  });
});

describe("realmDir and consoleLogPath", () => {
  it("builds the per-realm data directory", () => {
    expect(realmDir("C:/gm/garrysmod", "sv").replace(/\\/g, "/")).toBe(
      "C:/gm/garrysmod/data/gmod_mcp/sv",
    );
  });

  it("points at console.log in the garrysmod root", () => {
    expect(consoleLogPath("C:/gm/garrysmod").replace(/\\/g, "/")).toBe(
      "C:/gm/garrysmod/console.log",
    );
  });
});

describe("dataPath", () => {
  it("resolves a bridge path against garrysmod/data", () => {
    expect(
      dataPath("C:/gm/garrysmod", "gmod_mcp/cl/shots/abc.jpg").replace(/\\/g, "/"),
    ).toBe("C:/gm/garrysmod/data/gmod_mcp/cl/shots/abc.jpg");
  });

  it("rejects a path that climbs out of data", () => {
    expect(() => dataPath("C:/gm/garrysmod", "gmod_mcp/../../cfg/x.txt")).toThrow(
      /outside data/,
    );
  });

  it("rejects an absolute path", () => {
    expect(() => dataPath("C:/gm/garrysmod", "/etc/passwd")).toThrow(/outside data/);
  });

  it("rejects an empty path", () => {
    expect(() => dataPath("C:/gm/garrysmod", "")).toThrow(/outside data/);
  });
});

describe("toMountedLuaPath", () => {
  it("strips everything up to and including the lua directory", () => {
    expect(
      toMountedLuaPath("C:/gm/garrysmod/addons/gmod_mcp/lua/autorun/gmod_mcp.lua"),
    ).toBe("autorun/gmod_mcp.lua");
  });

  it("accepts backslashes", () => {
    expect(
      toMountedLuaPath("C:\\gm\\garrysmod\\addons\\foo\\lua\\foo\\init.lua"),
    ).toBe("foo/init.lua");
  });

  it("uses the last lua segment when the path contains several", () => {
    expect(toMountedLuaPath("C:/gm/garrysmod/lua/addons/x/lua/a/b.lua")).toBe("a/b.lua");
  });

  it("accepts an already-relative mounted path", () => {
    expect(toMountedLuaPath("lua/autorun/x.lua")).toBe("autorun/x.lua");
  });

  it("throws when the path is not inside a lua directory", () => {
    expect(() => toMountedLuaPath("C:/gm/garrysmod/materials/x.vmt")).toThrow(/lua/);
  });
});
