import type { Conn } from '../ws/conn.js';
import { Opcode } from '../protocol/opcodes.js';
import { pool } from '../db.js';

export async function handleGetChats(
  conn: Conn,
  _payload: unknown
): Promise<void> {
  const userId = conn.userId!;
  console.log(`[chats] GET_CHATS user=${userId}`);

  const result = await pool.query(
    `SELECT
       c.id,
       c.type,
       c.created_at,
       -- For group chats use the chat's own name/avatar;
       -- for personal chats use the other member's name/avatar.
       CASE WHEN c.type = 'personal' THEN other_user.username ELSE c.name       END AS name,
       CASE WHEN c.type = 'personal' THEN other_user.avatar_url ELSE c.avatar_url END AS avatar_url,
       m.text       AS last_message_text,
       m.media_url  AS last_message_media,
       m.from_id    AS last_message_from,
       m.created_at AS last_message_at,
       u_sender.username AS last_message_sender,
       (
         SELECT COUNT(*)
         FROM messages msg
         WHERE msg.chat_id = c.id
           AND msg.seq > COALESCE(cm.last_read_seq, 0)
           AND msg.from_id != $1
       ) AS unread_count
     FROM chats c
     JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = $1
     -- Last message (one lateral per chat, no extra round-trips)
     LEFT JOIN LATERAL (
       SELECT text, media_url, from_id, created_at
       FROM messages
       WHERE chat_id = c.id
       ORDER BY seq DESC
       LIMIT 1
     ) m ON true
     LEFT JOIN users u_sender ON u_sender.id = m.from_id
     -- Other member for personal chats (one lateral, no N+1)
     LEFT JOIN LATERAL (
       SELECT u.username, u.avatar_url
       FROM chat_members cm2
       JOIN users u ON u.id = cm2.user_id
       WHERE cm2.chat_id = c.id AND cm2.user_id != $1
       LIMIT 1
     ) other_user ON c.type = 'personal'
     WHERE cm.user_id = $1
     ORDER BY
       CASE WHEN c.type = 'saved' THEN 0 ELSE 1 END ASC,
       COALESCE(m.created_at, c.created_at) DESC`,
    [userId]
  );

  const chats = result.rows.map((row) => {
    const r = row as {
      id: string;
      type: string;
      name: string | null;
      avatar_url: string | null;
      created_at: string;
      last_message_text: string | null;
      last_message_media: string | null;
      last_message_from: string | null;
      last_message_at: string | null;
      last_message_sender: string | null;
      unread_count: string;
    };

    return {
      chat_id: r.id,
      type: r.type,
      name: r.name,
      avatar_url: r.avatar_url,
      created_at: r.created_at,
      last_message: (r.last_message_text || r.last_message_media)
        ? {
            text: r.last_message_text,
            media_url: r.last_message_media,
            from_id: r.last_message_from,
            sender_username: r.last_message_sender,
            created_at: r.last_message_at,
          }
        : null,
      unread_count: parseInt(r.unread_count ?? '0', 10),
    };
  });

  console.log(`[chats] CHATS_LIST user=${userId} count=${chats.length} unread_total=${chats.reduce((s, c) => s + c.unread_count, 0)}`);
  conn.send(Opcode.CHATS_LIST, { chats });
}

export async function handleGetHistory(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as {
    chat_id?: string;
    before_seq?: number;
    after_seq?: number;
    limit?: number;
    direction?: 'older' | 'newer';
  };

  if (!data.chat_id) {
    conn.sendError('Missing chat_id');
    return;
  }

  const userId = conn.userId!;
  console.log(`[chats] GET_HISTORY user=${userId} chat=${data.chat_id} before_seq=${data.before_seq ?? 'none'} limit=${data.limit ?? 50}`);

  // Validate membership
  const memberCheck = await pool.query(
    `SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2`,
    [data.chat_id, userId]
  );

  if (memberCheck.rows.length === 0) {
    conn.sendError('Not a member of this chat');
    return;
  }

  const limit = Math.min(data.limit ?? 50, 100);
  const direction = data.direction ?? (data.after_seq ? 'newer' : 'older');
  
  // For 'older', we fetch messages before before_seq (defaults to MAX_SAFE_INTEGER).
  // For 'newer', we fetch messages after after_seq (defaults to 0).
  const refSeq = direction === 'older'
    ? (data.before_seq ?? Number.MAX_SAFE_INTEGER)
    : (data.after_seq ?? 0);

  // Отмечаем все сообщения как прочитанные (обновляем last_read_seq),
  // но только при первичной загрузке (нет ни before_seq, ни after_seq)
  if (!data.before_seq && !data.after_seq) {
    console.log(`[chats] marking read: chat=${data.chat_id} user=${userId}`);
    await pool.query(
      `UPDATE chat_members
       SET last_read_seq = COALESCE((SELECT MAX(seq) FROM messages WHERE chat_id = $1), 0)
       WHERE chat_id = $1 AND user_id = $2`,
      [data.chat_id, userId]
    );
  }

  const operator = direction === 'older' ? '<' : '>';
  const order = direction === 'older' ? 'DESC' : 'ASC';

  const result = await pool.query(
    `SELECT m.id, m.chat_id, m.from_id, m.text, m.media_url, m.created_at, m.seq,
            m.is_deleted, m.edited_at,
            u.username AS sender_username, u.avatar_url AS sender_avatar_url,
            m.reply_to_id,
            ru.username  AS reply_from_username,
            rm.text      AS reply_text,
            rm.media_url AS reply_media_url
     FROM messages m
     JOIN users u ON u.id = m.from_id
     LEFT JOIN messages rm ON rm.id = m.reply_to_id
     LEFT JOIN users    ru ON ru.id = rm.from_id
     WHERE m.chat_id = $1 AND m.seq ${operator} $2
     ORDER BY m.seq ${order}
     LIMIT $3`,
    [data.chat_id, refSeq, limit]
  );

  const messages = result.rows.map((row) => {
    const r = row as {
      id: string;
      chat_id: string;
      from_id: string;
      text: string | null;
      media_url: string | null;
      created_at: string;
      seq: string;
      is_deleted: boolean;
      edited_at: string | null;
      sender_username: string;
      sender_avatar_url: string | null;
      reply_to_id: string | null;
      reply_from_username: string | null;
      reply_text: string | null;
      reply_media_url: string | null;
    };
    return {
      msg_id: r.id,
      chat_id: r.chat_id,
      from_id: r.from_id,
      text: r.is_deleted ? null : r.text,
      media_url: r.is_deleted ? null : r.media_url,
      is_deleted: r.is_deleted,
      edited_at: r.edited_at,
      created_at: r.created_at,
      seq: parseInt(r.seq, 10),
      sender_username: r.sender_username,
      sender_avatar_url: r.sender_avatar_url,
      reply_to: r.reply_to_id ? {
        id: r.reply_to_id,
        from_username: r.reply_from_username,
        text: r.reply_text,
        media_url: r.reply_media_url,
      } : null,
    };
  });

  console.log(`[chats] HISTORY chat=${data.chat_id} user=${userId} dir=${direction} returned=${messages.length} msgs`);
  conn.send(Opcode.HISTORY, { chat_id: data.chat_id, direction, messages });
}
