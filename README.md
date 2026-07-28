# gmod_mcp

An MCP server that lets Claude read the Garry's Mod console and run Lua and
console commands inside a running instance of the game.

## Layout

- `lua/autorun/gmod_mcp.lua` — the in-game bridge. Polls
  `garrysmod/data/gmod_mcp/<realm>/in/` every 0.1 s, executes what it finds, and
  writes answers back.
- `server/` — the Node/TypeScript MCP server that talks to those directories.

## Requirements

- Garry's Mod, with this repository placed in `garrysmod/addons/`.
- Node.js 20 or newer, with `npm`. Check with `node --version`. If the command is
  not found, install it:
  - Windows: `winget install OpenJS.NodeJS.LTS`, or the installer from
    <https://nodejs.org/>.
  - macOS: `brew install node`.
  - Linux: your distribution's package, or
    <https://github.com/nvm-sh/nvm> for a per-user install.

  Open a new terminal afterwards so the updated `PATH` takes effect.

## Setup

1. Add `-condebug` to the GMod launch options in Steam and restart the game.
   Without it the engine writes no `console.log` and `gmod_log` has nothing to read.
2. `cd server && npm install && npm run build`
3. Register the server with your agent — see below.

### Claude Code

```
claude mcp add gmod --scope user -- node "<path to>/gmod_mcp/server/dist/index.js"
```

### Codex CLI

```
codex mcp add gmod -- node "<path to>/gmod_mcp/server/dist/index.js"
```

Or by hand in `~/.codex/config.toml`:

```toml
[mcp_servers.gmod]
command = "node"
args = ["<path to>/gmod_mcp/server/dist/index.js"]
```

### Cursor

`~/.cursor/mcp.json` for every project, `.cursor/mcp.json` for one:

```json
{
  "mcpServers": {
    "gmod": {
      "command": "node",
      "args": ["<path to>/gmod_mcp/server/dist/index.js"]
    }
  }
}
```

### Windsurf

Same JSON as Cursor, in `~/.codeium/windsurf/mcp_config.json`.

### Gemini CLI

Same `mcpServers` block, merged into `~/.gemini/settings.json`.

### VS Code (GitHub Copilot)

`.vscode/mcp.json` — note the key is `servers`, not `mcpServers`:

```json
{
  "servers": {
    "gmod": {
      "type": "stdio",
      "command": "node",
      "args": ["<path to>/gmod_mcp/server/dist/index.js"]
    }
  }
}
```

### Zed

In `settings.json`:

```json
{
  "context_servers": {
    "gmod": {
      "command": { "path": "node", "args": ["<path to>/gmod_mcp/server/dist/index.js"] }
    }
  }
}
```

### Anything else

The server speaks MCP over stdio and takes no arguments of its own, so any
client works with the same two pieces: the command `node` and the single
argument `<path to>/gmod_mcp/server/dist/index.js`. Add `GMOD_DIR` to the
server's environment if the addon does not live under your `garrysmod`
directory.

On Windows, write paths in JSON with forward slashes or doubled backslashes —
`C:/Steam/.../gmod_mcp/server/dist/index.js`.

## Tools

| Tool | What it does |
|---|---|
| `gmod_status` | Which realms are alive, map, gamemode, console.log freshness |
| `gmod_lua` | Runs a Lua chunk in the `sv` or `cl` realm, returns its value and output |
| `gmod_cmd` | Runs a console command; read its output with `gmod_log` |
| `gmod_log` | Tails `console.log`, filters by regex, or blocks until a line appears |
| `gmod_reload` | Reloads one Lua file of an addon by its path on disk |
| `gmod_screenshot` | Captures the game window and returns it as an image |

## Configuration

- `GMOD_DIR` — the `garrysmod` directory. Detected from the server's own location
  when unset.

## Limits

- The `sv` realm only exists when you control the server. Joining someone else's
  dedicated server leaves you the `cl` realm only.
- Console command output cannot be captured from Lua; read it from the log.
- `gmod_screenshot` renders, so it is client-only and needs the game to be drawing
  frames. A minimised or paused game answers with an error after ten seconds. The
  image is taken at the game's own resolution; `png` is lossless but about ten
  times the payload of `jpeg`, which some clients refuse to carry.
- GMod blocks a number of console commands from Lua — `sv_cheats` is one. The
  command still reports as sent and the console logs
  `game.ConsoleCommand blocked! (sv_cheats)`. Confirm the effect with `gmod_lua`
  instead of trusting the send.
- Inside a `gmod_lua` chunk, `print`, `Msg` and `MsgN` are captured into the
  tool's `output` and never reach the game console. To write a line that the
  console and `gmod_log` can see, call `_G.print`. This also means a `gmod_log`
  `wait_for` cannot be satisfied by a plain `print` from a chunk.
- Tool calls issued together are serialized, so a `wait_for` and the `gmod_lua`
  call meant to satisfy it will not overlap. Schedule the write first with
  `timer.Simple`, then start the wait.
- `gmod_lua` runs arbitrary code inside the game process. Everything travels over
  local files in `data/`, nothing listens on a socket, but any process that can
  write to `garrysmod/data/gmod_mcp/` can run Lua in your game.

## Development

```
cd server
npm test          # unit tests, no game required
npm run build
```
