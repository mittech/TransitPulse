-- Atomically reconciles H3 Res-8 counters from authoritative online set & per-bus hex keys.
-- KEYS[1] = onlineSetKey  (tp:buses:online)
-- KEYS[2] = h3CountsKey   (tp:h3:res8:counts)
-- ARGV[1] = busH3Prefix   (tp:bus:h3:)

local onlineSetKey = KEYS[1]
local h3CountsKey = KEYS[2]
local busH3Prefix = ARGV[1]

local onlineIds = redis.call('SMEMBERS', onlineSetKey)
local expected = {}

for _, busId in ipairs(onlineIds) do
  local hex = redis.call('GET', busH3Prefix .. busId)
  if hex and hex ~= "" then
    expected[hex] = (expected[hex] or 0) + 1
  end
end

local currentRaw = redis.call('HGETALL', h3CountsKey)
local current = {}
local totalBefore = 0
local repairedCells = 0
local removedOrphanCells = 0

for i = 1, #currentRaw, 2 do
  local hex = currentRaw[i]
  local cnt = tonumber(currentRaw[i + 1]) or 0
  current[hex] = cnt
  totalBefore = totalBefore + cnt

  local exp = expected[hex]
  if not exp or exp <= 0 then
    redis.call('HDEL', h3CountsKey, hex)
    removedOrphanCells = removedOrphanCells + 1
  elseif exp ~= cnt then
    redis.call('HSET', h3CountsKey, hex, tostring(exp))
    repairedCells = repairedCells + 1
  end
end

local totalAfter = 0
for hex, exp in pairs(expected) do
  if exp > 0 then
    totalAfter = totalAfter + exp
    if current[hex] == nil then
      redis.call('HSET', h3CountsKey, hex, tostring(exp))
      repairedCells = repairedCells + 1
    end
  end
end

return { #onlineIds, repairedCells, removedOrphanCells, totalBefore, totalAfter }
