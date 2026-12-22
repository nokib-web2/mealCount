import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { ApiError, emptyData, mergeMemberChanges, normalizeData, viewData } from './data.js';

const COOKIE = '__Host-mealcount';
const SESSION_SECONDS = 12 * 60 * 60;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const LOGIN_WINDOW = 15 * 60 * 1000;
const ROUTES = {
  '/api/login': ['POST'],
  '/api/logout': ['POST'],
  '/api/state': ['GET', 'PUT'],
  '/api/import': ['POST']
};

function json(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }
  });
}

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function loginFingerprint(member) {
  return digest(JSON.stringify([member.id, member.name, member.phone])).toString('hex');
}

function sessionKey(request) {
  const cookie = request.headers.get('Cookie') ?? '';
  const value = cookie.split(';').map(part => part.trim()).find(part => part.startsWith(COOKIE + '='))
    ?.slice(COOKIE.length + 1);
  return /^[a-f0-9]{64}$/.test(value ?? '') ? 'session:' + digest(value).toString('hex') : null;
}

function sessionCookie(value, maxAge) {
  return COOKIE + '=' + value + '; Path=/; Max-Age=' + maxAge + '; HttpOnly; Secure; SameSite=Strict';
}

async function parseBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
    throw new ApiError(415, 'Send a JSON request.');
  }
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) {
    throw new ApiError(413, 'This database snapshot is too large.');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, 'A JSON body is required.');
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new ApiError(413, 'This database snapshot is too large.');
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    const body = JSON.parse(text + decoder.decode());
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new ApiError(400, 'The request contains invalid JSON.');
  }
}

async function loadSnapshot(snapshots) {
  return (await snapshots.findOne({ _id: 'main' })) ?? { revision: 0, data: emptyData() };
}

function userForMember(member) {
  return { role: 'member', id: member.id, name: member.name, phone: member.phone };
}

async function login(request, env, access, snapshots) {
  const { role, name, phone, password } = await parseBody(request);
  if (!['admin', 'member'].includes(role) || typeof name !== 'string' || name.length > 160) {
    throw new ApiError(400, 'Enter valid login details.');
  }
  if (role === 'admin' && (typeof password !== 'string' || password.length > 1024)) {
    throw new ApiError(400, 'Enter a valid admin password.');
  }

  const now = Date.now();
  const windowNumber = Math.floor(now / LOGIN_WINDOW);
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
  const attempt = await access.findOneAndUpdate(
    { _id: 'login:' + role + ':' + windowNumber + ':' + ip },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((windowNumber + 1) * LOGIN_WINDOW) } },
    { upsert: true, returnDocument: 'after' }
  );
  if (attempt.count > 20) throw new ApiError(429, 'Too many sign-in attempts. Try again in 15 minutes.');

  const snapshot = await loadSnapshot(snapshots);
  let user;
  let fingerprint;
  if (role === 'admin') {
    if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12) {
      throw new ApiError(503, 'The administrator password needs to be configured in Cloudflare.');
    }
    if (timingSafeEqual(digest(password), digest(env.ADMIN_PASSWORD))) {
      user = { role: 'admin', id: 'admin', name: name.trim() || 'Admin', phone: '' };
    }
  } else if (typeof phone === 'string' && phone.length <= 60 && name.trim()) {
    const digits = phone.replace(/[^0-9]/g, '');
    const matches = digits && snapshot.data.members.filter(item =>
      item.name.trim().toLowerCase() === name.trim().toLowerCase() && item.phone.replace(/[^0-9]/g, '') === digits
    );
    if (matches?.length === 1) {
      user = userForMember(matches[0]);
      fingerprint = loginFingerprint(matches[0]);
    }
  }
  if (!user) throw new ApiError(401, 'The login details did not match.');

  const oldKey = sessionKey(request);
  const token = randomBytes(32).toString('hex');
  await access.insertOne({
    _id: 'session:' + digest(token).toString('hex'),
    user, fingerprint: fingerprint ?? null, expiresAt: new Date(now + SESSION_SECONDS * 1000)
  });
  if (oldKey) await access.deleteOne({ _id: oldKey });
  return json(
    { user, data: viewData(snapshot.data, user), revision: snapshot.revision },
    200, { 'Set-Cookie': sessionCookie(token, SESSION_SECONDS) }
  );
}

