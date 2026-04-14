import type { Conn } from '../ws/conn.js';
import { Opcode } from '../protocol/opcodes.js';
import { pool } from '../db.js';
import { redisPub } from '../redis.js';
import { uuidv7 } from 'uuidv7';

export async function handleSendMessage(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as {
    chat_id?: string;
    text?: string;
    tmp_id?: string;
    media_url?: string;
    reply_to_id?: string;
  };


  console.log(`[message] SEND from=${conn.userId} chat=${data.chat_id} tmp_id=${data.tmp_id} has_text=${!!data.text} has_media=${!!data.media_url} has_reply=${!!data.reply_to_id}`);

  if (!data.chat_id || !data.tmp_id || (!data.text && !data.media_url && !data.reply_to_id)) {
    console.warn(`[message] Invalid payload from=${conn.userId}:`, JSON.stringify(data));
    conn.sendError('Invalid message payload');
    return;
  }

  // Always use server-side userId, never trust client
  const fromId = conn.userId!;

  // Fetch sender info once
  const userRow = await pool.query(`SELECT username, avatar_url FROM users WHERE id = $1`, [fromId]);
  const senderUsername = (userRow.rows[0] as { username: string; avatar_url: string | null })?.username ?? 'unknown';
  const senderAvatarUrl = (userRow.rows[0] as { username: string; avatar_url: string | null })?.avatar_url ?? null;

  // Validate user is member of chat
  const memberCheck = await pool.query(
    `SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2`,
    [data.chat_id, fromId]
  );

  if (memberCheck.rows.length === 0) {
    console.warn(`[message] user=${fromId} not a member of chat=${data.chat_id}`);
    conn.sendError('Not a member of this chat');
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Lock the chat row to serialize message inserts and prevent race conditions for seq
    await client.query(`SELECT id FROM chats WHERE id = $1 FOR UPDATE`, [data.chat_id]);

    const seqResult = await client.query(
      `SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM messages WHERE chat_id = $1`,
      [data.chat_id]
    );
    const nextSeq = Number(seqResult.rows[0].next_seq);

    const msgId = uuidv7();
    const now = new Date().toISOString();

    // Validate reply_to_id belongs to the same chat
    let replyToId: string | null = null;
    if (data.reply_to_id) {
      const replyCheck = await client.query(
        `SELECT id FROM messages WHERE id = $1 AND chat_id = $2`,
        [data.reply_to_id, data.chat_id]
      );
      if (replyCheck.rows.length > 0) replyToId = data.reply_to_id;
    }

    await client.query(
      `INSERT INTO messages (id, chat_id, from_id, text, media_url, created_at, seq, reply_to_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [msgId, data.chat_id, fromId, data.text ?? null, data.media_url ?? null, now, nextSeq, replyToId]
    );

    await client.query('COMMIT');
    console.log(`[message] SAVED msg_id=${msgId} seq=${nextSeq} chat=${data.chat_id} from=${fromId}`);

    // Fetch quoted message snippet if reply
    let replySnippet: { id: string; from_username: string; text: string | null; media_url: string | null } | null = null;
    if (replyToId) {
      const replyRow = await pool.query(
        `SELECT m.id, u.username as from_username, m.text, m.media_url
         FROM messages m JOIN users u ON u.id = m.from_id
         WHERE m.id = $1`,
        [replyToId]
      );
      if (replyRow.rows.length > 0) replySnippet = replyRow.rows[0] as typeof replySnippet;
    }

    // Respond to sender with tmp_id → msg_id mapping
    conn.send(Opcode.INCOMING_MSG, {
      msg_id: msgId,
      chat_id: data.chat_id,
      from_id: fromId,
      sender_username: senderUsername,
      sender_avatar_url: senderAvatarUrl,
      text: data.text ?? null,
      media_url: data.media_url ?? null,
      created_at: now,
      seq: nextSeq,
      tmp_id: data.tmp_id,
      reply_to: replySnippet,
    });

    // Fan-out: get all other chat members and publish to their Redis channels
    const membersResult = await pool.query(
      `SELECT user_id FROM chat_members WHERE chat_id = $1 AND user_id != $2`,
      [data.chat_id, fromId]
    );

    const incomingMsg = {
      msg_id: msgId,
      chat_id: data.chat_id,
      from_id: fromId,
      sender_username: senderUsername,
      sender_avatar_url: senderAvatarUrl,
      text: data.text ?? null,
      media_url: data.media_url ?? null,
      created_at: now,
      seq: nextSeq,
      reply_to: replySnippet,
    };

    console.log(`[message] FANOUT msg_id=${msgId} to ${membersResult.rows.length} member(s)`);
    for (const row of membersResult.rows) {
      const memberId = (row as { user_id: string }).user_id;
      console.log(`[message] -> publish user:${memberId}`);
      await redisPub.publish(
        `user:${memberId}`,
        JSON.stringify(incomingMsg)
      );
    }
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[message] Error sending message:', err);
    conn.sendError('Failed to send message');
  } finally {
    client.release();
  }
}
