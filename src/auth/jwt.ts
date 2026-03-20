import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export interface JwtPayload {
  sub: string; // user_id
  iat: number;
  exp: number;
}

export function generateAccessToken(userId: string): string {
  return jwt.sign({ sub: userId }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: '15m',
  });
}

export function verifyAccessToken(token: string): JwtPayload {
  const payload = jwt.verify(token, config.jwtSecret, {
    algorithms: ['HS256'],
  });
  return payload as JwtPayload;
}
