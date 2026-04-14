import type { Conn } from '../ws/conn.js';
import { Opcode } from '../protocol/opcodes.js';
import { pool } from '../db.js';

export async function handleGetProfile(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as { user_id?: string };
  const targetId = data.user_id ?? conn.userId!;

  const isSelf = !data.user_id || data.user_id === conn.userId;

  const result = await pool.query(
    `SELECT id, username, avatar_url, created_at, saved_chat_id
     FROM users WHERE id = $1`,
    [targetId]
  );

  if (result.rows.length === 0) {
    conn.sendError('User not found');
    return;
  }

  const row = result.rows[0] as {
    id: string;
    username: string;
    avatar_url: string | null;
    created_at: string;
    saved_chat_id: string | null;
  };

  conn.send(Opcode.PROFILE, {
    user_id: row.id,
    username: row.username,
    avatar_url: row.avatar_url,
    created_at: row.created_at,
    // Отдаём saved_chat_id только самому пользователю
    ...(isSelf ? { saved_chat_id: row.saved_chat_id } : {}),
  });
}

export async function handleUpdateProfile(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as { username?: string; avatar_url?: string };
  const userId = conn.userId!;

  if (!data.username && !data.avatar_url) {
    conn.sendError('Nothing to update');
    return;
  }

  const updates: string[] = [];
  const values: unknown[] = [];
  let idx = 1;

  if (data.username) {
    updates.push(`username = $${idx++}`);
    values.push(data.username);
  }
  if (data.avatar_url) {
    updates.push(`avatar_url = $${idx++}`);
    values.push(data.avatar_url);
  }

  values.push(userId);

  try {
    await pool.query(
      `UPDATE users SET ${updates.join(', ')} WHERE id = $${idx}`,
      values
    );

    // Return updated profile
    await handleGetProfile(conn, { user_id: userId });
  } catch (err) {
    const pgErr = err as { code?: string };
    if (pgErr.code === '23505') {
      conn.sendError('Username already taken');
    } else {
      console.error('[profile] Update error:', err);
      conn.sendError('Failed to update profile');
    }
  }
}
