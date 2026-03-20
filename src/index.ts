import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config } from './config.js';
import { pool, runMigrations } from './db.js';
import { redis, redisSub, redisPub } from './redis.js';
import { WsServer } from './ws/server.js';
import { authRouter } from './routes/auth.js';
import { chatsRouter } from './routes/chats.js';
import { usersRouter } from './routes/users.js';
import { uploadRouter } from './media/upload.js';
import { serveRouter } from './media/serve.js';

async function main(): Promise<void> {
  console.log('[nexus] Starting server...');

  // Ensure uploads directory exists
  const uploadsPath = path.resolve(config.uploadsDir);
  if (!fs.existsSync(uploadsPath)) {
    fs.mkdirSync(uploadsPath, { recursive: true });
    console.log(`[nexus] Created uploads directory: ${uploadsPath}`);
  }

  // Run database migrations
  await runMigrations();

  // Express app
  const app = express();
  app.use(express.json());

  // CORS — allow browser clients
  app.use((_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (_req.method === 'OPTIONS') { res.sendStatus(204); return; }
    next();
  });

  // HTTP routes
  app.use('/auth', authRouter);
  app.use('/chats', chatsRouter);
  app.use('/users', usersRouter);
  app.use('/media', uploadRouter);
  app.use('/media', serveRouter);

  // Health check
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Create HTTP server
  const server = http.createServer(app);

  // Attach WebSocket server
  new WsServer(server);

  // Start listening on all interfaces (required for Render / Docker)
  server.listen(config.port, '0.0.0.0', () => {
    console.log(`[nexus] Server listening on 0.0.0.0:${config.port}`);
    console.log(`[nexus] WebSocket endpoint: ws://0.0.0.0:${config.port}/ws`);
    console.log(`[nexus] HTTP API: http://0.0.0.0:${config.port}`);
  });

  // Graceful shutdown
  const shutdown = async (): Promise<void> => {
    console.log('\n[nexus] Shutting down...');
    server.close();
    await pool.end();
    redis.disconnect();
    redisSub.disconnect();
    redisPub.disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[nexus] Fatal error:', err);
  process.exit(1);
});
