import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl });

export async function runMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id         TEXT PRIMARY KEY,
        username   TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        avatar_url TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS chats (
        id         TEXT PRIMARY KEY,
        type       TEXT NOT NULL CHECK (type IN ('personal', 'group')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS chat_members (
        chat_id    TEXT NOT NULL REFERENCES chats(id),
        user_id    TEXT NOT NULL REFERENCES users(id),
        joined_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (chat_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id         TEXT PRIMARY KEY,
        chat_id    TEXT NOT NULL REFERENCES chats(id),
        from_id    TEXT NOT NULL REFERENCES users(id),
        text       TEXT,
        media_url  TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        seq        BIGINT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_chat_id_seq
        ON messages (chat_id, seq);

      ALTER TABLE chats ADD COLUMN IF NOT EXISTS name TEXT;
      ALTER TABLE chats ADD COLUMN IF NOT EXISTS avatar_url TEXT;
      ALTER TABLE chat_members ADD COLUMN IF NOT EXISTS last_read_seq BIGINT NOT NULL DEFAULT 0;

      CREATE TABLE IF NOT EXISTS contacts (
        owner_id   TEXT NOT NULL REFERENCES users(id),
        contact_id TEXT NOT NULL REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (owner_id, contact_id)
      );

      CREATE TABLE IF NOT EXISTS group_invites (
        id          TEXT PRIMARY KEY,
        chat_id     TEXT NOT NULL REFERENCES chats(id),
        inviter_id  TEXT NOT NULL REFERENCES users(id),
        invitee_id  TEXT NOT NULL REFERENCES users(id),
        status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_group_invites_invitee
        ON group_invites (invitee_id, status);

      CREATE TABLE IF NOT EXISTS refresh_tokens (
        id         TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL REFERENCES users(id),
        token_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        revoked    BOOLEAN NOT NULL DEFAULT FALSE
      );

      CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id
        ON refresh_tokens (user_id);

      CREATE INDEX IF NOT EXISTS idx_refresh_tokens_token_hash
        ON refresh_tokens (token_hash);

      ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id TEXT REFERENCES messages(id);

      -- Edit / delete support
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_deleted  BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at   TIMESTAMPTZ;

      -- Online presence
      ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

      -- Read receipts: timestamp for UI display
      ALTER TABLE chat_members ADD COLUMN IF NOT EXISTS last_read_at TIMESTAMPTZ;
    `);
    console.log('[db] migrations complete');
  } finally {
    client.release();
  }
}
