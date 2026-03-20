import type { Conn } from '../ws/conn.js';
import { Opcode } from '../protocol/opcodes.js';
import { pool } from '../db.js';
import { uuidv7 } from 'uuidv7';
import { redisPub } from '../redis.js';

/* ── GROUP_INVITE: inviter sends invite to a contact ── */
export async function handleGroupInvite(conn: Conn, payload: unknown): Promise<void> {
  const data = payload as { chat_id?: string; invitee_id?: string };
  if (!data.chat_id || !data.invitee_id) {
    conn.sendError('Missing chat_id or invitee_id');
    return;
  }

  const inviterId = conn.userId!;

  // Must be a member of the chat
  const memberCheck = await pool.query(
    `SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2`,
    [data.chat_id, inviterId]
  );
  if (memberCheck.rows.length === 0) {
    conn.sendError('Not a member of this chat');
    return;
  }

  // Invitee must not already be a member
  const alreadyMember = await pool.query(
    `SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2`,
    [data.chat_id, data.invitee_id]
  );
  if (alreadyMember.rows.length > 0) {
    conn.sendError('User is already a member');
    return;
  }

  // No pending invite already
  const existing = await pool.query(
    `SELECT 1 FROM group_invites WHERE chat_id = $1 AND invitee_id = $2 AND status = 'pending'`,
    [data.chat_id, data.invitee_id]
  );
  if (existing.rows.length > 0) {
    conn.sendError('Invite already pending');
    return;
  }

  const inviteId = uuidv7();
  await pool.query(
    `INSERT INTO group_invites (id, chat_id, inviter_id, invitee_id) VALUES ($1, $2, $3, $4)`,
    [inviteId, data.chat_id, inviterId, data.invitee_id]
  );

  // Get chat and inviter info
  const chatRow = await pool.query(`SELECT name, type FROM chats WHERE id = $1`, [data.chat_id]);
  const inviterRow = await pool.query(`SELECT username FROM users WHERE id = $1`, [inviterId]);

  const chatName = (chatRow.rows[0] as { name: string | null; type: string })?.name ?? 'Group';
  const inviterUsername = (inviterRow.rows[0] as { username: string })?.username ?? 'Someone';

  // Notify invitee via Redis
  await redisPub.publish(
    `user:${data.invitee_id}`,
    JSON.stringify({
      __type: 'group_invite',
      invite_id: inviteId,
      chat_id: data.chat_id,
      chat_name: chatName,
      inviter_id: inviterId,
      inviter_username: inviterUsername,
    })
  );

  conn.send(Opcode.GROUP_INVITE, { ok: true, invite_id: inviteId });
}

/* ── INVITE_RESPONSE: invitee accepts or declines ── */
export async function handleInviteResponse(conn: Conn, payload: unknown): Promise<void> {
  const data = payload as { invite_id?: string; accepted?: boolean };
  if (!data.invite_id || data.accepted === undefined) {
    conn.sendError('Missing invite_id or accepted');
    return;
  }

  const userId = conn.userId!;

  const inviteResult = await pool.query(
    `SELECT id, chat_id, inviter_id, status FROM group_invites WHERE id = $1 AND invitee_id = $2`,
    [data.invite_id, userId]
  );

  if (inviteResult.rows.length === 0) {
    conn.sendError('Invite not found');
    return;
  }

  const invite = inviteResult.rows[0] as {
    id: string;
    chat_id: string;
    inviter_id: string;
    status: string;
  };

  if (invite.status !== 'pending') {
    conn.sendError('Invite already responded to');
    return;
  }

  const newStatus = data.accepted ? 'accepted' : 'declined';

  await pool.query(
    `UPDATE group_invites SET status = $1 WHERE id = $2`,
    [newStatus, invite.id]
  );

  if (data.accepted) {
    // Add to chat
    await pool.query(
      `INSERT INTO chat_members (chat_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [invite.chat_id, userId]
    );
  }

  conn.send(Opcode.INVITE_RESPONSE, { ok: true, accepted: data.accepted, chat_id: invite.chat_id });
}
