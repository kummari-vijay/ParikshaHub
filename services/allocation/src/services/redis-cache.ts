import type { Redis } from 'ioredis';
import type { CacheAndRateLimiter } from './admit-card-service.js';

export class RedisCacheAndRateLimiter implements CacheAndRateLimiter {
  constructor(private readonly redis: Redis) {}

  async get(key: string): Promise<string | null> {
    const val = await this.redis.get(key);
    return val === '' ? null : val;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, value, 'EX', ttlSeconds);
  }

  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    const count = await this.redis.incr(key);
    if (count === 1) {
      await this.redis.expire(key, ttlSeconds);
    }
    return count;
  }
}
