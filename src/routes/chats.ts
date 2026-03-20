import { Router, type Request, type Response } from 'express';
import { uuidv7 } from 'uuidv7';
import { pool } from '../db.js';
import { authMiddleware, type AuthRequest } from '../auth/middleware.js';
import { redisPub } from '../redis.js';

export const chatsRouter = Router();

// GET /chats/:chatId/members — list members of a group chat
chatsRouter.get(
  '/:chatId/members',
  authMiddleware as (req: Request, res: Response, next: () => void) => void,
  async (req: Request, res: Response): Promise<void> => {
    const authReq = req as AuthRequest;
    const { chatId } = req.params as { chatId: string };

    // Must be a member
    const memberCheck = await pool.query(
      `SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2`,
      [chatId, authReq.userId]
    );
    if (memberCheck.rows.length === 0) {
      res.status(403).json({ error: 'Not a member of this chat' });
      return;
    }

    const result = await pool.query(
      `SELECT u.id, u.username, u.avatar_url
       FROM chat_members cm
       JOIN users u ON u.id = cm.user_id
       WHERE cm.chat_id = $1
       ORDER BY cm.joined_at ASC`,
      [chatId]
    );

    const members = result.rows.map((r) => {
      const row = r as { id: string; username: string; avatar_url: string | null };
      return { user_id: row.id, username: row.username, avatar_url: row.avatar_url };
    });

    res.json({ members });
  }
);

// DELETE /chats/:chatId/members/me — leave a group chat
chatsRouter.delete(
  '/:chatId/members/me',
  authMiddleware as (req: Request, res: Response, next: () => void) => void,
  async (req: Request, res: Response): Promise<void> => {
    const authReq = req as AuthRequest;
    const { chatId } = req.params as { chatId: string };

    const memberCheck = await pool.query(
      `SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2`,
      [chatId, authReq.userId]
    );
    if (memberCheck.rows.length === 0) {
      res.status(403).json({ error: 'Not a member of this chat' });
      return;
    }

    await pool.query(
      `DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2`,
      [chatId, authReq.userId]
    );

    res.json({ ok: true });
  }
);

chatsRouter.post(
  '/',
  authMiddleware as (req: Request, res: Response, next: () => void) => void,
  async (req: Request, res: Response): Promise<void> => {
    const authReq = req as AuthRequest;
    if (!authReq.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const { type, member_ids, name } = req.body as {
      type?: string;
      member_ids?: string[];
      name?: string;
    };

    if (!type || (type !== 'personal' && type !== 'group')) {
      res.status(400).json({ error: 'type must be personal or group' });
      return;
    }

    if (!Array.isArray(member_ids) || member_ids.length === 0) {
      res.status(400).json({ error: 'member_ids must be an array with at least one user ID' });
      return;
    }

    const members = new Set(member_ids);
    members.add(authReq.userId);

    // For personal chats: must be exactly 2 members, check for existing chat
    if (type === 'personal') {
      if (members.size !== 2) {
        res.status(400).json({ error: 'Personal chat requires exactly 2 members' });
        return;
      }

      const [userA, userB] = Array.from(members);
      const existing = await pool.query(
        `SELECT c.id FROM chats c
         JOIN chat_members m1 ON m1.chat_id = c.id AND m1.user_id = $1
         JOIN chat_members m2 ON m2.chat_id = c.id AND m2.user_id = $2
         WHERE c.type = 'personal'
         LIMIT 1`,
        [userA, userB]
      );
      if (existing.rows.length > 0) {
        res.status(200).json({
          chat_id: (existing.rows[0] as { id: string }).id,
          type: 'personal',
          already_exists: true,
        });
        return;
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const chatId = uuidv7();
      await client.query(
        `INSERT INTO chats (id, type, name) VALUES ($1, $2, $3)`,
        [chatId, type, name ?? null]
      );

      for (const userId of members) {
        const userCheck = await client.query(`SELECT 1 FROM users WHERE id = $1`, [userId]);
        if (userCheck.rows.length === 0) throw new Error(`User not found: ${userId}`);
        await client.query(
          `INSERT INTO chat_members (chat_id, user_id) VALUES ($1, $2)`,
          [chatId, userId]
        );
      }

      await client.query('COMMIT');

      // Notify all members except creator so their chat list updates in real time
      for (const userId of members) {
        if (userId === authReq.userId) continue;
        await redisPub.publish(
          `user:${userId}`,
          JSON.stringify({ __type: 'chat_created', chat_id: chatId })
        );
      }

      res.status(201).json({ chat_id: chatId, type, members: Array.from(members) });
    } catch (err) {
      await client.query('ROLLBACK');
      const errorMsg = err instanceof Error ? err.message : 'Unknown error';
      if (errorMsg.startsWith('User not found')) {
        res.status(400).json({ error: errorMsg });
      } else {
        console.error('[chats] Create chat error:', err);
        res.status(500).json({ error: 'Internal server error' });
      }
    } finally {
      client.release();
    }
  }
);
