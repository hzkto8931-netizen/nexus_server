import type { Conn } from '../ws/conn.js';
import { Opcode } from '../protocol/opcodes.js';
import { pool } from '../db.js';
import { redisPub } from '../redis.js';

// ── Clear history for self only ───────────────────────────────────────────────
// Soft-delete: мы не удаляем физически — просто запоминаем до какого seq
// пользователь очистил историю. Но для простоты — физическое удаление только
// из локального кэша клиента, на сервере оставляем (история видна новым участникам).
// Для "для себя" — просто уведомляем клиента очистить локально.

export async function handleClearHistory(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as { chat_id?: string };
  if (!data.chat_id) { conn.sendError('Missing chat_id'); return; }

  const userId = conn.userId!;

  const memberCheck = await pool.query(
    `SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2`,
    [data.chat_id, userId]
  );
  if (memberCheck.rows.length === 0) {
    conn.sendError('Not a member of this chat');
    return;
  }

  console.log(`[clear] CLEAR_HISTORY user=${userId} chat=${data.chat_id} (self only)`);

  // Отправляем подтверждение только инициатору — клиент сам очистит локальный кэш
  conn.send(Opcode.HISTORY_CLEARED, {
    chat_id: data.chat_id,
    for_all: false,
  });
}

// ── Clear history for all members ────────────────────────────────────────────
// Физически удаляем все сообщения в чате — реальное время через Redis fan-out.

export async function handleClearHistoryForAll(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as { chat_id?: string };
  if (!data.chat_id) { conn.sendError('Missing chat_id'); return; }

  const userId = conn.userId!;

  const memberCheck = await pool.query(
    `SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2`,
    [data.chat_id, userId]
  );
  if (memberCheck.rows.length === 0) {
    conn.sendError('Not a member of this chat');
    return;
  }

  console.log(`[clear] CLEAR_HISTORY_FOR_ALL user=${userId} chat=${data.chat_id}`);

  // Физически удаляем все сообщения
  await pool.query(
    `DELETE FROM messages WHERE chat_id = $1`,
    [data.chat_id]
  );

  // Сбрасываем last_read_seq для всех участников
  await pool.query(
    `UPDATE chat_members SET last_read_seq = 0 WHERE chat_id = $1`,
    [data.chat_id]
  );

  const event = {
    chat_id: data.chat_id,
    cleared_by: userId,
    for_all: true,
    __type: 'history_cleared',
  };

  // Уведомляем инициатора
  conn.send(Opcode.HISTORY_CLEARED, event);

  // Fan-out всем остальным участникам
  const membersResult = await pool.query(
    `SELECT user_id FROM chat_members WHERE chat_id = $1 AND user_id != $2`,
    [data.chat_id, userId]
  );

  for (const row of membersResult.rows) {
    const memberId = (row as { user_id: string }).user_id;
    await redisPub.publish(`user:${memberId}`, JSON.stringify(event));
  }
}
