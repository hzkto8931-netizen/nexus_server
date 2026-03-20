import { Router, type Request, type Response } from 'express';
import { uuidv7 } from 'uuidv7';
import { pool } from '../db.js';
import { authMiddleware, type AuthRequest } from '../auth/middleware.js';

export const usersRouter = Router();

const auth = authMiddleware as (req: Request, res: Response, next: () => void) => void;

/* ── GET /users/search?q=username ── */
usersRouter.get('/search', auth, async (req: Request, res: Response): Promise<void> => {
  const me = (req as AuthRequest).userId!;
  const q = ((req.query['q'] as string) ?? '').trim();

  if (q.length < 1) {
    res.json({ users: [] });
    return;
  }

  const result = await pool.query(
    `SELECT id, username, avatar_url
     FROM users
     WHERE username ILIKE $1 AND id != $2
     LIMIT 20`,
    [`%${q}%`, me]
  );

  res.json({
    users: result.rows.map((r: { id: string; username: string; avatar_url: string | null }) => ({
      user_id: r.id,
      username: r.username,
      avatar_url: r.avatar_url,
    })),
  });
});

/* ── GET /users/:id ── */
usersRouter.get('/:id', auth, async (req: Request, res: Response): Promise<void> => {
  const result = await pool.query(
    `SELECT id, username, avatar_url FROM users WHERE id = $1`,
    [req.params['id']]
  );
  if (result.rows.length === 0) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  const r = result.rows[0] as { id: string; username: string; avatar_url: string | null };
  res.json({ user_id: r.id, username: r.username, avatar_url: r.avatar_url });
});

/* ── GET /contacts ── */
usersRouter.get('/contacts/list', auth, async (req: Request, res: Response): Promise<void> => {
  const me = (req as AuthRequest).userId!;
  const result = await pool.query(
    `SELECT u.id, u.username, u.avatar_url
     FROM contacts c
     JOIN users u ON u.id = c.contact_id
     WHERE c.owner_id = $1
     ORDER BY u.username`,
    [me]
  );
  res.json({
    contacts: result.rows.map((r: { id: string; username: string; avatar_url: string | null }) => ({
      user_id: r.id,
      username: r.username,
      avatar_url: r.avatar_url,
    })),
  });
});

/* ── POST /contacts ── */
usersRouter.post('/contacts', auth, async (req: Request, res: Response): Promise<void> => {
  const me = (req as AuthRequest).userId!;
  const { contact_id } = req.body as { contact_id?: string };

  if (!contact_id) {
    res.status(400).json({ error: 'contact_id required' });
    return;
  }
  if (contact_id === me) {
    res.status(400).json({ error: 'Cannot add yourself' });
    return;
  }

  const userCheck = await pool.query(`SELECT 1 FROM users WHERE id = $1`, [contact_id]);
  if (userCheck.rows.length === 0) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  await pool.query(
    `INSERT INTO contacts (owner_id, contact_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [me, contact_id]
  );
  res.json({ ok: true });
});

/* ── DELETE /contacts/:id ── */
usersRouter.delete('/contacts/:id', auth, async (req: Request, res: Response): Promise<void> => {
  const me = (req as AuthRequest).userId!;
  await pool.query(
    `DELETE FROM contacts WHERE owner_id = $1 AND contact_id = $2`,
    [me, req.params['id']]
  );
  res.json({ ok: true });
});
