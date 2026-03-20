-- Nexus DB cleanup
-- Удаляет весь мусор, сохраняет только пользователей и структуру

BEGIN;

-- Сначала зависимые таблицы
DELETE FROM group_invites;
DELETE FROM refresh_tokens;
DELETE FROM messages;
DELETE FROM chat_members;
DELETE FROM chats;
DELETE FROM contacts;

-- Пользователей НЕ трогаем
-- DELETE FROM users;

-- Сбрасываем sequences если есть (у нас TEXT id, так что не нужно)

COMMIT;

-- Проверка
SELECT 'users' AS tbl, COUNT(*) FROM users
UNION ALL SELECT 'chats', COUNT(*) FROM chats
UNION ALL SELECT 'messages', COUNT(*) FROM messages
UNION ALL SELECT 'refresh_tokens', COUNT(*) FROM refresh_tokens
UNION ALL SELECT 'contacts', COUNT(*) FROM contacts
UNION ALL SELECT 'group_invites', COUNT(*) FROM group_invites;
