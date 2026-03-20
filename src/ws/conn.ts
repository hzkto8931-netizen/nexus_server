import type WebSocket from 'ws';
import { decodePacket, encodePacket, PacketError } from '../protocol/packet.js';
import { Opcode, isKnownOpcode } from '../protocol/opcodes.js';
import { getLastSeq, setLastSeq, checkUserRateLimit } from '../redis.js';
import { handleHandshake } from '../handlers/handshake.js';
import { handleSendMessage } from '../handlers/message.js';
import { handleGetChats, handleGetHistory } from '../handlers/chats.js';
import { handleGetProfile, handleUpdateProfile } from '../handlers/profile.js';
import { handleLogout } from '../handlers/logout.js';
import { handleGroupInvite, handleInviteResponse } from '../handlers/invite.js';
import { handleEditMessage, handleDeleteMessage, handleMarkRead } from '../handlers/message_edit.js';
import { handleGetPresence, setUserOnline, clearUserOnline, refreshUserOnline } from '../handlers/presence.js';
import type { WsServer } from './server.js';
import { v4 as uuidv4 } from 'uuid';

export type ConnState = 'CONNECTED' | 'HANDSHAKED' | 'ACTIVE';

export class Conn {
  public state: ConnState = 'CONNECTED';
  public userId: string | null = null;
  public sessionId: string;
  private seq: bigint = 0n;

  constructor(
    public readonly ws: WebSocket,
    public readonly server: WsServer,
    public readonly ip: string
  ) {
    this.sessionId = uuidv4();
    this.ws.binaryType = 'nodebuffer';

    this.ws.on('message', (data: Buffer) => {
      void this.onMessage(data);
    });

    this.ws.on('close', () => {
      this.onClose();
    });

    this.ws.on('error', (err) => {
      console.error(`[conn] WebSocket error (${this.ip}):`, err.message);
    });
  }

  private async onMessage(raw: Buffer): Promise<void> {
    let packet;
    try {
      packet = decodePacket(raw);
    } catch (err) {
      if (err instanceof PacketError) {
        console.error(`[conn] Packet error (${this.ip}):`, err.message);
      }
      this.sendError('Malformed packet');
      this.close();
      return;
    }

    // Check opcode is known
    if (!isKnownOpcode(packet.opcode)) {
      this.sendError('Unknown opcode');
      this.close();
      return;
    }

    // State machine: only HANDSHAKE and PING allowed in CONNECTED state
    if (this.state === 'CONNECTED') {
      if (packet.opcode !== Opcode.HANDSHAKE && packet.opcode !== Opcode.PING) {
        this.sendError('Must handshake first');
        this.close();
        return;
      }
    }

    // seq validation: must be strictly increasing per session
    if (packet.seq > 0n) {
      const lastSeq = await getLastSeq(this.sessionId);
      if (packet.seq <= lastSeq) {
        this.sendError('Invalid sequence number');
        this.close();
        return;
      }
      await setLastSeq(this.sessionId, packet.seq);
    }

    // Rate limiting for authenticated users
    if (this.userId) {
      const payloadSize = raw.length;
      const allowed = await checkUserRateLimit(this.userId, payloadSize);
      if (!allowed) {
        this.sendError('Rate limit exceeded');
        this.close();
        return;
      }
    }

    this.seq = packet.seq;

    try {
      await this.routeOpcode(packet.opcode, packet.payload);
    } catch (err) {
      console.error(`[conn] Handler error for opcode 0x${packet.opcode.toString(16)}:`, err);
      this.sendError('Internal error');
    }
  }

  private async routeOpcode(opcode: Opcode, payload: unknown): Promise<void> {
    switch (opcode) {
      case Opcode.HANDSHAKE:
        await handleHandshake(this, payload);
        break;

      case Opcode.PING:
        this.send(Opcode.PONG, {});
        // Refresh online presence on every ping
        if (this.userId) await refreshUserOnline(this.userId);
        break;

      case Opcode.SEND_MESSAGE:
        await handleSendMessage(this, payload);
        break;

      case Opcode.GET_CHATS:
        await handleGetChats(this, payload);
        break;

      case Opcode.GET_HISTORY:
        await handleGetHistory(this, payload);
        break;

      case Opcode.GET_PROFILE:
        await handleGetProfile(this, payload);
        break;

      case Opcode.UPDATE_PROFILE:
        await handleUpdateProfile(this, payload);
        break;

      case Opcode.LOGOUT:
        await handleLogout(this);
        break;

      case Opcode.GROUP_INVITE:
        await handleGroupInvite(this, payload);
        break;

      case Opcode.INVITE_RESPONSE:
        await handleInviteResponse(this, payload);
        break;

      case Opcode.EDIT_MESSAGE:
        await handleEditMessage(this, payload);
        break;

      case Opcode.DELETE_MESSAGE:
        await handleDeleteMessage(this, payload);
        break;

      case Opcode.READ_RECEIPT:
        await handleMarkRead(this, payload);
        break;

      case Opcode.GET_PRESENCE:
        await handleGetPresence(this, payload);
        break;

      default:
        this.sendError('Unsupported opcode');
        this.close();
    }
  }

  public send(opcode: Opcode, payload: unknown): void {
    if (this.ws.readyState !== this.ws.OPEN) return;
    const buf = encodePacket(opcode, this.seq, payload);
    this.ws.send(buf);
  }

  public sendError(message: string): void {
    this.send(Opcode.ERROR, { error: message });
  }

  public close(): void {
    this.ws.close();
  }

  private onClose(): void {
    if (this.userId) {
      this.server.removeOnlineUser(this.userId, this);
      clearUserOnline(this.userId);
    }
    console.log(`[conn] Connection closed: ${this.ip} (user: ${this.userId ?? 'unauthenticated'})`);
  }
}
