#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  Bridge,
  BridgeTimeoutError,
  BridgeUnavailableError,
  type BridgeResponse,
} from "./bridge.js";
import { logInfo, readLog, waitForLine } from "./console-log.js";
import {
  consoleLogPath,
  dataPath,
  REALMS,
  resolveGmodDir,
  toMountedLuaPath,
  type Realm,
} from "./paths.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const GMOD_DIR = resolveGmodDir(process.env, here);
const LOG_PATH = consoleLogPath(GMOD_DIR);
const bridge = new Bridge(GMOD_DIR);

const MAX_OUTPUT_CHARS = 20_000;
const CONDEBUG_HINT =
  `console.log not found at ${LOG_PATH}. Add -condebug to the GMod launch ` +
  `options (Steam, right click Garry's Mod, Properties, Launch Options) and ` +
  `restart the game. Without it the engine writes no console log at all.`;

const realmArg = z
  .enum(["sv", "cl"])
  .default("sv")
  .describe("sv = server realm, cl = client realm");

function reply(body: string, isError = false) {
  const text =
    body.length > MAX_OUTPUT_CHARS
      ? `${body.slice(0, MAX_OUTPUT_CHARS)}\n\n[...truncated ${
          body.length - MAX_OUTPUT_CHARS
        } characters]`
      : body;
  return { content: [{ type: "text" as const, text }], isError };
}

function bridgeError(err: unknown) {
  if (err instanceof BridgeUnavailableError || err instanceof BridgeTimeoutError) {
    return reply(err.message, true);
  }
  return reply(`error: ${(err as Error).message}`, true);
}

/** Bridge transport failures are tool errors; Lua errors are ordinary results. */
async function callBridge(fn: () => Promise<string>) {
  try {
    return reply(await fn());
  } catch (err) {
    return bridgeError(err);
  }
}

function renderResponse(res: BridgeResponse): string {
  const parts: string[] = [];
  if (res.output !== undefined && res.output !== "") {
    parts.push(`output:\n${res.output}`);
  }
  if (res.ok) {
    parts.push(`result: ${res.result ?? "nil"}`);
  } else {
    parts.push(`lua error: ${res.error ?? "unknown"}`);
  }
  return parts.join("\n");
}

const server = new McpServer({ name: "gmod-mcp", version: "0.1.0" });

server.registerTool(
  "gmod_status",
  {
    title: "GMod status",
    description:
      "Report which GMod realms are alive, the current map and gamemode, and " +
      "whether console.log is present and fresh. Call this first when anything " +
      "else fails.",
    inputSchema: {},
  },
  async () => {
    const lines: string[] = [`gmod dir: ${GMOD_DIR}`];
    for (const realm of REALMS) {
      const beat = bridge.heartbeat(realm);
      lines.push(
        beat === null
          ? `${realm}: not running`
          : `${realm}: alive, map ${beat.map}, gamemode ${beat.gamemode}, ` +
            `heartbeat ${beat.ageMs}ms ago`,
      );
    }
    const info = logInfo(LOG_PATH);
    lines.push(
      info.exists
        ? `console.log: ${info.sizeBytes} bytes, last written ${
            info.mtime?.toISOString() ?? "unknown"
          }`
        : `console.log: MISSING. ${CONDEBUG_HINT}`,
    );
    return reply(lines.join("\n"));
  },
);

server.registerTool(
  "gmod_lua",
  {
    title: "Run Lua in GMod",
    description:
      "Compile and run a Lua chunk inside the running game. Returns the chunk's " +
      "return value plus anything it printed. A Lua error is returned as a normal " +
      "result with its message, not as a tool failure. Inside the chunk, print, " +
      "Msg and MsgN are captured into the result and do NOT reach the game " +
      "console; call _G.print to write a line the console and gmod_log can see.",
    inputSchema: {
      code: z.string().describe("Lua chunk, for example: return #player.GetAll()"),
      realm: realmArg,
      timeout_ms: z.number().int().min(500).max(60_000).default(5000),
    },
  },
  async ({ code, realm, timeout_ms }) =>
    callBridge(async () =>
      renderResponse(
        await bridge.request(realm as Realm, { op: "lua", code }, timeout_ms),
      ),
    ),
);

server.registerTool(
  "gmod_cmd",
  {
    title: "Run a console command",
    description:
      "Run a console command in the chosen realm. The command's own output is not " +
      "captured — read it with gmod_log. GMod blocks a number of commands from " +
      "Lua, sv_cheats among them; the tool still reports the command as sent, and " +
      "the console logs \"game.ConsoleCommand blocked! (<cmd>)\". Check the effect " +
      "with gmod_lua rather than trusting the send.",
    inputSchema: {
      cmd: z.string().describe("Console command, for example: sv_cheats 1"),
      realm: realmArg,
    },
  },
  async ({ cmd, realm }) =>
    callBridge(async () =>
      renderResponse(await bridge.request(realm as Realm, { op: "cmd", cmd })),
    ),
);

