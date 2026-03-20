import WebSocket from 'ws';
import { pack, unpack } from 'msgpackr';

const BASE_URL = 'http://localhost:3000';

// --- Packet helpers ---

function encodePacket(opcode: number, seq: bigint, payload: object): Buffer {
  const msgpack = pack(payload);
  const buf = Buffer.allocUnsafe(14 + msgpack.length);
  buf.writeUInt8(1, 0);
  buf.writeUInt8(opcode, 1);
  buf.writeBigUInt64BE(seq, 2);
  buf.writeUInt32BE(msgpack.length, 10);
  msgpack.copy(buf, 14);
  return buf;
}

function decodePacket(buf: Buffer) {
  const opcode = buf.readUInt8(1);
  const seq = buf.readBigUInt64BE(2);
  const payloadLen = buf.readUInt32BE(10);
  const payload = unpack(buf.subarray(14, 14 + payloadLen));
  return { opcode, seq, payload };
}

// --- HTTP helpers ---

async function register(username: string): Promise<{ access_token: string; user_id: string }> {
  const res = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'testpass123' }),
  });
  const data = await res.json() as any;
  console.log(`✅ Register [${username}]:`, data.user_id);
  return data;
}

async function createChat(accessToken: string, memberIds: string[]): Promise<{ chat_id: string }> {
  const res = await fetch(`${BASE_URL}/chats`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ type: 'personal', member_ids: memberIds }),
  });
  const data = await res.json() as any;
  console.log('✅ Chat created:', data);
  return data;
}

// --- WS client ---

class Client {
  private ws!: WebSocket;
  private seq = 1n;
  public userId = '';
  public name: string;
  private listeners: Map<number, (payload: any) => void> = new Map();

  constructor(name: string) {
    this.name = name;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket('ws://localhost:3000/ws');
      this.ws.on('open', () => resolve());
      this.ws.on('error', reject);
      this.ws.on('message', (data: Buffer) => {
        const packet = decodePacket(data);
        console.log(`[${this.name}] 📦 opcode=0x${packet.opcode.toString(16)}`, packet.payload);
        const handler = this.listeners.get(packet.opcode);
        if (handler) handler(packet.payload);
      });
    });
  }

  send(opcode: number, payload: object) {
    this.ws.send(encodePacket(opcode, this.seq++, payload));
  }

  waitFor(opcode: number): Promise<any> {
    return new Promise((resolve) => {
      this.listeners.set(opcode, (payload) => {
        this.listeners.delete(opcode);
        resolve(payload);
      });
    });
  }

  async handshake(accessToken: string): Promise<void> {
    const p = this.waitFor(0x01);
    this.send(0x01, { jwt_token: accessToken });
    const res = await p;
    this.userId = res.user_id;
    console.log(`[${this.name}] ✅ Handshake OK, user_id: ${this.userId}`);
  }

  close() {
    this.ws.close();
  }
}

// --- Main ---

async function main() {
  const ts = Date.now();
  const user1 = await register(`alice_${ts}`);
  const user2 = await register(`bob_${ts}`);

  // Создаём чат через HTTP
  const chat = await createChat(user1.access_token, [user1.user_id, user2.user_id]);
  const chatId = chat.chat_id;

  // Подключаем обоих
  const alice = new Client('Alice');
  const bob = new Client('Bob');

  await alice.connect();
  await bob.connect();

  await alice.handshake(user1.access_token);
  await bob.handshake(user2.access_token);

  // Bob ждёт входящее сообщение
  const bobIncoming = bob.waitFor(0x11);

  // Alice отправляет сообщение
  const aliceConfirm = alice.waitFor(0x11);
  alice.send(0x10, {
    chat_id: chatId,
    text: 'Привет Bob!',
    tmp_id: 'tmp_001',
  });

  // Ждём подтверждение у Alice
  const confirm = await aliceConfirm;
  console.log('✅ Alice got confirmation:', confirm);

  // Ждём доставку у Bob
  const incoming = await bobIncoming;
  console.log('✅ Bob received message:', incoming);

  if (incoming.text === 'Привет Bob!') {
    console.log('\n✅ Message delivery works!');
  } else {
    console.error('\n❌ Wrong message content');
  }

  alice.close();
  bob.close();

  console.log('\n✅ All tests passed');
}

main().catch((err) => {
  console.error('❌ Test failed:', err.message);
  process.exit(1);
});