import IORedis from 'ioredis';

let sharedRedis: IORedis | null = null;
let redisReady = false;
let initAttempted = false;

/**
 * Returns a shared IORedis client when REDIS_URL is configured (supporting
 * Upstash `rediss://` TLS). Never throws on startup so local/sandbox runs
 * gracefully fall back to the TTL-aware in-memory store.
 */
export function getRedisClient(): IORedis | null {
  if (sharedRedis) return sharedRedis;
  if (initAttempted) return null;
  initAttempted = true;

  const url = process.env.REDIS_URL?.trim();
  if (!url) {
    return null;
  }

  const useTls = url.startsWith('rediss://');
  const client = new IORedis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
    ...(useTls ? { tls: {} } : {}),
    retryStrategy: (times) => Math.min(times * 500, 10_000),
  });

  client.on('ready', () => {
    redisReady = true;
  });

  client.on('error', (err) => {
    redisReady = false;
    if (process.env.NODE_ENV !== 'test') {
      console.warn('[Redis] Connection error (falling back if offline):', err.message);
    }
  });

  client.on('close', () => {
    redisReady = false;
  });

  sharedRedis = client;
  return sharedRedis;
}

/**
 * Connects the shared Redis client (bounded by `timeoutMs`) so Socket.io
 * adapter and BullMQ workers see accurate readiness at startup.
 */
export async function connectRedis(timeoutMs = 3000): Promise<IORedis | null> {
  const client = getRedisClient();
  if (!client) return null;
  if (redisReady) return client;

  try {
    await Promise.race([
      client.connect(),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  } catch {
    redisReady = false;
  }
  return client;
}

export function isRedisReady(): boolean {
  return redisReady && sharedRedis !== null;
}

/**
 * Lightweight Key-Value + List abstraction backed by Redis when connected,
 * or a TTL-aware in-memory store when Redis is absent (dev / judge sandbox).
 */
class ResilientStore {
  private memKV = new Map<string, { value: string; expiresAt: number }>();
  private memLists = new Map<string, { items: string[]; expiresAt: number }>();
  private memHashes = new Map<string, { fields: Record<string, string>; expiresAt: number }>();

  private isExpired(expiresAt: number): boolean {
    return expiresAt > 0 && Date.now() > expiresAt;
  }

  async get(key: string): Promise<string | null> {
    if (isRedisReady()) {
      return sharedRedis!.get(key);
    }
    const entry = this.memKV.get(key);
    if (!entry) return null;
    if (this.isExpired(entry.expiresAt)) {
      this.memKV.delete(key);
      return null;
    }
    return entry.value;
  }

  async mget(keys: string[]): Promise<Array<string | null>> {
    if (keys.length === 0) return [];
    if (isRedisReady()) {
      return sharedRedis!.mget(keys);
    }
    return Promise.all(keys.map((k) => this.get(k)));
  }

  async set(
    key: string,
    value: string,
    ttlSeconds?: number,
    nx = false
  ): Promise<boolean> {
    if (isRedisReady()) {
      if (nx && ttlSeconds) {
        const res = await sharedRedis!.set(key, value, 'EX', ttlSeconds, 'NX');
        return res === 'OK';
      }
      if (ttlSeconds) {
        await sharedRedis!.set(key, value, 'EX', ttlSeconds);
        return true;
      }
      if (nx) {
        const res = await sharedRedis!.set(key, value, 'NX');
        return res === 'OK';
      }
      await sharedRedis!.set(key, value);
      return true;
    }

    const existing = await this.get(key);
    if (nx && existing !== null) return false;

    this.memKV.set(key, {
      value,
      expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : 0,
    });
    return true;
  }

  async del(key: string): Promise<void> {
    if (isRedisReady()) {
      await sharedRedis!.del(key);
      return;
    }
    this.memKV.delete(key);
    this.memLists.delete(key);
    this.memHashes.delete(key);
  }

  async rpush(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (isRedisReady()) {
      const pipe = sharedRedis!.pipeline();
      pipe.rpush(key, value);
      if (ttlSeconds) pipe.expire(key, ttlSeconds);
      await pipe.exec();
      return;
    }

    const existing = this.memLists.get(key);
    const list =
      existing && !this.isExpired(existing.expiresAt) ? existing.items : [];
    list.push(value);
    this.memLists.set(key, {
      items: list,
      expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : 0,
    });
  }

  async lrange(key: string, start: number, stop: number): Promise<string[]> {
    if (isRedisReady()) {
      return sharedRedis!.lrange(key, start, stop);
    }
    const entry = this.memLists.get(key);
    if (!entry || this.isExpired(entry.expiresAt)) {
      this.memLists.delete(key);
      return [];
    }
    const end = stop < 0 ? entry.items.length + stop + 1 : stop + 1;
    return entry.items.slice(start, end);
  }

  async hset(
    key: string,
    fields: Record<string, string>,
    ttlSeconds?: number
  ): Promise<void> {
    if (isRedisReady()) {
      const pipe = sharedRedis!.pipeline();
      pipe.hset(key, fields);
      if (ttlSeconds) pipe.expire(key, ttlSeconds);
      await pipe.exec();
      return;
    }

    const existing = this.memHashes.get(key);
    const merged =
      existing && !this.isExpired(existing.expiresAt)
        ? { ...existing.fields, ...fields }
        : { ...fields };
    this.memHashes.set(key, {
      fields: merged,
      expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : 0,
    });
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    if (isRedisReady()) {
      return sharedRedis!.hgetall(key);
    }
    const entry = this.memHashes.get(key);
    if (!entry || this.isExpired(entry.expiresAt)) {
      this.memHashes.delete(key);
      return {};
    }
    return { ...entry.fields };
  }
}

export const store = new ResilientStore();
