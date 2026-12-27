--!strict
--[[
	Child Shield / ChatGuard — in-experience chat ingest (SERVER)

	Put this in ServerScriptService of an experience YOU OWN. It observes chat in this experience
	only and posts it to the backend's /v1/roblox/chat. It cannot see chat in anyone else's
	experience, in Roblox DMs, or in party chat — no Roblox API exposes those.

	It is observe-only on purpose:
	  * ShouldDeliverCallback always returns true, so no message is ever blocked, hidden or edited.
	  * Roblox's own filtering and age-based chat limits are left exactly as they are.
	  * It refuses to take over a channel that already has a ShouldDeliverCallback, so a proximity
	    chat or moderation script in the same place keeps working.

	Before you ship this: see roblox/README.md. Guardian consent and a Play/experience-side notice
	are required, not optional.
]]

local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")
local TextChatService = game:GetService("TextChatService")

-- ── Configuration ───────────────────────────────────────────────────────────────────────────────
-- Your backend. Must be HTTPS and must not be a roblox.com domain.
local ENDPOINT = "https://childshield.example.com/v1/roblox/chat"
-- Name of the secret holding the ingest token (Creator Hub > your experience > Secrets).
-- Never paste the token into this script: anyone with a copy of the place file would have it.
local TOKEN_SECRET_NAME = "ChildShieldIngestToken"
-- Seconds between posts. One batch per interval keeps this far under the 500 HTTP requests
-- per minute that each Roblox game server is allowed.
local FLUSH_SECONDS = 15
-- Max messages per batch; the endpoint rejects more than 100.
local MAX_BATCH = 100
-- Enrolled children: [Roblox UserId] = the opaque childId handed out at enrollment.
-- EMPTY = capture everyone in the server and send no childId (pilot/testing only — events with no
-- childId reach no guardian's inbox, by design). With ids listed, nothing is captured unless one of
-- them is in this server: that is the difference between a safeguarding tool and blanket
-- surveillance, so fill it in for production.
-- The childId is opaque on purpose; do not put a name or a UserId in it.
local WATCHED: { [number]: string } = {
	-- [123456789] = "c_3f9a7c21",
}

-- ── State ───────────────────────────────────────────────────────────────────────────────────────
type Pending = { messageId: string?, sender: string, text: string, time: string }

local queue: { Pending } = {}
local seen: { [string]: boolean } = {}
local seenCount = 0

local watchEveryone = next(WATCHED) == nil

--- The enrolled child in this server: their in-experience name (for the analyzer) and childId (for
--- routing the event to their guardian). nil, nil when no enrolled child is here.
local function watchedChild(): (string?, string?)
	for _, player in Players:GetPlayers() do
		local childId = WATCHED[player.UserId]
		if childId then
			return player.Name, childId
		end
	end
	return nil, nil
end

-- ── Capture ─────────────────────────────────────────────────────────────────────────────────────
--[[
	Bound to TextChannel.ShouldDeliverCallback, which is the only server-side hook that sees chat in
	the current TextChatService. It fires once per recipient, so the same message arrives many times
	in a busy server — MessageId is what makes it one message again.

	ALWAYS returns true. Do not add a branch that returns false.
]]
local function observe(message: TextChatMessage, _recipient: TextSource): boolean
	local source = message.TextSource
	if not source then
		return true -- system message, not a player
	end
	if not watchEveryone then
		local _, childId = watchedChild()
		if not childId then
			return true -- no enrolled child here: capture nothing
		end
	end

	local id = message.MessageId
	if id then
		if seen[id] then
			return true
		end
		if seenCount > 2000 then -- keep the dedupe table from growing for the life of the server
			seen = {}
			seenCount = 0
		end
		seen[id] = true
		seenCount += 1
	end

	local text = message.Text
	if text == "" then
		return true
	end

	if #queue >= MAX_BATCH then
		table.remove(queue, 1) -- drop the oldest rather than the newest: risk builds over time
	end
	local player = Players:GetPlayerByUserId(source.UserId)
	table.insert(queue, {
		messageId = id,
		sender = if player then player.Name else tostring(source.UserId),
		text = text,
		time = os.date("!%Y-%m-%dT%H:%M:%SZ"),
	})
	return true
end

local function hookChannel(channel: Instance)
	if not channel:IsA("TextChannel") then
		return
	end
	-- Callback properties are not always readable, so a failed read means "can't tell" and we bind.
	local readable, existing = pcall(function()
		return channel.ShouldDeliverCallback
	end)
	if readable and existing ~= nil then
		warn(
			`[ChatGuard] {channel.Name} already has a ShouldDeliverCallback; not touching it. `
				.. `Call ChatGuard's observe() from your own callback instead.`
		)
		return
	end
	channel.ShouldDeliverCallback = observe
end

local channels = TextChatService:WaitForChild("TextChannels")
for _, channel in channels:GetChildren() do
	hookChannel(channel)
end
channels.ChildAdded:Connect(hookChannel)

-- ── Send ────────────────────────────────────────────────────────────────────────────────────────
local function flush()
	if #queue == 0 then
		return
	end
	local batch = queue
	queue = {}

	local ok, token = pcall(function()
		return HttpService:GetSecret(TOKEN_SECRET_NAME)
	end)
	if not ok then
		-- Secrets only resolve in a published experience, so this is expected in Studio.
		warn(`[ChatGuard] secret "{TOKEN_SECRET_NAME}" unavailable; dropped {#batch} message(s)`)
		return
	end

	local subject, childId = watchedChild()
	local payload = {
		universeId = tostring(game.GameId),
		placeId = tostring(game.PlaceId),
		jobId = game.JobId,
		subject = subject,
		childId = childId,
		-- Replay guards. A fresh nonce per attempt, so a retry is a new batch to the backend and a
		-- captured request cannot be sent again; sentAt must be within the backend's clock skew.
		nonce = HttpService:GenerateGUID(false),
		sentAt = DateTime.now():ToIsoDate(),
		messages = batch,
	}

	local sent, result = pcall(function()
		return HttpService:RequestAsync({
			Url = ENDPOINT,
			Method = "POST",
			Headers = { ["Content-Type"] = "application/json", ["x-ingest-token"] = token },
			Body = HttpService:JSONEncode(payload),
		})
	end)
	if not sent then
		-- Never retry forever and never log the chat text: a dropped batch is better than a leak.
		warn(`[ChatGuard] post failed, dropped {#batch} message(s): {result}`)
		return
	end
	if not result.Success then
		warn(`[ChatGuard] backend returned {result.StatusCode}, dropped {#batch} message(s)`)
	end
end

task.spawn(function()
	while true do
		task.wait(FLUSH_SECONDS)
		flush()
	end
end)

game:BindToClose(function()
	flush()
end)
