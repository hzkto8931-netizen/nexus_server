import { WebSocketServer, type WebSocket } from 'ws';
import type { Server as HttpServer } from 'node:http';
import { Conn } from './conn.js';
import { Opcode } from '../protocol/opcodes.js';
import { encodePacket } from '../protocol/packet.js';
import { redisSub, checkIpRateLimit } from '../redis.js';

export class WsServer {
  private wss: WebSocketServer;

  // userId → Set of active Conn instances (supports multiple devices)
  private onlineUsers = new Map<string, Set<Conn>>();

  // Track subscribed Redis channels to avoid duplicate subscriptions
  private subscribedChannels = new Set<string>();

  constructor(server: HttpServer) {
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (ws: WebSocket, req) => {
      const ip =
        (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ??
        req.socket.remoteAddress ??
        'unknown';

      void this.onConnection(ws, ip);
    });

    // Listen for incoming messages from Redis pub/sub
    redisSub.on('message', (channel: string, message: string) => {
      this.onRedisMessage(channel, message);
    });

    console.log('[ws] WebSocket server initialized on /ws');
  }

  private async onConnection(ws: WebSocket, ip: string): Promise<void> {
    // IP rate limiting: max 20 connections/min
    const allowed = await checkIpRateLimit(ip);
    if (!allowed) {
      const errBuf = encodePacket(Opcode.ERROR, 0n, { error: 'Too many connections' });
      ws.send(errBuf);
      ws.close();
      return;
    }

    new Conn(ws, this, ip);
    console.log(`[ws] New connection from ${ip}`);
  }

  /* ── Online user management (userId → ws Map for fan-out) ── */

  public addOnlineUser(userId: string, conn: Conn): void {
    let conns = this.onlineUsers.get(userId);
    if (!conns) {
      conns = new Set();
      this.onlineUsers.set(userId, conns);
    }
    conns.add(conn);
  }

  public removeOnlineUser(userId: string, conn: Conn): void {
    const conns = this.onlineUsers.get(userId);
    if (conns) {
      conns.delete(conn);
      if (conns.size === 0) {
        this.onlineUsers.delete(userId);
        // Unsubscribe from Redis channel if no connections left
        const channel = `user:${userId}`;
        if (this.subscribedChannels.has(channel)) {
          void redisSub.unsubscribe(channel);
          this.subscribedChannels.delete(channel);
        }
      }
    }
  }

  public getOnlineConns(userId: string): Set<Conn> | undefined {
    return this.onlineUsers.get(userId);
  }

  /* ── Redis pub/sub for fan-out ── */

  public subscribeUser(userId: string): void {
    const channel = `user:${userId}`;
    if (!this.subscribedChannels.has(channel)) {
      void redisSub.subscribe(channel);
      this.subscribedChannels.add(channel);
    }
  }

  private onRedisMessage(channel: string, message: string): void {
    const userId = channel.slice(5);
    const conns = this.onlineUsers.get(userId);
    if (!conns || conns.size === 0) return;

    try {
      const data = JSON.parse(message) as Record<string, unknown>;

      // Route to the right opcode based on __type field
      let opcode = Opcode.INCOMING_MSG;
      if (data['__type'] === 'group_invite') {
        opcode = Opcode.GROUP_INVITE;
        delete data['__type'];
      } else if (data['__type'] === 'chat_created') {
        opcode = Opcode.CHATS_REFRESH;
        delete data['__type'];
      } else if (data['__type'] === 'message_edited') {
        opcode = Opcode.MESSAGE_EDITED;
        delete data['__type'];
      } else if (data['__type'] === 'message_deleted') {
        opcode = Opcode.MESSAGE_DELETED;
        delete data['__type'];
      } else if (data['__type'] === 'read_receipt') {
        opcode = Opcode.READ_RECEIPT;
        delete data['__type'];
      } else if (data['__type'] === 'typing') {
        opcode = Opcode.TYPING_NOTIFY;
        delete data['__type'];
      } else if (data['__type'] === 'presence_update') {
        opcode = Opcode.PRESENCE_UPDATE;
        delete data['__type'];
      } else if (data['__type'] === 'history_cleared') {
        opcode = Opcode.HISTORY_CLEARED;
        delete data['__type'];
      }

      const buf = encodePacket(opcode, 0n, data);
      for (const conn of conns) {
        if (conn.ws.readyState === conn.ws.OPEN) {
          conn.ws.send(buf);
        }
      }
    } catch (err) {
      console.error('[ws] Failed to parse Redis message:', err);
    }
  }
}

