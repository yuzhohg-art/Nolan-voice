import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export const ADMIN_EMAIL = 'yuzhohg@gmail.com';

export function isAdminEmail(email?: string | null): boolean {
  return Boolean(email && email.trim().toLowerCase() === ADMIN_EMAIL);
}

export interface AuthenticatedUser {
  uid: string;
  email: string;
  name: string;
  picture?: string;
  emailVerified: boolean;
  isAdmin: boolean;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
    }
  }
}

function loadFirebaseProjectId(): string | null {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { projectId?: string };
    const pid = raw.projectId?.trim();
    if (!pid || pid === 'remixed-project-id') return null;
    return pid;
  } catch {
    return null;
  }
}

let cachedAdminApp: App | null = null;

function getFirebaseAdminApp(): App {
  if (cachedAdminApp) return cachedAdminApp;
  const projectId = loadFirebaseProjectId();
  if (!projectId) {
    throw new Error('Firebase project configuration is missing or not initialized.');
  }
  cachedAdminApp = getApps().length ? getApp() : initializeApp({ projectId });
  return cachedAdminApp;
}

const EPHEMERAL_MEDIA_SECRET = crypto.randomBytes(32);

function getMediaSecret(): Buffer {
  const configured = process.env.MEDIA_SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return Buffer.from(configured, 'utf-8');
  }
  return EPHEMERAL_MEDIA_SECRET;
}

export function createMediaToken(uid: string, ttlSeconds = 6 * 3600): {
  token: string;
  expiresAt: number;
} {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payloadB64 = Buffer.from(JSON.stringify({ uid, exp }), 'utf-8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getMediaSecret())
    .update(payloadB64)
    .digest('base64url');
  return {
    token: `${payloadB64}.${sigB64}`,
    expiresAt: exp * 1000,
  };
}

export function verifyMediaToken(token: string): string | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return null;

    const expectedSig = crypto
      .createHmac('sha256', getMediaSecret())
      .update(payloadB64)
      .digest('base64url');

    const a = Buffer.from(sigB64, 'utf-8');
    const b = Buffer.from(expectedSig, 'utf-8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    const decoded = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf-8')
    ) as { uid?: string; exp?: number };

    if (!decoded.uid || typeof decoded.exp !== 'number') return null;
    if (decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return decoded.uid;
  } catch {
    return null;
  }
}

export async function verifyFirebaseIdToken(idToken: string): Promise<AuthenticatedUser> {
  const app = getFirebaseAdminApp();
  const decoded = await getAuth(app).verifyIdToken(idToken);
  if (!decoded.uid) {
    throw new Error('Invalid authentication token.');
  }
  if (decoded.email_verified !== true) {
    throw new Error('Verified email account required.');
  }
  const email = typeof decoded.email === 'string' ? decoded.email : '';
  return {
    uid: decoded.uid,
    email,
    name: typeof decoded.name === 'string' ? decoded.name : email || 'Studio User',
    picture: typeof decoded.picture === 'string' ? decoded.picture : undefined,
    emailVerified: true,
    isAdmin: isAdminEmail(email),
  };
}

function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

const DEFAULT_GUEST_UID = 'studio_guest';

function extractWorkspaceClientId(req: express.Request): string {
  const raw = req.headers['x-studio-client-id'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^[a-zA-Z0-9_-]{8,64}$/.test(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_GUEST_UID;
}

export async function requireAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): Promise<void> {
  const token = extractBearerToken(req);
  if (token) {
    try {
      req.authUser = await verifyFirebaseIdToken(token);
      next();
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid or expired session.';
      res.status(401).json({ error: msg });
      return;
    }
  }

  // Open studio mode: no registration or login required.
  // Each browser gets an isolated workspace ID while admin privileges remain disabled.
  req.authUser = {
    uid: extractWorkspaceClientId(req),
    email: '',
    name: 'Studio User',
    emailVerified: false,
    isAdmin: false,
  };
  next();
}

export function requireAdmin(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  if (!req.authUser || !req.authUser.emailVerified || !req.authUser.isAdmin) {
    res.status(403).json({ error: 'Admin privileges required.' });
    return;
  }
  next();
}

export async function resolveMediaRequestUid(req: express.Request): Promise<string | null> {
  const bearer = extractBearerToken(req);
  if (bearer) {
    try {
      const user = await verifyFirebaseIdToken(bearer);
      return user.uid;
    } catch {
      return null;
    }
  }
  const mt = typeof req.query.mt === 'string' ? req.query.mt : '';
  if (mt) {
    return verifyMediaToken(mt);
  }
  const clientId = extractWorkspaceClientId(req);
  return clientId || null;
}
