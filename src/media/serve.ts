import express, { Router } from 'express';
import path from 'node:path';
import { config } from '../config.js';

export const serveRouter = Router();

// Media files are public — UUIDs are unguessable, no auth needed (same approach as Telegram/Slack)
serveRouter.use('/files', express.static(path.resolve(config.uploadsDir)));
