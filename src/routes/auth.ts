import { Router, type Request, type Response } from 'express';
import bcrypt from 'bcrypt';
import { uuidv7 } from 'uuidv7';
import { pool } from '../db.js';
import { generateAccessToken } from '../auth/jwt.js';
import { generateRefreshToken, rotateRefreshToken, revokeAllTokens, TokenError } from '../auth/refresh.js';
import { authMiddleware, type AuthRequest } from '../auth/middleware.js';
import { checkAuthRateLimit } from '../redis.js';

// Helper to extract real IP (works behind proxies too)
function getIp(req: Request): string {
  return (
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ??
    req.socket.remoteAddress ??
    'unknown'
  );
}

export const authRouter = Router();

/* ── POST /auth/register ── */

authRouter.post('/register', async (req: Request, res: Response): Promise<void> => {
  const allowed = await checkAuthRateLimit(getIp(req));
  if (!allowed) {
    res.status(429).json({ error: 'Too many attempts, please try again later' });
    return;
  }

  const { username, password } = req.body as { username?: string; password?: string };

  if (!username || !password) {
    res.status(400).json({ error: 'username and password are required' });
    return;
  }

  if (password.length < 6) {
    res.status(400).json({ error: 'Password must be at least 6 characters' });
    return;
  }

  if (username.length > 32) {
    res.status(400).json({ error: 'Username must be 32 characters or less' });
    return;
  }

  if (password.length > 128) {
    res.status(400).json({ error: 'Password must be 128 characters or less' });
    return;
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const id = uuidv7();

    await pool.query(
      `INSERT INTO users (id, username, password_hash) VALUES ($1, $2, $3)`,
      [id, username, passwordHash]
    );

    const accessToken = generateAccessToken(id);
    const refreshToken = await generateRefreshToken(id);

    res.status(201).json({
      user_id: id,
      access_token: accessToken,
      refresh_token: refreshToken,
    });
  } catch (err) {
    const pgErr = err as { code?: string };
    if (pgErr.code === '23505') {
      res.status(409).json({ error: 'Username already exists' });
    } else {
      console.error('[auth] Register error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

/* ── POST /auth/login ── */

authRouter.post('/login', async (req: Request, res: Response): Promise<void> => {
  const allowed = await checkAuthRateLimit(getIp(req));
  if (!allowed) {
    res.status(429).json({ error: 'Too many attempts, please try again later' });
    return;
  }

  const { username, password } = req.body as { username?: string; password?: string };

  if (!username || !password) {
    res.status(400).json({ error: 'username and password are required' });
    return;
  }

  try {
    const result = await pool.query(
      `SELECT id, password_hash FROM users WHERE username = $1`,
      [username]
    );

    if (result.rows.length === 0) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const user = result.rows[0] as { id: string; password_hash: string };
    const valid = await bcrypt.compare(password, user.password_hash);

    if (!valid) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const accessToken = generateAccessToken(user.id);
    const refreshToken = await generateRefreshToken(user.id);

    res.json({
      user_id: user.id,
      access_token: accessToken,
      refresh_token: refreshToken,
    });
  } catch (err) {
    console.error('[auth] Login error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/* ── POST /auth/refresh ── */

authRouter.post('/refresh', async (req: Request, res: Response): Promise<void> => {
  const { refresh_token } = req.body as { refresh_token?: string };

  if (!refresh_token) {
    res.status(400).json({ error: 'refresh_token is required' });
    return;
  }

  try {
    const { accessToken, refreshToken } = await rotateRefreshToken(refresh_token);
    res.json({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
  } catch (err) {
    if (err instanceof TokenError) {
      const status = err.code === 'token_reuse' ? 401 : 401;
      res.status(status).json({ error: err.message });
    } else {
      console.error('[auth] Refresh error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

/* ── POST /auth/logout ── */

authRouter.post(
  '/logout',
  authMiddleware as (req: Request, res: Response, next: () => void) => void,
  async (req: Request, res: Response): Promise<void> => {
    const authReq = req as AuthRequest;
    if (!authReq.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      await revokeAllTokens(authReq.userId);
      res.json({ ok: true });
    } catch (err) {
      console.error('[auth] Logout error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);
