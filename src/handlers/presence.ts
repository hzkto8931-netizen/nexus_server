import type { Conn } from '../ws/conn.js';
import { Opcode } from '../protocol/opcodes.js';
import { pool } from '../db.js';
import { redis, redisPub } from '../redis.js';

const ONLINE_TTL = 35; // seconds — slightly more than ping interval (20s)

export function setUserOnline(userId: string): void {
  void redis.set(`presence:${userId}`, '1', 'EX', ONLINE_TTL);
}

export function clearUserOnline(userId: string): void {
  void redis.del(`presence:${userId}`);
  const now = new Date().toISOString();
  void pool.query(
    `UPDATE users SET last_seen_at = $1 WHERE id = $2`,
    [now, userId]
  ).then(async () => {
    // Fan-out presence_update to all chat members
    const chatsResult = await pool.query(
      `SELECT DISTINCT user_id FROM chat_members
       WHERE chat_id IN (SELECT chat_id FROM chat_members WHERE user_id = $1)
       AND user_id != $1`,
      [userId]
    );
    const event = JSON.stringify({
      __type: 'presence_update',
      user_id: userId,
      online: false,
      last_seen_at: now,
    });
    for (const row of chatsResult.rows) {
      const memberId = (row as { user_id: string }).user_id;
      await redisPub.publish(`user:${memberId}`, event);
    }
  });
}

export function broadcastUserOnline(userId: string): void {
  void pool.query(
    `SELECT DISTINCT user_id FROM chat_members
     WHERE chat_id IN (SELECT chat_id FROM chat_members WHERE user_id = $1)
     AND user_id != $1`,
    [userId]
  ).then(async (chatsResult) => {
    const event = JSON.stringify({
      __type: 'presence_update',
      user_id: userId,
      online: true,
      last_seen_at: null,
    });
    for (const row of chatsResult.rows) {
      const memberId = (row as { user_id: string }).user_id;
      await redisPub.publish(`user:${memberId}`, event);
    }
  });
}

export async function refreshUserOnline(userId: string): Promise<void> {
  await redis.set(`presence:${userId}`, '1', 'EX', ONLINE_TTL);
}

export async function isUserOnline(userId: string): Promise<boolean> {
  const val = await redis.get(`presence:${userId}`);
  return val !== null;
}

// Typing TTL in Redis (seconds) — stops showing "typing" if no update within this time
const TYPING_TTL = 6;

export async function handleTyping(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as { chat_id?: string };
  if (!data.chat_id) return;

  const userId = conn.userId!;

  // Set typing flag in Redis with short TTL
  await redis.set(`typing:${data.chat_id}:${userId}`, '1', 'EX', TYPING_TTL);

  // Get all chat members except sender and fan-out
  const membersResult = await pool.query(
    `SELECT user_id FROM chat_members WHERE chat_id = $1 AND user_id != $2`,
    [data.chat_id, userId]
  );

  // Get sender username for display
  const userRow = await pool.query(
    `SELECT username FROM users WHERE id = $1`, [userId]
  );
  const username = (userRow.rows[0] as { username: string })?.username ?? 'Someone';

  const event = JSON.stringify({
    __type: 'typing',
    chat_id: data.chat_id,
    user_id: userId,
    username,
  });

  for (const row of membersResult.rows) {
    const memberId = (row as { user_id: string }).user_id;
    await redisPub.publish(`user:${memberId}`, event);
  }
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
