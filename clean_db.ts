import 'dotenv/config';
import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });

async function clean() {
  const client = await pool.connect();
  try {
    console.log('Cleaning database...\n');

    // Показываем что есть до чистки
    const users = await client.query(`SELECT id, username FROM users ORDER BY username`);
    console.log('Users (will be kept):');
    for (const u of users.rows as { id: string; username: string }[]) {
      console.log(`  - ${u.username} (${u.id})`);
    }

    const msgCount = await client.query(`SELECT COUNT(*) FROM messages`);
    const chatCount = await client.query(`SELECT COUNT(*) FROM chats`);
    const tokenCount = await client.query(`SELECT COUNT(*) FROM refresh_tokens`);
    const contactCount = await client.query(`SELECT COUNT(*) FROM contacts`);
    const inviteCount = await client.query(`SELECT COUNT(*) FROM group_invites`);

    console.log(`\nBefore:`);
    console.log(`  messages:       ${(msgCount.rows[0] as { count: string }).count}`);
    console.log(`  chats:          ${(chatCount.rows[0] as { count: string }).count}`);
    console.log(`  refresh_tokens: ${(tokenCount.rows[0] as { count: string }).count}`);
    console.log(`  contacts:       ${(contactCount.rows[0] as { count: string }).count}`);
    console.log(`  group_invites:  ${(inviteCount.rows[0] as { count: string }).count}`);

    // Чистим всё кроме users
    await client.query(`DELETE FROM group_invites`);
    await client.query(`DELETE FROM messages`);
    await client.query(`DELETE FROM chat_members`);
    await client.query(`DELETE FROM chats`);
    await client.query(`DELETE FROM contacts`);
    await client.query(`DELETE FROM refresh_tokens`);

    console.log('\nDone. All chats, messages, tokens and contacts deleted.');
    console.log('Users are intact — they need to log in again to get new tokens.');
  } finally {
    client.release();
    await pool.end();
  }
}

clean().catch(console.error);
