import crypto from 'node:crypto';
import { pool } from '../db.js';
import { generateAccessToken } from './jwt.js';
import { uuidv7 } from 'uuidv7';

const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function generateRefreshToken(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const id = uuidv7();
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);

  await pool.query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [id, userId, tokenHash, expiresAt]
  );

  return token;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export async function rotateRefreshToken(oldToken: string): Promise<TokenPair> {
  const oldHash = hashToken(oldToken);

  const result = await pool.query(
    `SELECT id, user_id, token_hash, revoked, expires_at
     FROM refresh_tokens WHERE token_hash = $1`,
    [oldHash]
  );

  if (result.rows.length === 0) {
    throw new TokenError('invalid_token', 'Refresh token not found');
  }

  const row = result.rows[0] as {
    id: string;
    user_id: string;
    token_hash: string;
    revoked: boolean;
    expires_at: Date;
  };

  // Timing-safe comparison of the hash
  if (!safeCompare(oldHash, row.token_hash)) {
    throw new TokenError('invalid_token', 'Token mismatch');
  }

  // Theft detection: if a revoked token is reused, revoke ALL tokens for this user
  if (row.revoked) {
    await pool.query(
      `UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1`,
      [row.user_id]
    );
    throw new TokenError('token_reuse', 'Token reuse detected — all tokens revoked');
  }

  // Check expiry
  if (new Date() > row.expires_at) {
    throw new TokenError('token_expired', 'Refresh token expired');
  }

  // Mark old token as revoked
  await pool.query(
    `UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1`,
    [row.id]
  );

  // Issue new pair
  const accessToken = generateAccessToken(row.user_id);
  const refreshToken = await generateRefreshToken(row.user_id);

  return { accessToken, refreshToken };
}

export async function revokeAllTokens(userId: string): Promise<void> {
  await pool.query(
    `UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1`,
    [userId]
  );
}

export class TokenError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'TokenError';
  }
}
