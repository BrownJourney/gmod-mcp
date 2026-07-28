import * as fs from "node:fs";
import * as path from "node:path";
import { realmDir, type Realm } from "./paths.js";

export const HEARTBEAT_STALE_MS = 5000;

export interface Heartbeat {
  realm: string;
  map: string;
  gamemode: string;
  time: number;
  /** Milliseconds since the bridge last wrote the heartbeat. */
  ageMs: number;
}

export interface BridgeResponse {
  ok: boolean;
  result?: string;
  output?: string;
  error?: string;
  /** Screenshots only: the written file, relative to garrysmod/data. */
  path?: string;
  width?: number;
  height?: number;
  bytes?: number;
}

export type BridgeRequest =
  | { op: "ping" }
  | { op: "lua"; code: string }
  | { op: "cmd"; cmd: string }
  | { op: "include"; path: string }
  | { op: "screenshot"; format: "jpeg" | "png"; quality: number };

export class BridgeUnavailableError extends Error {}
export class BridgeTimeoutError extends Error {}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function removeQuietly(file: string): void {
  try {
    fs.rmSync(file);
  } catch {
    // already gone
  }
}

export class Bridge {
  /** Constant for the lifetime of the process, so ids never collide across sessions. */
  private readonly stamp = Date.now().toString(36);
  private counter = 0;

  constructor(
    private readonly gmodDir: string,
    private readonly pollMs = 50,
  ) {}

  /** Lowercase alphanumerics only — GMod rejects anything else in a filename. */
  private nextId(): string {
    const n = this.counter++;
    return this.stamp + n.toString(36).padStart(4, "0");
  }

  heartbeat(realm: Realm): Heartbeat | null {
    const file = path.join(realmDir(this.gmodDir, realm), "alive.json");
    let ageMs: number;
    try {
      ageMs = Date.now() - fs.statSync(file).mtimeMs;
    } catch {
      return null;
    }
    if (ageMs > HEARTBEAT_STALE_MS) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Omit<
        Heartbeat,
        "ageMs"
      >;
      return { ...parsed, ageMs };
    } catch {
      return null;
    }
  }

  async request(
    realm: Realm,
    req: BridgeRequest,
    timeoutMs = 5000,
  ): Promise<BridgeResponse> {
    if (this.heartbeat(realm) === null) {
      throw new BridgeUnavailableError(
        `Realm "${realm}" is not alive. GMod is closed, still loading, or the ` +
          `gmod_mcp addon did not load. On a server you do not control, the "sv" ` +
          `realm is never available.`,
      );
    }

    const dir = realmDir(this.gmodDir, realm);
    const id = this.nextId();
    const inFile = path.join(dir, "in", `${id}.json`);
    const outFile = path.join(dir, "out", `${id}.json`);
    const doneFile = path.join(dir, "done", `${id}.json`);
    // Staged outside in/ so the bridge's *.json scan can never see a partial file.
    const tmpFile = path.join(dir, `${id}.tmp`);

    fs.mkdirSync(path.join(dir, "in"), { recursive: true });
    fs.writeFileSync(tmpFile, JSON.stringify({ id, ...req }), "utf8");
    fs.renameSync(tmpFile, inFile);

    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (fs.existsSync(doneFile)) {
        let raw: string;
        try {
          raw = fs.readFileSync(outFile, "utf8");
        } finally {
          removeQuietly(outFile);
          removeQuietly(doneFile);
        }
        try {
          return JSON.parse(raw) as BridgeResponse;
        } catch {
          throw new Error(
            `Bridge returned malformed JSON for request ${id}: ${raw.slice(0, 200)}`,
          );
        }
      }
      if (Date.now() >= deadline) {
        removeQuietly(inFile);
        throw new BridgeTimeoutError(
          `Realm "${realm}" did not answer within ${timeoutMs}ms. The game is ` +
            `probably paused, loading a map, or sitting in the main menu.`,
        );
      }
      await sleep(this.pollMs);
    }
  }
}