server.registerTool(
  "gmod_log",
  {
    title: "Read the GMod console log",
    description:
      "Read garrysmod/console.log. Without wait_for, returns the last N lines, " +
      "optionally filtered by a case-insensitive regex. With wait_for, blocks until " +
      "a line matching that regex appears, then returns it with surrounding context.",
    inputSchema: {
      lines: z.number().int().min(1).max(500).default(50),
      filter: z
        .string()
        .optional()
        .describe("Case-insensitive regex; ignored when wait_for is set"),
      wait_for: z
        .string()
        .optional()
        .describe("Case-insensitive regex to wait for in newly appended lines"),
      timeout_ms: z.number().int().min(1000).max(120_000).default(15_000),
    },
  },
  async ({ lines, filter, wait_for, timeout_ms }) => {
    if (!logInfo(LOG_PATH).exists && wait_for === undefined) {
      return reply(CONDEBUG_HINT, true);
    }
    if (wait_for !== undefined) {
      const hit = await waitForLine(LOG_PATH, wait_for, timeout_ms);
      if (hit === null) {
        return reply(
          `No line matching /${wait_for}/i appeared within ${timeout_ms}ms.`,
        );
      }
      return reply(hit.context.join("\n"));
    }
    const found = readLog(LOG_PATH, lines, filter);
    if (found.length === 0) {
      return reply(
        filter === undefined
          ? "console.log is empty."
          : `No line matching /${filter}/i in console.log.`,
      );
    }
    return reply(found.join("\n"));
  },
);

server.registerTool(
  "gmod_reload",
  {
    title: "Reload a Lua file",
    description:
      "Reload one Lua file of an addon in the running game. Takes the path on " +
      "disk and translates it to the path GMod mounts it at, then includes it.",
    inputSchema: {
      path: z
        .string()
        .describe(
          "Path on disk, for example: " +
            "C:/.../garrysmod/addons/myaddon/lua/autorun/myaddon.lua",
        ),
      realm: realmArg,
    },
  },
  async ({ path: diskPath, realm }) => {
    let mounted: string;
    try {
      mounted = toMountedLuaPath(diskPath);
    } catch (err) {
      return reply((err as Error).message, true);
    }
    return callBridge(async () =>
      renderResponse(
        await bridge.request(realm as Realm, { op: "include", path: mounted }),
      ),
    );
  },
);

server.registerTool(
  "gmod_screenshot",
  {
    title: "Screenshot the game",
    description:
      "Capture the game window as an image and return it. Rendering only exists " +
      "in the client realm, so this never works on a headless dedicated server. " +
      "The capture happens on the next rendered frame; a minimised or paused game " +
      "returns an error instead of an image. png is lossless but roughly ten " +
      "times the payload of jpeg — prefer jpeg unless exact pixels matter.",
    inputSchema: {
      format: z.enum(["jpeg", "png"]).default("jpeg"),
      quality: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(70)
        .describe("JPEG quality, ignored for png"),
      timeout_ms: z.number().int().min(1000).max(60_000).default(15_000),
    },
  },
  async ({ format, quality, timeout_ms }) => {
    let res: BridgeResponse;
    try {
      res = await bridge.request("cl", { op: "screenshot", format, quality }, timeout_ms);
    } catch (err) {
      return bridgeError(err);
    }
    if (!res.ok || res.path === undefined) {
      return reply(renderResponse(res), true);
    }

    let file: string;
    try {
      file = dataPath(GMOD_DIR, res.path);
    } catch (err) {
      return reply((err as Error).message, true);
    }

    let image: Buffer;
    try {
      image = fs.readFileSync(file);
    } catch (err) {
      return reply(`screenshot was captured but ${file} is unreadable: ${(err as Error).message}`, true);
    } finally {
      try {
        fs.rmSync(file);
      } catch {
        // leaving a stale screenshot behind is harmless; the bridge purges on load
      }
    }

    return {
      content: [
        {
          type: "text" as const,
          text: `${res.width}x${res.height} ${format}, ${image.length} bytes`,
        },
        {
          type: "image" as const,
          data: image.toString("base64"),
          mimeType: format === "png" ? "image/png" : "image/jpeg",
        },
      ],
      isError: false,
    };
  },
);

await server.connect(new StdioServerTransport());
