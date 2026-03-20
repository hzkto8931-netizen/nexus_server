import { Packr, Unpackr } from 'msgpackr';

const packr = new Packr({ useRecords: false, structuredClone: false });
const unpackr = new Unpackr({ useRecords: false, structuredClone: false });
import { Opcode } from './opcodes.js';

const HEADER_SIZE = 14; // ver(1) + opcode(1) + seq(8) + payload_len(4)
const MAX_PAYLOAD_SIZE = 256 * 1024; // 256KB
const PROTOCOL_VERSION = 1;

export interface Packet {
  ver: number;
  opcode: Opcode;
  seq: bigint;
  payload: unknown;
}

export function decodePacket(data: Buffer): Packet {
  if (data.length < HEADER_SIZE) {
    throw new PacketError('Packet too short');
  }

  const ver = data.readUInt8(0);
  const opcode = data.readUInt8(1);
  const seq = data.readBigUInt64BE(2);
  const payloadLen = data.readUInt32BE(10);

  if (ver !== PROTOCOL_VERSION) {
    throw new PacketError(`Unknown protocol version: ${ver}`);
  }

  if (payloadLen > MAX_PAYLOAD_SIZE) {
    throw new PacketError(`Payload too large: ${payloadLen} > ${MAX_PAYLOAD_SIZE}`);
  }

  if (data.length < HEADER_SIZE + payloadLen) {
    throw new PacketError('Packet truncated');
  }

  const payloadBuf = data.subarray(HEADER_SIZE, HEADER_SIZE + payloadLen);
  let payload: unknown;
  try {
    payload = unpackr.unpack(payloadBuf);
  } catch {
    throw new PacketError('Malformed msgpack payload');
  }

  return { ver, opcode, seq, payload };
}

export function encodePacket(opcode: Opcode, seq: bigint, payload: unknown): Buffer {
  const payloadBuf = packr.pack(payload);
  const header = Buffer.alloc(HEADER_SIZE);

  header.writeUInt8(PROTOCOL_VERSION, 0);
  header.writeUInt8(opcode, 1);
  header.writeBigUInt64BE(seq, 2);
  header.writeUInt32BE(payloadBuf.length, 10);

  return Buffer.concat([header, payloadBuf]);
}

export class PacketError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PacketError';
  }
}
