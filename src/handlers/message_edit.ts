import type { Conn } from '../ws/conn.js';
import { Opcode } from '../protocol/opcodes.js';
import { pool } from '../db.js';
import { redisPub } from '../redis.js';

// ── Edit message ──────────────────────────────────────────────────────────────

export async function handleEditMessage(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as { msg_id?: string; text?: string };
  console.log(`[edit] EDIT user=${conn.userId} msg_id=${data.msg_id}`);

  if (!data.msg_id || !data.text?.trim()) {
    console.warn(`[edit] Invalid edit payload user=${conn.userId}:`, JSON.stringify(data));
    conn.sendError('Invalid edit payload');
    return;
  }

  const userId = conn.userId!;

  const msgRow = await pool.query(
    `SELECT id, chat_id, from_id, is_deleted FROM messages WHERE id = $1`,
    [data.msg_id]
  );

  if (msgRow.rows.length === 0) {
    conn.sendError('Message not found');
    return;
  }

  const msg = msgRow.rows[0] as {
    id: string;
    chat_id: string;
    from_id: string;
    is_deleted: boolean;
  };

  if (msg.from_id !== userId) {
    console.warn(`[edit] user=${userId} tried to edit msg=${data.msg_id} owned by ${msg.from_id}`);
    conn.sendError('Cannot edit someone else\'s message');
    return;
  }

  if (msg.is_deleted) {
    console.warn(`[edit] user=${userId} tried to edit deleted msg=${data.msg_id}`);
    conn.sendError('Cannot edit deleted message');
    return;
  }

  const now = new Date().toISOString();

  await pool.query(
    `UPDATE messages SET text = $1, edited_at = $2 WHERE id = $3`,
    [data.text.trim(), now, data.msg_id]
  );

  const event = {
    msg_id: data.msg_id,
    chat_id: msg.chat_id,
    text: data.text.trim(),
    edited_at: now,
    __type: 'message_edited',
  };

  console.log(`[edit] EDITED msg_id=${data.msg_id} chat=${msg.chat_id}`);
  conn.send(Opcode.MESSAGE_EDITED, event);

  const membersResult = await pool.query(
    `SELECT user_id FROM chat_members WHERE chat_id = $1 AND user_id != $2`,
    [msg.chat_id, userId]
  );

  for (const row of membersResult.rows) {
    const memberId = (row as { user_id: string }).user_id;
    console.log(`[edit] -> fanout edit to user:${memberId}`);
    await redisPub.publish(`user:${memberId}`, JSON.stringify(event));
  }
}

// ── Delete message ────────────────────────────────────────────────────────────

export async function handleDeleteMessage(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as { msg_id?: string };
  console.log(`[delete] DELETE user=${conn.userId} msg_id=${data.msg_id}`);

  if (!data.msg_id) {
    console.warn(`[delete] Missing msg_id from user=${conn.userId}`);
    conn.sendError('Missing msg_id');
    return;
  }

  const userId = conn.userId!;

  const msgRow = await pool.query(
    `SELECT id, chat_id, from_id, is_deleted FROM messages WHERE id = $1`,
    [data.msg_id]
  );

  if (msgRow.rows.length === 0) {
    conn.sendError('Message not found');
    return;
  }

  const msg = msgRow.rows[0] as {
    id: string;
    chat_id: string;
    from_id: string;
    is_deleted: boolean;
  };

  if (msg.from_id !== userId) {
    conn.sendError('Cannot delete someone else\'s message');
    return;
  }

  if (msg.is_deleted) return;

  const now = new Date().toISOString();

  await pool.query(
    `UPDATE messages SET is_deleted = TRUE, text = NULL, media_url = NULL, edited_at = $1
     WHERE id = $2`,
    [now, data.msg_id]
  );

  const event = {
    msg_id: data.msg_id,
    chat_id: msg.chat_id,
    deleted_at: now,
    __type: 'message_deleted',
  };

  conn.send(Opcode.MESSAGE_DELETED, event);

  const membersResult = await pool.query(
    `SELECT user_id FROM chat_members WHERE chat_id = $1 AND user_id != $2`,
    [msg.chat_id, userId]
  );

  for (const row of membersResult.rows) {
    const memberId = (row as { user_id: string }).user_id;
    await redisPub.publish(`user:${memberId}`, JSON.stringify(event));
  }
}

// ── Mark messages as read ─────────────────────────────────────────────────────

export async function handleMarkRead(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as { chat_id?: string; last_seq?: number };
  console.log(`[read] READ_RECEIPT user=${conn.userId} chat=${data.chat_id} last_seq=${data.last_seq}`);

  if (!data.chat_id || data.last_seq == null) {
    console.warn(`[read] Missing fields user=${conn.userId}:`, JSON.stringify(data));
    conn.sendError('Missing chat_id or last_seq');
    return;
  }

  const userId = conn.userId!;
  const now = new Date().toISOString();

  await pool.query(
    `UPDATE chat_members
     SET last_read_seq = GREATEST(last_read_seq, $1),
         last_read_at  = $2
     WHERE chat_id = $3 AND user_id = $4`,
    [data.last_seq, now, data.chat_id, userId]
  );

  const membersResult = await pool.query(
    `SELECT user_id FROM chat_members WHERE chat_id = $1 AND user_id != $2`,
    [data.chat_id, userId]
  );

  const event = {
    chat_id: data.chat_id,
    reader_id: userId,
    last_seq: data.last_seq,
    read_at: now,
    __type: 'read_receipt',
  };

  for (const row of membersResult.rows) {
    const memberId = (row as { user_id: string }).user_id;
    await redisPub.publish(`user:${memberId}`, JSON.stringify(event));
  }
}
