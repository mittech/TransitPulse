-- Atomically updates bus live state, presence TTL, online set, and H3 Res-8 hex counters.
-- KEYS[1] = liveKey        (tp:bus:live:{busId})
-- KEYS[2] = ttlKey         (tp:bus:ttl:{busId})
-- KEYS[3] = onlineSetKey   (tp:buses:online)
-- KEYS[4] = busHexKey      (tp:bus:h3:{busId})
-- KEYS[5] = h3CountsKey    (tp:h3:res8:counts)
--
-- ARGV[1]  = busId
-- ARGV[2]  = fleetNumber
-- ARGV[3]  = registrationPlate
-- ARGV[4]  = routeId (or "")
-- ARGV[5]  = routeCode (or "")
-- ARGV[6]  = routeName (or "")
-- ARGV[7]  = tripId (or "")
-- ARGV[8]  = latitude
-- ARGV[9]  = longitude
-- ARGV[10] = speedKmh
-- ARGV[11] = heading
-- ARGV[12] = seq
-- ARGV[13] = newHex
-- ARGV[14] = lastRecordedAt
-- ARGV[15] = lastSeenAt
-- ARGV[16] = ttlSeconds
-- ARGV[17] = isSimulated ("true" | "false")

local liveKey = KEYS[1]
local ttlKey = KEYS[2]
local onlineSetKey = KEYS[3]
local busHexKey = KEYS[4]
local h3CountsKey = KEYS[5]

local busId = ARGV[1]
local newSeq = tonumber(ARGV[12])
local newHex = ARGV[13]
local newRecordedAt = ARGV[14]
local ttlSeconds = tonumber(ARGV[16])

local stored = redis.call('HMGET', liveKey, 'lastRecordedAt', 'seq')
local storedRecordedAt = stored[1]
local storedSeq = tonumber(stored[2])

if storedRecordedAt and storedRecordedAt ~= "" then
  if newRecordedAt < storedRecordedAt or (newRecordedAt == storedRecordedAt and newSeq <= (storedSeq or -1)) then
    return { -1, 0, "", -1, "", -1 }
  end
end

local wasOnline = redis.call('SISMEMBER', onlineSetKey, busId)
local prevHex = redis.call('GET', busHexKey)

local prevHexFinal = ""
local prevHexCount = -1
local newHexCount = -1
local hexChanged = 0

if prevHex and prevHex ~= newHex then
  prevHexFinal = prevHex
  local decremented = redis.call('HINCRBY', h3CountsKey, prevHex, -1)
  if decremented <= 0 then
    redis.call('HDEL', h3CountsKey, prevHex)
    prevHexCount = 0
  else
    prevHexCount = decremented
  end
  newHexCount = redis.call('HINCRBY', h3CountsKey, newHex, 1)
  redis.call('SET', busHexKey, newHex)
  hexChanged = 1
elseif not prevHex then
  newHexCount = redis.call('HINCRBY', h3CountsKey, newHex, 1)
  redis.call('SET', busHexKey, newHex)
  hexChanged = 1
else
  newHexCount = tonumber(redis.call('HGET', h3CountsKey, newHex) or "0")
end

redis.call('HSET', liveKey,
  'busId', busId,
  'fleetNumber', ARGV[2],
  'registrationPlate', ARGV[3],
  'routeId', ARGV[4],
  'routeCode', ARGV[5],
  'routeName', ARGV[6],
  'tripId', ARGV[7],
  'latitude', ARGV[8],
  'longitude', ARGV[9],
  'speedKmh', ARGV[10],
  'heading', ARGV[11],
  'seq', ARGV[12],
  'h3Index', newHex,
  'status', 'ONLINE',
  'lastRecordedAt', ARGV[14],
  'lastSeenAt', ARGV[15],
  'isSimulated', ARGV[17]
)

redis.call('SADD', onlineSetKey, busId)
redis.call('SET', ttlKey, '1', 'EX', ttlSeconds)

local transitionedOnline = 0
if wasOnline == 0 then
  transitionedOnline = 1
end

return {
  transitionedOnline,
  hexChanged,
  prevHexFinal,
  prevHexCount,
  newHex,
  newHexCount
}
