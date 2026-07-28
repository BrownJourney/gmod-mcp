import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const serverDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const entry = path.join(serverDir, "dist", "index.js");

let gmodDir: string;
let client: Client;

beforeEach(async () => {
  gmodDir = fs.mkdtempSync(path.join(os.tmpdir(), "gmodmcp-smoke-"));
  fs.mkdirSync(path.join(gmodDir, "data", "gmod_mcp"), { recursive: true });
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      env: { ...process.env, GMOD_DIR: gmodDir },
    }),
  );
});

afterEach(async () => {
  await client.close();
  fs.rmSync(gmodDir, { recursive: true, force: true });
});

function textOf(result: any): string {
  return result.content.map((c: any) => c.text).join("\n");
}

describe("gmod-mcp server over stdio", () => {
  it("registers exactly the six planned tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "gmod_cmd",
      "gmod_log",
      "gmod_lua",
      "gmod_reload",
      "gmod_screenshot",
      "gmod_status",
    ]);
  });

  it("reports both realms as not running and console.log as missing", async () => {
    const out = textOf(await client.callTool({ name: "gmod_status", arguments: {} }));
    expect(out).toMatch(/sv/);
    expect(out).toMatch(/cl/);
    expect(out).toMatch(/-condebug/);
  });

  it("answers gmod_lua immediately when the realm is dead", async () => {
    const result = await client.callTool({
      name: "gmod_lua",
      arguments: { code: "return 1", realm: "sv" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/not alive/i);
  });

  it("reports a missing console.log from gmod_log", async () => {
    const out = textOf(
      await client.callTool({ name: "gmod_log", arguments: { lines: 10 } }),
    );
    expect(out).toMatch(/-condebug/);
  });

  it("answers gmod_screenshot with a transport error when the client realm is dead", async () => {
    const result = await client.callTool({
      name: "gmod_screenshot",
      arguments: { timeout_ms: 1000 },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/not alive/i);
  });

  it("rejects a gmod_reload path that is not inside a lua directory", async () => {
    const result = await client.callTool({
      name: "gmod_reload",
      arguments: { path: "C:/gm/garrysmod/materials/x.vmt" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/lua/);
  });
});
