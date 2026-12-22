import crypto from 'node:crypto';

/** Pub/sub, rate limiting and leader election: Redis when configured, in-memory otherwise. */
export async function createBus(redisUrl) {
  const handlers = [];
  if (!redisUrl) {
    const hits = new Map();
    return {
      distributed: false,
      subscribe: (fn) => handlers.push(fn),
      publish: async (msg) => handlers.forEach((fn) => fn(msg)),
      async allow(key, limit, windowMs) {
        const now = Date.now();
        const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
        const ok = recent.length < limit;
        if (ok) recent.push(now);
        hits.set(key, recent);
        if (hits.size > 50000) hits.clear();
        return ok;
      },
      isLeader: async () => true,
      close: async () => {},
    };
  }
  const { default: Redis } = await import('ioredis');
  const pub = new Redis(redisUrl);
  const sub = new Redis(redisUrl);
  for (const r of [pub, sub]) r.on('error', (e) => console.error('redis', e.message));
  await sub.subscribe('krik');
  sub.on('message', (_c, raw) => handlers.forEach((fn) => fn(JSON.parse(raw))));
  const me = crypto.randomUUID();
  // Sliding-window limiter, atomic inside Redis.
  const LIMIT = `redis.call('ZREMRANGEBYSCORE',KEYS[1],0,ARGV[1]-ARGV[2])
    if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[3]) then return 0 end
    redis.call('ZADD',KEYS[1],ARGV[1],ARGV[4]) redis.call('PEXPIRE',KEYS[1],ARGV[2]) return 1`;
  const LEAD = `if redis.call('GET',KEYS[1])==ARGV[1] then redis.call('PEXPIRE',KEYS[1],8000) return 1 end
    if redis.call('SET',KEYS[1],ARGV[1],'NX','PX',8000) then return 1 end return 0`;
  return {
    distributed: true,
    subscribe: (fn) => handlers.push(fn),
    publish: async (msg) => void (await pub.publish('krik', JSON.stringify(msg))),
    allow: async (key, limit, windowMs) =>
      (await pub.eval(LIMIT, 1, `rl:${key}`, Date.now(), windowMs, limit, crypto.randomUUID())) === 1,
    isLeader: async () => (await pub.eval(LEAD, 1, 'krik:leader', me)) === 1,
    close: async () => { pub.disconnect(); sub.disconnect(); },
  };
}
