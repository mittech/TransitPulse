-- Atomically marks a bus OFFLINE if its presence TTL has expired and decrements its H3 hex counter.
-- KEYS[1] = liveKey        (tp:bus:live:{busId})
-- KEYS[2] = ttlKey         (tp:bus:ttl:{busId})
-- KEYS[3] = onlineSetKey   (tp:buses:online)
-- KEYS[4] = busHexKey      (tp:bus:h3:{busId})
-- KEYS[5] = h3CountsKey    (tp:h3:res8:counts)
--
-- ARGV[1] = busId

local liveKey = KEYS[1]
local ttlKey = KEYS[2]
local onlineSetKey = KEYS[3]
local busHexKey = KEYS[4]
local h3CountsKey = KEYS[5]
local busId = ARGV[1]

-- Race guard: if TTL was refreshed by an incoming ping right before sweeper ran, abort.
if redis.call('EXISTS', ttlKey) == 1 then
  return { 0, "", -1 }
end

local wasOnline = redis.call('SREM', onlineSetKey, busId)
local prevHex = redis.call('GET', busHexKey)
local remainingCount = -1
local prevHexFinal = ""

if prevHex then
  prevHexFinal = prevHex
  local decremented = redis.call('HINCRBY', h3CountsKey, prevHex, -1)
  if decremented <= 0 then
    redis.call('HDEL', h3CountsKey, prevHex)
    remainingCount = 0
  else
    remainingCount = decremented
  end
  redis.call('DEL', busHexKey)
end

if redis.call('EXISTS', liveKey) == 1 then
  redis.call('HSET', liveKey, 'status', 'OFFLINE')
end

if wasOnline == 0 and prevHexFinal == "" then
  return { 0, "", -1 }
end

return { 1, prevHexFinal, remainingCount }
