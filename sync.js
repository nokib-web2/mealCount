const CACHE_KEY = 'mealcount_mongodb';
const DATA_FIELDS = ['members', 'meals', 'costs', 'logs', 'monthlyBackups', 'mealOffNotices'];
const emptyState = () => ({
  currentUser: null, members: [], meals: {}, costs: [], logs: [], monthlyBackups: {}, mealOffNotices: []
});

let state = emptyState();
let revision = 0;
let pending = null;
let activeSync = null;
let loginInProgress = false;
let lastVisibilitySync = 0;

function notify(message, type = 'info') {
  if (typeof showToast === 'function') showToast(message, type);
  else alert(message);
}

function setLoginError(message = '') {
  const el = document.getElementById('loginError');
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('hidden', !message);
}

function setLoginLoading(loading, role) {
  const btn = document.getElementById(role === 'admin' ? 'adminLoginBtn' : 'memberLoginBtn');
  if (!btn) return;
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.disabled = loading;
  btn.classList.toggle('opacity-70', loading);
  btn.textContent = loading ? 'Signing in…' : btn.dataset.label;
}

function loadCachedState() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY));
    return cached?.state?.currentUser && Number.isSafeInteger(cached.revision) ? cached : null;
  } catch {
    return null;
  }
}

function cacheState() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ state, revision, pending }));
    return true;
  } catch {
    return false;
  }
}

function dataSnapshot(source = state) {
  return Object.fromEntries(DATA_FIELDS.map(key => [key, source[key]]));
}

function currentIdentity(user) {
  return user ? user.role + ':' + user.id : null;
}

function showDatabaseStatus(message, failed = false) {
  const badge = document.getElementById('databaseBadge');
  badge.textContent = message;
  badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded ' +
    (failed ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700');
  for (const status of document.querySelectorAll('[data-database-status]')) {
    status.textContent = message;
    status.classList.toggle('text-amber-800', failed);
  }
  document.getElementById('draftActions').classList.toggle('hidden', !pending);
  const driveImport = document.getElementById('driveImport');
  if (driveImport) driveImport.classList.toggle('hidden', revision !== 0 || !!pending);
}

async function api(route, options = {}) {
  const response = await fetch('/api/' + route, {
    method: options.method || 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    ...(options.body && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options.body)
    })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !Object.keys(body).length) {
    const error = new Error(body.error || 'The Cloudflare API is unavailable.');
    error.status = response.status;
    throw error;
  }
  return body;
}

function applySnapshot(response, cached) {
  if (cached?.pending && currentIdentity(cached.state.currentUser) === currentIdentity(response.user)) {
    state = { ...cached.state, currentUser: response.user };
    revision = cached.revision;
    pending = cached.pending;
  } else {
    state = { ...emptyState(), ...response.data, currentUser: response.user };
    revision = response.revision;
    pending = null;
  }
  cacheState();
  render();
}

async function initializeDatabase() {
  const cached = loadCachedState();
  try {
    const response = await api('state');
    if (loginInProgress || state.currentUser) return;
    if (cached?.pending && currentIdentity(cached.state.currentUser) !== currentIdentity(response.user)) {
      showDatabaseStatus('Sign in as the previous user to recover this device’s unsynced changes.', true);
      return;
    }
    applySnapshot(response, cached);
    if (pending) syncDatabase();
    else showDatabaseStatus('Synced');
  } catch (error) {
    if (loginInProgress || state.currentUser) return;
    if (!navigator.onLine && cached) {
      ({ state, revision, pending } = cached);
      render();
      showDatabaseStatus(pending ? 'Offline. Changes pending.' : 'Offline', true);
    } else if (error.status !== 401) {
      showDatabaseStatus(error.message || 'Sync unavailable', true);
    }
  }
}

async function signIn(credentials) {
  if (loginInProgress) return;
  loginInProgress = true;
  setLoginError('');
  setLoginLoading(true, credentials.role);
  const cached = loadCachedState();
  try {
    const data = await api('login', { method: 'POST', body: credentials });
    if (cached?.pending && currentIdentity(cached.state.currentUser) !== currentIdentity(data.user)) {
      await api('logout', { method: 'POST' });
      throw new Error('Sign in as the previous user to sync or download this device’s draft first.');
    }
    applySnapshot(data, cached);
    document.getElementById('adminPin').value = '';
    document.getElementById('loginPhone').value = '';
    setLoginError('');
    showTab('summary');
    if (pending) syncDatabase();
    else {
      showDatabaseStatus('Synced');
      notify('Welcome, ' + (data.user?.name || 'User') + '!', 'success');
    }
  } catch (error) {
    setLoginError(error.message || 'Could not sign in.');
  } finally {
    setLoginLoading(false, credentials.role);
    loginInProgress = false;
  }
}

function save() {
  if (!state.currentUser) return Promise.resolve(false);
  pending = crypto.randomUUID();
  const cached = cacheState();
  render();
  showDatabaseStatus(cached ? 'Changes pending' : 'Local storage is full. Keep this tab open.', !cached);
  return syncDatabase();
}

function syncDatabase() {
  if (activeSync) return activeSync;
  if (!state.currentUser) return Promise.resolve(false);
  activeSync = flushDatabase().finally(() => { activeSync = null; });
  return activeSync;
}

async function flushDatabase() {
  showDatabaseStatus('Syncing…');
  try {
    if (!pending) {
      const response = await api('state');
      if (!pending) applySnapshot(response);
    }
    while (pending) {
      const mutationId = pending;
      const response = await api('state', {
        method: 'PUT',
        body: { data: dataSnapshot(), revision, mutationId }
      });
      revision = response.revision;
      if (pending === mutationId) applySnapshot(response);
      else cacheState();
    }
    showDatabaseStatus('Synced');
    return true;
  } catch (error) {
    showDatabaseStatus(error.status === 409 ? 'Newer data on server. Download draft or reload.' :
      (!navigator.onLine ? 'Offline. Changes pending.' : error.message || 'Sync failed'), true);
    if (error.status === 401) {
      state = emptyState();
      pending = null;
      render();
    }
    return false;
  }
}

function downloadDraft(source = state) {
  const blob = new Blob([JSON.stringify(dataSnapshot(source), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'mealcount-unsynced-draft.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function reloadDatabase() {
  if (activeSync || !state.currentUser) return;
  if (pending && !confirm('Discard local unsynced edits and load the latest MongoDB data?')) return;
  const previousDraft = pending;
  try {
    const response = await api('state');
    if (pending !== previousDraft || !state.currentUser) return;
    applySnapshot(response);
    showDatabaseStatus('Synced');
  } catch (error) {
    showDatabaseStatus(error.message || 'Could not load the latest data.', true);
  }
}

async function closeSession() {
  if (activeSync) await activeSync;
  if (pending && !await syncDatabase() &&
      !confirm('Sign out and discard unsynced edits? You can download a draft first.')) return false;
  try {
    await api('logout', { method: 'POST' });
    state = emptyState();
    pending = null;
    revision = 0;
    try {
      localStorage.removeItem(CACHE_KEY);
    } catch {
      // Sign-out still clears the active session when browser storage is blocked.
    }
    showDatabaseStatus('Ready');
    render();
    return true;
  } catch (error) {
    notify(error.message || 'Could not sign out.', 'error');
    return false;
  }
}

window.addEventListener('online', () => state.currentUser ? syncDatabase() : initializeDatabase());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.currentUser || !navigator.onLine || activeSync || pending) return;
  const now = Date.now();
  if (now - lastVisibilitySync < 15000) return;
  lastVisibilitySync = now;
  syncDatabase();
});