async function getUser(request, access, snapshot) {
  const key = sessionKey(request);
  const session = key && await access.findOne({ _id: key, expiresAt: { $gt: new Date() } });
  if (!session) throw new ApiError(401, 'Sign in to MealCount.');
  if (session.user.role === 'admin') return session.user;
  const member = snapshot.data.members.find(item => item.id === session.user.id);
  if (!member || loginFingerprint(member) !== session.fingerprint) {
    throw new ApiError(401, 'Your member login changed. Sign in again.');
  }
  return userForMember(member);
}

async function saveSnapshot(snapshots, current, data, mutationId, user) {
  try {
    const result = await snapshots.updateOne(
      { _id: 'main', revision: current.revision },
      { $set: { data, lastUpdate: { mutationId, actorId: user.id } }, $inc: { revision: 1 } },
      { upsert: current.revision === 0 }
    );
    if (result.matchedCount || result.upsertedCount) {
      return json({ user, revision: current.revision + 1, data: viewData(data, user) });
    }
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  throw new ApiError(409, 'MongoDB has newer data. Your local changes were kept.');
}

async function handleApi(request, env, pathname) {
  if (!ROUTES[pathname]) return json({ error: 'Unknown API route.' }, 404);
  if (!ROUTES[pathname].includes(request.method)) {
    return json({ error: 'Method not allowed.' }, 405, { Allow: ROUTES[pathname].join(', ') });
  }
  if (request.method !== 'GET' && request.headers.get('Origin') !== new URL(request.url).origin) {
    return json({ error: 'This request must come from the MealCount site.' }, 403);
  }
  if (!env.MONGODB_URI) return json({ error: 'MongoDB is not configured in Cloudflare.' }, 503);
  const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 6000, maxPoolSize: 1 });
  try {
    const db = client.db(env.MONGODB_DATABASE || 'mealcount');
    const snapshots = db.collection('mealcount_snapshots');
    const access = db.collection('mealcount_access');
    if (pathname === '/api/login') return await login(request, env, access, snapshots);
    if (pathname === '/api/logout') {
      const key = sessionKey(request);
      if (key) await access.deleteOne({ _id: key });
      return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
    }

    const snapshot = await loadSnapshot(snapshots);
    const user = await getUser(request, access, snapshot);
    if (request.method === 'GET') {
      return json({ user, data: viewData(snapshot.data, user), revision: snapshot.revision });
    }
    if (pathname === '/api/import' && user.role !== 'admin') throw new ApiError(403, 'Admin access is required.');
    const { data, revision, mutationId } = await parseBody(request);
    if (!Number.isSafeInteger(revision) || revision < 0 || typeof mutationId !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(mutationId)) throw new ApiError(400, 'Invalid revision or request identifier.');
    if (snapshot.lastUpdate?.mutationId === mutationId && snapshot.lastUpdate.actorId === user.id &&
        snapshot.revision === revision + 1) {
      return json({ user, revision: snapshot.revision, data: viewData(snapshot.data, user) });
    }
    if (pathname === '/api/import' && snapshot.revision !== 0) {
      throw new ApiError(409, 'Import is available before the first write to MongoDB.');
    }
    if (revision !== snapshot.revision) throw new ApiError(409, 'MongoDB has newer data. Your local changes were kept.');
    const validated = normalizeData(data);
    const updated = user.role === 'admin' ? validated : mergeMemberChanges(snapshot.data, validated, user);
    return await saveSnapshot(snapshots, snapshot, updated, mutationId, user);
  } finally {
    await client.close().catch(() => {});
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env, pathname);
    } catch (error) {
      if (error instanceof ApiError) return json({ error: error.message }, error.status);
      console.error(JSON.stringify({ message: 'MealCount database request failed', path: pathname, name: error?.name ?? 'Error', code: error?.code ?? null }));
      return json({ error: 'Could not reach the MealCount database. Try again shortly.' }, 503);
    }
  }
};
