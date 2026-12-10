import crypto from 'node:crypto';
import { getSessionSecret, getUserById } from '../services/store.js';

const COOKIE_NAME = 'a11yscan_session';
const MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days

function parseCookies(headerValue) {
  const cookies = {};
  if (!headerValue) return cookies;
  for (const part of headerValue.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      cookies[key] = decodeURIComponent(val);
    }
  }
  return cookies;
}

async function signValue(value) {
  const secret = await getSessionSecret();
  const sig = crypto.createHmac('sha256', secret).update(value).digest('base64url');
  return `${value}.${sig}`;
}

async function verifySignedValue(token) {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.lastIndexOf('.');
  if (dotIdx === -1) return null;
  const value = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!value || !sig) return null;

  const secret = await getSessionSecret();
  const expectedSig = crypto.createHmac('sha256', secret).update(value).digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  return value;
}

export async function setSessionCookie(res, userId) {
  const signed = await signValue(userId);
  const isProd = process.env.NODE_ENV === 'production';
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(signed)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${MAX_AGE_SECONDS}`,
  ];
  if (isProd) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export async function attachUser(req, _res, next) {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[COOKIE_NAME];
    const userId = await verifySignedValue(token);
    if (userId) {
      req.user = await getUserById(userId);
    } else {
      req.user = null;
    }
    next();
  } catch (err) {
    next(err);
  }
}

export function requireUser(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      error: 'Please sign in with an email address to continue.',
      code: 'AUTH_REQUIRED',
    });
  }
  return next();
}
