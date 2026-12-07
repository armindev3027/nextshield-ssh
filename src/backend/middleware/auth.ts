import { Request, Response, NextFunction } from 'express';
import { getDb } from '../db';

export interface AuthContext {
  role: 'admin' | 'client';
  subjectId: number;
  username: string;
  token: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

interface RateEntry {
  count: number;
  resetAt: number;
}

const loginAttempts = new Map<string, RateEntry>();

export function loginRateLimit(req: Request, res: Response, next: NextFunction): void {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const maxAttempts = 25;

  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + windowMs });
    next();
    return;
  }

  if (entry.count >= maxAttempts) {
    res.status(429).json({ error: 'Too many login attempts. Please wait a few minutes.' });
    return;
  }

  entry.count += 1;
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token || token.length < 16) {
    res.status(401).json({ error: 'Invalid session token' });
    return;
  }

  const db = getDb();
  const session = db
    .prepare('SELECT token, role, subject_id, username, expires_at FROM auth_sessions WHERE token = ?')
    .get(token) as
    | { token: string; role: 'admin' | 'client'; subject_id: number; username: string; expires_at: string }
    | undefined;

  if (!session) {
    res.status(401).json({ error: 'Session expired or invalid' });
    return;
  }

  if (new Date(session.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token);
    res.status(401).json({ error: 'Session expired' });
    return;
  }

  req.auth = {
    role: session.role,
    subjectId: session.subject_id,
    username: session.username,
    token: session.token,
  };
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (req.auth?.role !== 'admin') {
      res.status(403).json({ error: 'Administrator access required' });
      return;
    }
    next();
  });
}
