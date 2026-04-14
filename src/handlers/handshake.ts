import type { Conn } from '../ws/conn.js';
import { Opcode } from '../protocol/opcodes.js';
import { verifyAccessToken } from '../auth/jwt.js';
import { storeSession } from '../redis.js';
import { setUserOnline, broadcastUserOnline } from '../handlers/presence.js';

export async function handleHandshake(
  conn: Conn,
  payload: unknown
): Promise<void> {
  const data = payload as { jwt_token?: string };

  if (!data.jwt_token || typeof data.jwt_token !== 'string') {
    conn.sendError('Missing jwt_token');
    conn.close();
    return;
  }

  try {
    const decoded = verifyAccessToken(data.jwt_token);
    const userId = decoded.sub;

    // Store session in Redis
    await storeSession(conn.sessionId, userId);

    // Attach user to connection
    conn.userId = userId;
    conn.state = 'ACTIVE';

    // Register in the online users map
    conn.server.addOnlineUser(userId, conn);

    // Subscribe to user's Redis channel
    conn.server.subscribeUser(userId);

    // Mark user as online in Redis
    setUserOnline(userId);

    // Broadcast online status to all mutual chat members
    broadcastUserOnline(userId);

    conn.send(Opcode.HANDSHAKE, { ok: true, user_id: userId });
  } catch (err) {
    console.error('[handshake] JWT verification failed:', err);
    conn.sendError('Authentication failed');
    conn.close();
  }
}
