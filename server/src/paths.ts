import * as path from "node:path";

export type Realm = "sv" | "cl";

export const REALMS: Realm[] = ["sv", "cl"];

/**
 * Walks up from `startDir` looking for a directory named "garrysmod".
 * Throws when the filesystem root is reached without a match.
 */
export function findGmodDir(startDir: string): string {
  let dir = path.resolve(startDir);
  for (;;) {
    if (path.basename(dir).toLowerCase() === "garrysmod") return dir;
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(
        `no "garrysmod" directory found above ${startDir}. ` +
          `Set the GMOD_DIR environment variable to the garrysmod folder.`,
      );
    }
    dir = parent;
  }
}

export function resolveGmodDir(env: NodeJS.ProcessEnv, startDir: string): string {
  const fromEnv = env.GMOD_DIR;
  if (fromEnv !== undefined && fromEnv.length > 0) return path.resolve(fromEnv);
  return findGmodDir(startDir);
}

export function realmDir(gmodDir: string, realm: Realm): string {
  return path.join(gmodDir, "data", "gmod_mcp", realm);
}

export function consoleLogPath(gmodDir: string): string {
  return path.join(gmodDir, "console.log");
}

/**
 * Resolves a path the in-game bridge reported. GMod's file library is confined
 * to garrysmod/data, so anything absolute or climbing out of it is a bug.
 */
export function dataPath(gmodDir: string, relative: string): string {
  const normalized = relative.replace(/\\/g, "/");
  if (
    normalized === "" ||
    path.isAbsolute(normalized) ||
    normalized.split("/").includes("..")
  ) {
    throw new Error(`bridge returned a path outside data/: ${relative}`);
  }
  return path.join(gmodDir, "data", normalized);
}

/**
 * Translates an on-disk Lua path into the path GMod mounts it at.
 * `.../addons/foo/lua/autorun/x.lua` -> `autorun/x.lua`
 */
export function toMountedLuaPath(diskPath: string): string {
  const normalized = diskPath.replace(/\\/g, "/");
  const lower = normalized.toLowerCase();
  const marker = lower.lastIndexOf("/lua/");
  if (marker !== -1) return normalized.slice(marker + "/lua/".length);
  if (lower.startsWith("lua/")) return normalized.slice("lua/".length);
  throw new Error(
    `${diskPath} is not inside a lua/ directory, so it has no mounted path`,
  );
}
