import 'dotenv/config';

export const config = {
  databaseUrl: requireEnv('DATABASE_URL'),
  redisUrl: requireEnv('REDIS_URL'),
  jwtSecret: requireEnv('JWT_SECRET'),
  port: parseInt(process.env['PORT'] ?? '3000', 10),
  uploadsDir: process.env['UPLOADS_DIR'] ?? './uploads',
} as const;

function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return val;
}
