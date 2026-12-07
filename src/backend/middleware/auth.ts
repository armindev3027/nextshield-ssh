import { Request, Response, NextFunction } from 'express';
import { getDb } from '../db';
import { sha256Hex } from '../crypto';

export const SESSION_COOKIE_NAME = 'nexus_session';
export const SESSION_TTL_SECONDS = 24 * 60 * 60;

export interface AuthContext {
  role: 'admin' | 'client';
  subjectId: number;
  username: string;
  tokenHash: string;
  viaCookie: boolean;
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

export function createRateLimiter(options: {
  maxRequests: number;
  windowMs: number;
  message: string;
}) {
  const store = new Map<string, RateEntry>();

  return function rateLimiter(req: Request, res: Response, next: NextFunction): void {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();

    if (store.size > 2000) {
      for (const [k, v] of store.entries()) {
        if (v.resetAt <= now) store.delete(k);
      }
    }

    const entry = store.get(key);
    if (!entry || entry.resetAt <= now) {
      store.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (entry.count >= options.maxRequests) {
      res.status(429).json({ error: options.message });
      return;
    }

    entry.count += 1;
    next();
  };
}

export const loginRateLimit = createRateLimiter({
  maxRequests: 25,
  windowMs: 15 * 60 * 1000,
  message: 'Too many login attempts. Please wait a few minutes.',
});

export const publicSubRateLimit = createRateLimiter({
  maxRequests: 90,
  windowMs: 5 * 60 * 1000,
  message: 'Too many subscription requests. Please try again shortly.',
});

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) {
      try {
        cookies[name] = decodeURIComponent(val);
      } catch {
        cookies[name] = val;
      }
    }
  }
  return cookies;
}

function isRequestHttps(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return req.secure || fwdProto === 'https';
}

export function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const secureContext = isRequestHttps(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (secureContext) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    // On plain HTTP localhost dev, SameSite=Lax works cleanly without requiring HTTPS
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secureContext = isRequestHttps(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (secureContext) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function verifySameOriginForCookieMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  // Custom request header cannot be forged cross-site without CORS preflight
  if (req.headers['x-requested-with'] === 'NexusConnect') {
    return true;
  }

  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!expectedHost) return false;

  const origin = String(req.headers.origin || '').trim();
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  const referer = String(req.headers.referer || '').trim();
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  return false;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  let rawToken = '';
  let viaCookie = false;

  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    rawToken = header.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookieHeader(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      rawToken = cookies[SESSION_COOKIE_NAME].trim();
      viaCookie = true;
    }
  }

  if (!rawToken || rawToken.length < 16) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  if (viaCookie && !verifySameOriginForCookieMutation(req)) {
    res.status(403).json({ error: 'Cross-origin request rejected.' });
    return;
  }

  const db = getDb();
  const tokenHash = sha256Hex(rawToken);
  const session = db
    .prepare('SELECT token, role, subject_id, username, expires_at FROM auth_sessions WHERE token = ?')
    .get(tokenHash) as
    | { token: string; role: 'admin' | 'client'; subject_id: number; username: string; expires_at: string }
    | undefined;

  if (!session) {
    if (viaCookie) clearSessionCookie(req, res);
    res.status(401).json({ error: 'Session expired or invalid' });
    return;
  }

  if (new Date(session.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(tokenHash);
    if (viaCookie) clearSessionCookie(req, res);
    res.status(401).json({ error: 'Session expired' });
    return;
  }

  req.auth = {
    role: session.role,
    subjectId: session.subject_id,
    username: session.username,
    tokenHash: session.token,
    viaCookie,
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
