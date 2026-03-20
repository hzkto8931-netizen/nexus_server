import { Redis } from 'ioredis';
import { config } from './config.js';

export const redis = new Redis(config.redisUrl);
export const redisSub = new Redis(config.redisUrl);
export const redisPub = new Redis(config.redisUrl);

/* ── seq tracking (no TTL) ── */

export async function getLastSeq(sessionId: string): Promise<bigint> {
  const val = await redis.get(`seq:${sessionId}`);
  return val ? BigInt(val) : 0n;
}

export async function setLastSeq(sessionId: string, seq: bigint): Promise<void> {
  // TTL 24h — cleans up stale sessions automatically
  await redis.set(`seq:${sessionId}`, seq.toString(), 'EX', 86400);
}

/* ── session management ── */

export async function storeSession(sessionId: string, userId: string): Promise<void> {
  await redis.set(`session:${sessionId}`, userId);
}

export async function deleteSession(sessionId: string): Promise<void> {
  await redis.del(`session:${sessionId}`);
  await redis.del(`seq:${sessionId}`);
}

/* ── rate limiting (sliding window) ── */

export async function checkUserRateLimit(userId: string, payloadSize: number): Promise<boolean> {
  const now = Date.now();
  const windowMs = 1000;
  const pipe = redis.pipeline();

  // Message count rate limit: 10 msg/sec
  const msgKey = `rl:msg:${userId}`;
  pipe.zremrangebyscore(msgKey, 0, now - windowMs);
  pipe.zadd(msgKey, now.toString(), `${now}:${Math.random()}`);
  pipe.zcard(msgKey);
  pipe.pexpire(msgKey, windowMs);

  // Payload size rate limit: 50KB/sec
  const sizeKey = `rl:sz:${userId}`;
  pipe.zremrangebyscore(sizeKey, 0, now - windowMs);
  pipe.zadd(sizeKey, now.toString(), `${now}:${payloadSize}`);

  const results = await pipe.exec();
  if (!results) return false;

  // result[2] is zcard for message count
  const msgCount = results[2]?.[1] as number;
  if (msgCount > 10) return false;

  // calc total payload in window
  const sizeMembers = await redis.zrangebyscore(sizeKey, now - windowMs, '+inf');
  let totalSize = 0;
  for (const member of sizeMembers) {
    const parts = member.split(':');
    totalSize += parseInt(parts[1] ?? '0', 10);
  }
  if (totalSize > 50 * 1024) return false;

  await redis.pexpire(sizeKey, windowMs);
  return true;
}

export async function checkIpRateLimit(ip: string): Promise<boolean> {
  const now = Date.now();
  const windowMs = 60_000; // 1 minute
  const key = `rl:ip:${ip}`;

  const pipe = redis.pipeline();
  pipe.zremrangebyscore(key, 0, now - windowMs);
  pipe.zadd(key, now.toString(), `${now}:${Math.random()}`);
  pipe.zcard(key);
  pipe.pexpire(key, windowMs);

  const results = await pipe.exec();
  if (!results) return false;

  const count = results[2]?.[1] as number;
  return count <= 20;
}

/// Auth-specific rate limit: max 10 attempts per 15 minutes per IP.
export async function checkAuthRateLimit(ip: string): Promise<boolean> {
  const now = Date.now();
  const windowMs = 15 * 60_000; // 15 minutes
  const key = `rl:auth:${ip}`;

  const pipe = redis.pipeline();
  pipe.zremrangebyscore(key, 0, now - windowMs);
  pipe.zadd(key, now.toString(), `${now}:${Math.random()}`);
  pipe.zcard(key);
  pipe.pexpire(key, windowMs);

  const results = await pipe.exec();
  if (!results) return false;

  const count = results[2]?.[1] as number;
  return count <= 10;
}
