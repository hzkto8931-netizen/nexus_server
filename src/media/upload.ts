import multer from 'multer';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { Router, type Request, type Response } from 'express';
import { authMiddleware, type AuthRequest } from '../auth/middleware.js';
import { config } from '../config.js';

const ALLOWED_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
]);
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, config.uploadsDir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${uuidv4()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const ALLOWED_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);
    if (ALLOWED_MIMES.has(file.mimetype) || ALLOWED_EXTS.has(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (jpeg, png, gif, webp) are allowed'));
    }
  },
});

export const uploadRouter = Router();

uploadRouter.post(
  '/upload',
  authMiddleware as (req: Request, res: Response, next: () => void) => void,
  upload.single('file'),
  (req: Request, res: Response): void => {
    const authReq = req as AuthRequest;
    if (!authReq.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'No file uploaded' });
      return;
    }

    const url = `/media/files/${req.file.filename}`;
    res.json({ url });
  }
);
