export enum Opcode {
  HANDSHAKE        = 0x01,
  PING             = 0x02,
  PONG             = 0x03,

  SEND_MESSAGE     = 0x10,
  INCOMING_MSG     = 0x11,
  DELIVERY_STATUS  = 0x12,

  GET_CHATS        = 0x20,
  CHATS_LIST       = 0x21,
  GET_HISTORY      = 0x22,
  HISTORY          = 0x23,

  GET_PROFILE      = 0x30,
  PROFILE          = 0x31,
  UPDATE_PROFILE   = 0x32,

  LOGOUT           = 0x50,

  GROUP_INVITE     = 0x41,
  INVITE_RESPONSE  = 0x42,
  CHATS_REFRESH    = 0x51,

  DELIVERY_ACK     = 0x13,
  READ_RECEIPT     = 0x14,
  MESSAGE_EDITED   = 0x15,
  MESSAGE_DELETED  = 0x16,

  EDIT_MESSAGE       = 0x17,
  DELETE_MESSAGE     = 0x18,
  CLEAR_HISTORY      = 0x19,
  CLEAR_HISTORY_FOR_ALL = 0x1A,
  HISTORY_CLEARED    = 0x1B,

  GET_PRESENCE     = 0x60,
  PRESENCE         = 0x61,
  TYPING           = 0x62,
  TYPING_NOTIFY    = 0x63,
  PRESENCE_UPDATE  = 0x64,

  ERROR            = 0x40,
}

const KNOWN_OPCODES = new Set<number>(
  Object.values(Opcode).filter((v): v is number => typeof v === 'number')
);

export function isKnownOpcode(op: number): op is Opcode {
  return KNOWN_OPCODES.has(op);
}
