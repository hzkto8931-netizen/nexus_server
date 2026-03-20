import type { Conn } from '../ws/conn.js';
import { Opcode } from '../protocol/opcodes.js';
import { pool } from '../db.js';
import { redis } from '../redis.js';

const ONLINE_TTL = 35; // seconds — slightly more than ping interval (20s)

export function setUserOnline(userId: string): void {
  void redis.set(`presence:${userId}`, '1', 'EX', ONLINE_TTL);
}

export function clearUserOnline(userId: string): void {
  void redis.del(`presence:${userId}`);
  // Persist last_seen_at to DB
  void pool.query(
    `UPDATE users SET last_seen_at = NOW() WHERE id = $1`,
    [userId]
  );
}

export async function refreshUserOnline(userId: string): Promise<void> {
  await redis.set(`presence:${userId}`, '1', 'EX', ONLINE_TTL);
}

export async function isUserOnline(userId: string): Promise<boolean> {
  const val = await redis.get(`presence:${userId}`);
  return val !== null;
}

export async function handleGetPresence(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as { user_ids?: string[] };

  if (!Array.isArray(data.user_ids) || data.user_ids.length === 0) {
    conn.sendError('Missing user_ids');
    return;
  }

  // Limit batch size
  const ids = data.user_ids.slice(0, 50);

  const result = await pool.query(
    `SELECT id, last_seen_at FROM users WHERE id = ANY($1)`,
    [ids]
  );

  const presenceList = await Promise.all(
    (result.rows as { id: string; last_seen_at: string | null }[]).map(async (row) => ({
      user_id: row.id,
      online: await isUserOnline(row.id),
      last_seen_at: row.last_seen_at,
    }))
  );

  conn.send(Opcode.PRESENCE, { presence: presenceList });
}
