-- gmod_mcp: file-based bridge between a running Garry's Mod and an MCP server.
-- Requests arrive as JSON files under data/gmod_mcp/<realm>/in/ and answers go
-- back to out/ with a marker in done/, because Lua has no atomic file write.

local REALM = SERVER and "sv" or "cl"
local ROOT = "gmod_mcp/" .. REALM
local IN_DIR = ROOT .. "/in"
local OUT_DIR = ROOT .. "/out"
local DONE_DIR = ROOT .. "/done"
local SHOT_DIR = ROOT .. "/shots"

local POLL_INTERVAL = 0.1
local HEARTBEAT_INTERVAL = 1
local MAX_TABLE_KEYS = 32
local SHOT_TIMEOUT = 10

local function ensureDirs()
    file.CreateDir("gmod_mcp")
    file.CreateDir(ROOT)
    file.CreateDir(IN_DIR)
    file.CreateDir(OUT_DIR)
    file.CreateDir(DONE_DIR)
    file.CreateDir(SHOT_DIR)
end

-- Leftovers from a previous session must never be executed.
local function purge(dir)
    local files = file.Find(dir .. "/*", "DATA")
    if not files then return end
    for _, name in ipairs(files) do
        file.Delete(dir .. "/" .. name)
    end
end

-- Human-readable one-line rendering. Tables are expanded one level only;
-- anything deeper is the caller's job to ask for explicitly.
local function describe(value, depth)
    depth = depth or 0
    local t = type(value)
    if t == "string" then return string.format("%q", value) end
    if t == "number" or t == "boolean" or t == "nil" then return tostring(value) end
    if t == "table" then
        if depth >= 1 then return "{...}" end
        local parts = {}
        for k, v in pairs(value) do
            if #parts >= MAX_TABLE_KEYS then
                parts[#parts + 1] = "..."
                break
            end
            parts[#parts + 1] = tostring(k) .. " = " .. describe(v, depth + 1)
        end
        return "{ " .. table.concat(parts, ", ") .. " }"
    end
    return tostring(value)
end

local function runLua(code)
    local out = {}
    -- __newindex is _G so that a global assignment inside the chunk lands in the
    -- real global table, the way it would in the console.
    local env = setmetatable({}, { __index = _G, __newindex = _G })

    -- rawset, never `env.x = ...`: env holds no rawkey for these names, so a
    -- plain assignment fires __newindex and writes the capture closures into the
    -- real _G, permanently breaking print/Msg/MsgN for the whole game.
    rawset(env, "Msg", function(...)
        for i = 1, select("#", ...) do
            out[#out + 1] = tostring((select(i, ...)))
        end
    end)
    rawset(env, "print", function(...)
        local n = select("#", ...)
        for i = 1, n do
            out[#out + 1] = tostring((select(i, ...)))
            if i < n then out[#out + 1] = "\t" end
        end
        out[#out + 1] = "\n"
    end)
    rawset(env, "MsgN", rawget(env, "print"))

    local chunk, compileError = CompileString(code, "gmod_mcp", false)
    -- With handleError=false, CompileString returns the compile error string
    -- instead of nil. Never pass that string to setfenv.
    if type(chunk) ~= "function" then
        return {
            ok = false,
            error = tostring(compileError or chunk),
            output = table.concat(out),
        }
    end

    setfenv(chunk, env)
    local returned = { pcall(chunk) }
    local ok = table.remove(returned, 1)
    if not ok then
        return {
            ok = false,
            error = tostring(returned[1]),
            output = table.concat(out),
        }
    end

    local rendered = {}
    for i = 1, #returned do
        rendered[i] = describe(returned[i])
    end
    return {
        ok = true,
        result = #rendered > 0 and table.concat(rendered, ", ") or "nil",
        output = table.concat(out),
    }
end

local function runCmd(cmd)
    if SERVER then
        game.ConsoleCommand(cmd .. "\n")
        return { ok = true, result = "sent to server console" }
    end
    local ply = LocalPlayer()
    if not IsValid(ply) then
        return { ok = false, error = "LocalPlayer is not valid yet" }
    end
    ply:ConCommand(cmd)
    return { ok = true, result = "sent to client console" }
end

-- include, not lua_openscript: the clientside lua_* commands are blocked unless
-- sv_allowcslua is 1, which cannot be set on a server you do not control.
local function runInclude(mountedPath)
    local ok, err = pcall(include, mountedPath)
    if not ok then
        return { ok = false, error = tostring(err) }
    end
    return { ok = true, result = "included " .. mountedPath }
end

local function respond(id, response)
    response.id = id
    file.Write(OUT_DIR .. "/" .. id .. ".json", util.TableToJSON(response))
    file.Write(DONE_DIR .. "/" .. id .. ".json", "1")
end

-- render.Capture only works inside a render pass, so the answer is deferred to
-- the next PostRender. Returns nil to tell handle() not to answer right away.
local function runScreenshot(id, request)
    if not CLIENT then
        return { ok = false, error = "screenshot exists in the client realm only, use realm cl" }
    end

    local format = request.format == "png" and "png" or "jpeg"
    local quality = math.Clamp(tonumber(request.quality) or 70, 1, 100)
    local hookName = "gmod_mcp_shot_" .. id
    local answered = false

    hook.Add("PostRender", hookName, function()
        hook.Remove("PostRender", hookName)
        if answered then return end
        answered = true

        local w, h = ScrW(), ScrH()
        local ok, data = pcall(render.Capture, {
            format = format,
            x = 0,
            y = 0,
            w = w,
            h = h,
            quality = quality,
        })
        if not ok or not data then
            respond(id, { ok = false, error = "render.Capture failed: " .. tostring(data) })
            return
        end

        local shotPath = SHOT_DIR .. "/" .. id .. "." .. (format == "png" and "png" or "jpg")
        file.Write(shotPath, data)
        respond(id, {
            ok = true,
            result = string.format("%dx%d %s, %d bytes", w, h, format, #data),
            path = shotPath,
            width = w,
            height = h,
            bytes = #data,
        })
    end)

    -- A minimised or otherwise non-rendering game never fires PostRender.
    timer.Simple(SHOT_TIMEOUT, function()
        if answered then return end
        answered = true
        hook.Remove("PostRender", hookName)
        respond(id, { ok = false, error = "no frame was rendered within " .. SHOT_TIMEOUT .. "s" })
    end)

    return nil
end

local function handle(name)
    local id = string.sub(name, 1, -6) -- strip ".json"
    local raw = file.Read(IN_DIR .. "/" .. name, "DATA")
    file.Delete(IN_DIR .. "/" .. name)
    if not raw then return end

    local request = util.JSONToTable(raw)
    if not request then
        respond(id, { ok = false, error = "request was not valid JSON" })
        return
    end

    local response
    local ok, dispatchError = pcall(function()
        local op = request.op
        if op == "ping" then
            response = { ok = true, result = "pong" }
        elseif op == "lua" then
            response = runLua(request.code or "")
        elseif op == "cmd" then
            response = runCmd(request.cmd or "")
        elseif op == "include" then
            response = runInclude(request.path or "")
        elseif op == "screenshot" then
            response = runScreenshot(id, request)
        else
            response = { ok = false, error = "unknown op: " .. tostring(op) }
        end
    end)
    if not ok then
        response = { ok = false, error = tostring(dispatchError) }
    end
    -- nil means the handler answers on its own later.
    if response ~= nil then
        respond(id, response)
    end
end

ensureDirs()
purge(IN_DIR)
purge(OUT_DIR)
purge(DONE_DIR)
purge(SHOT_DIR)

timer.Create("gmod_mcp_poll", POLL_INTERVAL, 0, function()
    local files = file.Find(IN_DIR .. "/*.json", "DATA")
    if not files then return end
    for _, name in ipairs(files) do
        handle(name)
    end
end)

hook.Run( "gmod_mcp.CloseHeartbeat" )

local heartbeatFile
local heartbeatSize = 512

--- Closes the heartbeat handle before shutdown or replacement during Lua refresh.
local function CloseHeartbeat()
    if ( !heartbeatFile ) then return end

    heartbeatFile:Close()
    heartbeatFile = nil
end

--- Updates the heartbeat in place without repeatedly truncating and closing it, which triggers costly filesystem rescans on Windows servers.
local function WriteHeartbeat()
    if ( !heartbeatFile ) then
        heartbeatFile = file.Open( ROOT .. "/alive.json", "wb", "DATA" )
    end

    if ( !heartbeatFile ) then return end

    local payload = util.TableToJSON( {
        realm = REALM,
        map = game.GetMap(),
        gamemode = engine.ActiveGamemode(),
        time = CurTime(),
    } )

    heartbeatSize = math.max( heartbeatSize, #payload )
    heartbeatFile:Seek( 0 )
    heartbeatFile:Write( payload .. string.rep( " ", heartbeatSize - #payload ) )
    heartbeatFile:Flush()
end

hook.Add( "gmod_mcp.CloseHeartbeat", "gmod_mcp.heartbeat", CloseHeartbeat )
hook.Add( "ShutDown", "gmod_mcp.heartbeat", CloseHeartbeat )
timer.Create( "gmod_mcp_heartbeat", HEARTBEAT_INTERVAL, 0, WriteHeartbeat )

MsgN("[gmod_mcp] bridge loaded in realm " .. REALM)
