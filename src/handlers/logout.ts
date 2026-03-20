import type { Conn } from '../ws/conn.js';
import { deleteSession } from '../redis.js';
import { revokeAllTokens } from '../auth/refresh.js';

export async function handleLogout(conn: Conn): Promise<void> {
  const userId = conn.userId;
  if (!userId) {
    conn.sendError('Not authenticated');
    conn.close();
    return;
  }

  try {
    // Revoke all refresh tokens in PostgreSQL
    await revokeAllTokens(userId);

    // Delete session from Redis
    await deleteSession(conn.sessionId);

    console.log(`[ws] User ${userId} logged out`);
  } catch (err) {
    console.error('[ws] Logout error:', err);
  }

  conn.close();
}
