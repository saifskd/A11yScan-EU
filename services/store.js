import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const SECRET_PATH = path.join(DATA_DIR, '.session-secret');

const INITIAL_DATA = {
  users: {},
  scans: [],
  processedEvents: {},
};

let writeQueue = Promise.resolve();
let cachedSessionSecret = null;

async function ensureDataDir() {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

async function readStore() {
  await ensureDataDir();
  try {
    const raw = await fs.readFile(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      users: parsed.users || {},
      scans: Array.isArray(parsed.scans) ? parsed.scans : [],
      processedEvents: parsed.processedEvents || {},
    };
  } catch (err) {
    if (err.code === 'ENOENT') {
      return structuredClone(INITIAL_DATA);
    }
    throw err;
  }
}

async function writeStoreAtomic(data) {
  await ensureDataDir();
  const tmpPath = `${STORE_PATH}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, STORE_PATH);
}

function withLock(fn) {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

export async function getSessionSecret() {
  if (cachedSessionSecret) return cachedSessionSecret;
  await ensureDataDir();
  try {
    const existing = (await fs.readFile(SECRET_PATH, 'utf8')).trim();
    if (existing.length >= 32) {
      cachedSessionSecret = existing;
      return cachedSessionSecret;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  await fs.writeFile(SECRET_PATH, generated, 'utf8');
  cachedSessionSecret = generated;
  return cachedSessionSecret;
}

export async function findOrCreateUserByEmail(rawEmail) {
  const email = rawEmail.trim().toLowerCase();
  return withLock(async () => {
    const store = await readStore();
    const existing = Object.values(store.users).find((u) => u.email === email);
    if (existing) {
      return existing;
    }
    const now = new Date().toISOString();
    const id = `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const user = {
      id,
      email,
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      subscriptionStatus: 'inactive',
      simulatedPagesThisMonth: 0,
      createdAt: now,
      updatedAt: now,
    };
    store.users[id] = user;
    await writeStoreAtomic(store);
    return user;
  });
}

export async function getUserById(userId) {
  if (!userId) return null;
  const store = await readStore();
  return store.users[userId] || null;
}

export async function getUserByStripeCustomerId(stripeCustomerId) {
  if (!stripeCustomerId) return null;
  const store = await readStore();
  return Object.values(store.users).find((u) => u.stripeCustomerId === stripeCustomerId) || null;
}

export async function updateUser(userId, patch) {
  return withLock(async () => {
    const store = await readStore();
    const current = store.users[userId];
    if (!current) return null;
    const updated = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    store.users[userId] = updated;
    await writeStoreAtomic(store);
    return updated;
  });
}

export async function addScan(scan) {
  return withLock(async () => {
    const store = await readStore();
    store.scans.unshift(scan);
    await writeStoreAtomic(store);
    return scan;
  });
}

export async function updateScan(scanId, patch) {
  return withLock(async () => {
    const store = await readStore();
    const idx = store.scans.findIndex((s) => s.id === scanId);
    if (idx === -1) return null;
    store.scans[idx] = { ...store.scans[idx], ...patch };
    await writeStoreAtomic(store);
    return store.scans[idx];
  });
}

export async function getScansByUser(userId) {
  const store = await readStore();
  return store.scans.filter((s) => s.userId === userId);
}

export async function getScanById(scanId, userId) {
  const store = await readStore();
  return store.scans.find((s) => s.id === scanId && s.userId === userId) || null;
}

export async function countUserScansThisMonth(userId) {
  const store = await readStore();
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return store.scans.filter((s) => {
    if (s.userId !== userId) return false;
    const d = new Date(s.createdAt);
    return d.getUTCFullYear() === year && d.getUTCMonth() === month;
  }).length;
}

export async function hasProcessedEvent(eventId) {
  const store = await readStore();
  return Boolean(store.processedEvents[eventId]);
}

export async function markEventProcessed(eventId, type) {
  return withLock(async () => {
    const store = await readStore();
    if (store.processedEvents[eventId]) {
      return false;
    }
    store.processedEvents[eventId] = {
      id: eventId,
      type,
      processedAt: new Date().toISOString(),
    };
    await writeStoreAtomic(store);
    return true;
  });
}
