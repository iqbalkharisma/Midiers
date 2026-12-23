/* =========================================================
   IT Support Midi — Core Application Logic
   ========================================================= */

const STORAGE_KEYS = {
  THEME: 'midi_theme',
  USERS: 'midi_users',
  SESSION: 'midi_session',
  ITEMS: 'midi_playbook_items',
  LAST_COPIED: 'midi_last_copied',
  MOTION: 'midi_motion'
};

// State
let currentPage = 'dashboard';
let currentFilter = 'all';
let pendingDeleteId = null;
let editingItemId = null;
let pendingImportItems = null;
let otpResetEmail = null;
let otpPurpose = 'recovery'; // 'signup' | 'recovery' | 'mfa'
let otpTimerInterval = null;
let pendingMfa = null;
let enrollFactorId = null;

// ================= INITIALIZATION =================
document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  updateAuthModeBadge();
  await initDefaultUser();
  initAuthListeners();
  initAppListeners();
  const handledRecovery = await handleAuthRedirectHash();
  if (!handledRecovery) checkSession();
  initPatrolBot();
  registerServiceWorker();
});

async function handleAuthRedirectHash() {
  if (!isSupabaseMode()) return;
  const rawHash = window.location.hash || '';
  if (!rawHash || (!rawHash.includes('access_token=') && !rawHash.includes('error_description='))) return;

  const params = new URLSearchParams(rawHash.replace(/^#/, ''));
  // Clean sensitive token/error immediately from the address bar
  try {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  } catch {}

  const errDesc = params.get('error_description') || params.get('error');
  if (errDesc) {
    showToast(`Verifikasi gagal: ${errDesc.replace(/\+/g, ' ')}`, 'error');
    return;
  }

  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token') || '';
  const type = params.get('type') || '';
  if (!accessToken) return;

  try {
    const { supabaseUrl, supabaseAnonKey } = getAuthConfig();
    const base = String(supabaseUrl || '').trim().replace(/\/+$/, '');
    const res = await fetch(`${base}/auth/v1/user`, {
      headers: {
        apikey: String(supabaseAnonKey || '').trim(),
        Authorization: `Bearer ${accessToken}`
      }
    });
    if (!res.ok) throw new Error('Token verifikasi tidak valid atau kedaluwarsa.');
    const user = await res.json();
    const email = user.email || '';
    const name = (user.user_metadata && user.user_metadata.name) || email;
    saveSession({ name, email, userId: user.id, accessToken, refreshToken }, type !== 'recovery');

    if (type === 'recovery') {
      showAuthView();
      switchAuthForm('form-reset', false);
      showToast('Tautan reset terverifikasi! Buat password baru.', 'success');
      return true;
    } else {
      showToast(`Email terverifikasi! Selamat datang, ${name}`, 'success');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
  return false;
}

function getAuthRedirectParam() {
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return '';
  const target = `${window.location.origin}${window.location.pathname}`;
  return `?redirect_to=${encodeURIComponent(target)}`;
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

// ================= AUTH CONFIG & HASHING =================
function getAuthConfig() {
  return window.MIDI_AUTH_CONFIG || { mode: 'local', supabaseUrl: '', supabaseAnonKey: '' };
}

function isSupabaseMode() {
  const cfg = getAuthConfig();
  return cfg.mode === 'supabase' && Boolean(String(cfg.supabaseUrl || '').trim() && String(cfg.supabaseAnonKey || '').trim());
}

function isSupabasePendingConfig() {
  const cfg = getAuthConfig();
  return cfg.mode === 'supabase' && !isSupabaseMode();
}

function updateAuthModeBadge() {
  const badge = document.getElementById('auth-mode-badge');
  if (!badge) return;
  badge.classList.remove('is-online', 'is-warning');
  if (isSupabaseMode()) {
    badge.textContent = 'Supabase Cloud • Auth & Sync';
    badge.classList.add('is-online');
  } else if (isSupabasePendingConfig()) {
    badge.textContent = 'Supabase • Isi URL & Key di auth-config.js';
    badge.classList.add('is-warning');
  } else {
    badge.textContent = 'Mode Lokal • Offline Ready';
  }
}

async function hashPassword(password) {
  if (window.crypto && window.crypto.subtle) {
    const data = new TextEncoder().encode(`midi-salt-v1:${password}`);
    const digest = await window.crypto.subtle.digest('SHA-256', data);
    return 'sha256:' + Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return password;
}

async function supabaseMfaRequest(path, { method = 'GET', body = null, accessToken = '' } = {}) {
  const { supabaseUrl, supabaseAnonKey } = getAuthConfig();
  const base = String(supabaseUrl || '').trim().replace(/\/+$/, '');
  const key = String(supabaseAnonKey || '').trim();
  const res = await fetch(`${base}/auth/v1/${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${accessToken}`
    },
    body: body !== null ? JSON.stringify(body) : undefined
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.msg || data.message || data.error_description || data.error || 'Proses Authenticator gagal.');
  return data;
}

// ================= SUPABASE CLOUD SYNC (public.playbook_items) =================
let isSyncingCloud = false;

function itemToCloudRow(item, userId) {
  return {
    user_id: userId,
    id: item.id,
    type: item.type,
    category: item.category || 'Umum',
    title: item.title,
    description: item.desc || '',
    risk: item.risk === 'danger' ? 'danger' : 'safe',
    pinned: Boolean(item.pinned),
    tags: Array.isArray(item.tags) ? item.tags : [],
    content: item.content,
    updated_at: new Date().toISOString()
  };
}

function cloudRowToItem(row) {
  return {
    id: row.id,
    type: row.type,
    category: row.category || 'Umum',
    title: row.title,
    desc: row.description || '',
    risk: row.risk === 'danger' ? 'danger' : 'safe',
    pinned: Boolean(row.pinned),
    tags: Array.isArray(row.tags) ? row.tags : [],
    content: row.content,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at.slice(0, 10) : new Date().toISOString().slice(0, 10)
  };
}

async function refreshSupabaseSession() {
  const session = getStoredSession();
  if (!session || !session.refreshToken) return null;
  try {
    const res = await supabaseAuthRequest('token?grant_type=refresh_token', {
      refresh_token: session.refreshToken
    });
    const updated = {
      ...session,
      userId: (res.user && res.user.id) || session.userId,
      name: (res.user && res.user.user_metadata && res.user.user_metadata.name) || session.name,
      email: (res.user && res.user.email) || session.email,
      accessToken: res.access_token,
      refreshToken: res.refresh_token || session.refreshToken
    };
    const remember = Boolean(localStorage.getItem(STORAGE_KEYS.SESSION));
    saveSession(updated, remember);
    return updated;
  } catch {
    return null;
  }
}

async function cloudRestRequest(path, { method = 'GET', body = null, headers = {}, _retried = false } = {}) {
  const session = getStoredSession();
  if (!isSupabaseMode() || !session || !session.accessToken) return null;
  const { supabaseUrl, supabaseAnonKey } = getAuthConfig();
  const base = String(supabaseUrl || '').trim().replace(/\/+$/, '');
  const key = String(supabaseAnonKey || '').trim();

  const res = await fetch(`${base}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json',
      ...headers
    },
    body: body !== null ? JSON.stringify(body) : undefined
  });

  if (res.status === 401 && !_retried) {
    const refreshed = await refreshSupabaseSession();
    if (refreshed && refreshed.accessToken) {
      return cloudRestRequest(path, { method, body, headers, _retried: true });
    }
    clearSession();
    showToast('Sesi berakhir. Silakan Sign In kembali.', 'warning');
    showAuthView();
    return null;
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || err.error || `Sync gagal (HTTP ${res.status})`);
  }
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? safeJsonParse(text, null) : null;
}

async function upsertCloudItems(items) {
  const session = getStoredSession();
  if (!isSupabaseMode() || !session || !session.accessToken || !session.userId) return;
  if (!Array.isArray(items) || items.length === 0) return;
  try {
    const rows = items.map(it => itemToCloudRow(it, session.userId));
    await cloudRestRequest('playbook_items?on_conflict=user_id,id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: rows
    });
  } catch (err) {
    showToast(`Offline / gagal sync: ${err.message}`, 'warning');
  }
}

async function deleteCloudItem(id) {
  const session = getStoredSession();
  if (!isSupabaseMode() || !session || !session.accessToken || !session.userId) return;
  try {
    await cloudRestRequest(
      `playbook_items?user_id=eq.${encodeURIComponent(session.userId)}&id=eq.${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
  } catch (err) {
    showToast(`Gagal hapus di cloud: ${err.message}`, 'warning');
  }
}

async function replaceCloudItems(items) {
  const session = getStoredSession();
  if (!isSupabaseMode() || !session || !session.accessToken || !session.userId) return;
  try {
    await cloudRestRequest(
      `playbook_items?user_id=eq.${encodeURIComponent(session.userId)}`,
      { method: 'DELETE' }
    );
    await upsertCloudItems(items);
  } catch (err) {
    showToast(`Gagal ganti data di cloud: ${err.message}`, 'warning');
  }
}

async function syncFromSupabase() {
  const session = getStoredSession();
  if (!isSupabaseMode() || !session || !session.accessToken || isSyncingCloud) return;
  isSyncingCloud = true;
  try {
    const rows = await cloudRestRequest('playbook_items?select=*&order=updated_at.desc');
    if (!Array.isArray(rows)) return;

    if (rows.length === 0) {
      const localItems = getItems();
      if (localItems.length > 0 && session.userId) {
        await upsertCloudItems(localItems);
        showToast('Panduan awal disinkronkan ke cloud Supabase.', 'success');
      }
      return;
    }

    const mapped = rows.map(cloudRowToItem);
    saveItems(mapped);
    renderPage();
  } catch (err) {
    showToast(`Mode offline aktif (${err.message})`, 'warning');
  } finally {
    isSyncingCloud = false;
  }
}

// ================= THEME =================
function applyThemeMeta(theme) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#f8fafc' : '#0b0d12');
}

function initTheme() {
  const saved = localStorage.getItem(STORAGE_KEYS.THEME) || 'dark';
  document.documentElement.setAttribute('data-theme', saved);
  applyThemeMeta(saved);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme');
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem(STORAGE_KEYS.THEME, next);
  applyThemeMeta(next);
}

// ================= TOAST =================
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);

  if (typeof gsap !== 'undefined') {
    gsap.fromTo(toast, { y: 20, opacity: 0 }, { y: 0, opacity: 1, duration: 0.25, ease: 'power2.out' });
  }

  setTimeout(() => {
    if (typeof gsap !== 'undefined') {
      gsap.to(toast, {
        y: 10, opacity: 0, duration: 0.2,
        onComplete: () => toast.remove()
      });
    } else {
      toast.remove();
    }
  }, 3200);
}

// ================= AUTHENTICATION =================
function safeJsonParse(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function getStoredSession() {
  return safeJsonParse(localStorage.getItem(STORAGE_KEYS.SESSION), null)
    || safeJsonParse(sessionStorage.getItem(STORAGE_KEYS.SESSION), null);
}

function saveSession(session, remember = true) {
  localStorage.removeItem(STORAGE_KEYS.SESSION);
  sessionStorage.removeItem(STORAGE_KEYS.SESSION);
  const store = remember ? localStorage : sessionStorage;
  store.setItem(STORAGE_KEYS.SESSION, JSON.stringify(session));
}

function clearSession() {
  localStorage.removeItem(STORAGE_KEYS.SESSION);
  sessionStorage.removeItem(STORAGE_KEYS.SESSION);
}

async function initDefaultUser() {
  const pinHash = await hashPassword('020920');
  const registeredUsers = [
    {
      name: 'IT Support Midi',
      employed: '0226083725',
      email: '0226083725',
      passwordHash: pinHash
    }
  ];
  localStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify(registeredUsers));
}

function getUsers() {
  const parsed = safeJsonParse(localStorage.getItem(STORAGE_KEYS.USERS), []);
  return Array.isArray(parsed) ? parsed : [];
}

function checkSession() {
  const session = getStoredSession();
  const users = getUsers();
  const isRegistered = session && users.some(u => (u.employed || u.email) === (session.employed || session.email));
  if (isRegistered) {
    enterApp(session);
  } else {
    clearSession();
    showAuthView();
  }
}

function showAuthView() {
  document.getElementById('auth-view').classList.remove('hidden');
  document.getElementById('app-view').classList.add('hidden');
  if (typeof gsap !== 'undefined') {
    gsap.fromTo('#auth-card', { y: 18, opacity: 0, scale: 0.98 }, { y: 0, opacity: 1, scale: 1, duration: 0.4, ease: 'power3.out' });
  }
}

function enterApp(user) {
  document.getElementById('auth-view').classList.add('hidden');
  document.getElementById('app-view').classList.remove('hidden');
  document.getElementById('user-display-name').textContent = user.name || user.email;
  const mfaBtn = document.getElementById('btn-setup-mfa');
  if (mfaBtn) mfaBtn.classList.toggle('hidden', !isSupabaseMode());
  renderPage();
  if (isSupabaseMode()) {
    syncFromSupabase();
    refreshMfaStatusDot();
  }
}

function switchAuthForm(formId, showTabs = true) {
  document.querySelectorAll('.auth-form').forEach(f => f.classList.remove('active'));
  document.getElementById(formId).classList.add('active');
  document.getElementById('auth-tabs').style.display = showTabs ? 'grid' : 'none';
}

function initAuthListeners() {
  document.getElementById('auth-theme-toggle').addEventListener('click', toggleTheme);
  document.getElementById('app-theme-toggle').addEventListener('click', toggleTheme);

  // Segmented Tabs
  document.querySelectorAll('.seg-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.seg-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.authTab === 'signin' ? 'form-signin' : 'form-signup';
      switchAuthForm(target, true);
    });
  });

  // Password Eye Toggle
  document.querySelectorAll('.toggle-pw-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.target);
      input.type = input.type === 'password' ? 'text' : 'password';
    });
  });

  // Sign In (Registered Employed & PIN Only)
  document.getElementById('form-signin').addEventListener('submit', async e => {
    e.preventDefault();
    const employed = document.getElementById('signin-email').value.trim();
    const pin = document.getElementById('signin-password').value.trim();
    const remember = document.getElementById('signin-remember').checked;

    const pinHash = await hashPassword(pin);
    const users = getUsers();
    const user = users.find(u => (u.employed || u.email) === employed && u.passwordHash === pinHash);
    if (!user) {
      showToast('ID Employed atau PIN tidak terdaftar / salah.', 'error');
      return;
    }
    saveSession({ name: user.name, employed: user.employed, email: user.employed }, remember);
    document.getElementById('signin-password').value = '';
    showToast(`Selamat datang, ${user.name}`, 'success');
    enterApp(user);
  });

  // Logout
  document.getElementById('btn-logout').addEventListener('click', () => {
    clearSession();
    document.getElementById('signin-password').value = '';
    showToast('Berhasil logout.', 'info');
    showAuthView();
  });
}

function openOtpForm(email, purpose) {
  otpResetEmail = email;
  otpPurpose = purpose === 'signup' ? 'signup' : (purpose === 'mfa' ? 'mfa' : 'recovery');
  document.getElementById('otp-target-email').textContent = email;

  const badge = document.getElementById('otp-step-badge');
  const submitBtn = document.getElementById('otp-submit-btn');
  const resendRow = document.querySelector('.otp-resend-row');
  const descEl = document.querySelector('#form-otp .otp-desc');

  if (otpPurpose === 'mfa') {
    badge.textContent = 'Verifikasi 2FA • Authenticator';
    submitBtn.textContent = 'Verifikasi & Masuk';
    descEl.innerHTML = `Masukkan 6 digit kode dari aplikasi <strong>Google / Microsoft Authenticator</strong> untuk <strong>${escapeHtml(email)}</strong>`;
    if (resendRow) resendRow.style.display = 'none';
  } else if (otpPurpose === 'signup') {
    badge.textContent = 'Verifikasi Akun Baru • OTP Email';
    submitBtn.textContent = 'Verifikasi & Masuk';
    descEl.innerHTML = `Masukkan 6 digit kode OTP yang dikirim ke <strong id="otp-target-email">${escapeHtml(email)}</strong>`;
    if (resendRow) resendRow.style.display = 'flex';
    startOtpCountdown();
  } else {
    badge.textContent = 'Reset Password • Langkah 2/3';
    submitBtn.textContent = 'Verifikasi OTP';
    descEl.innerHTML = `Masukkan 6 digit kode OTP yang dikirim ke <strong id="otp-target-email">${escapeHtml(email)}</strong>`;
    if (resendRow) resendRow.style.display = 'flex';
    startOtpCountdown();
  }

  const otpBoxes = document.querySelectorAll('.otp-box');
  otpBoxes.forEach(b => { b.value = ''; });
  switchAuthForm('form-otp', false);
  setTimeout(() => { if (otpBoxes[0]) otpBoxes[0].focus(); }, 60);
}

function startOtpCountdown() {
  let seconds = 45;
  const countdownEl = document.getElementById('otp-countdown');
  const resendBtn = document.getElementById('btn-resend-otp');
  resendBtn.disabled = true;
  clearInterval(otpTimerInterval);
  countdownEl.textContent = `00:45`;
  otpTimerInterval = setInterval(() => {
    seconds--;
    countdownEl.textContent = `00:${String(seconds).padStart(2, '0')}`;
    if (seconds <= 0) {
      clearInterval(otpTimerInterval);
      resendBtn.disabled = false;
      countdownEl.textContent = '00:00';
    }
  }, 1000);
}

// ================= DATA MANAGEMENT =================
function getItems() {
  const saved = localStorage.getItem(STORAGE_KEYS.ITEMS);
  if (!saved) {
    localStorage.setItem(STORAGE_KEYS.ITEMS, JSON.stringify(DEFAULT_PLAYBOOK_ITEMS));
    return DEFAULT_PLAYBOOK_ITEMS;
  }
  const parsed = safeJsonParse(saved, null);
  return Array.isArray(parsed) ? parsed : DEFAULT_PLAYBOOK_ITEMS;
}

function sanitizeImportedItem(item) {
  if (!item || typeof item !== 'object') return null;
  const allowedTypes = ['sql', 'hardware', 'sop'];
  const type = allowedTypes.includes(item.type) ? item.type : null;
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  const content = typeof item.content === 'string' ? item.content : '';
  if (!type || !title || !content) return null;
  return {
    id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    type,
    category: typeof item.category === 'string' && item.category.trim() ? item.category.trim() : 'Umum',
    title,
    desc: typeof item.desc === 'string' ? item.desc : '',
    risk: item.risk === 'danger' ? 'danger' : 'safe',
    pinned: Boolean(item.pinned),
    tags: Array.isArray(item.tags) ? item.tags.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim()) : [],
    content,
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString().slice(0, 10)
  };
}

function saveItems(items) {
  localStorage.setItem(STORAGE_KEYS.ITEMS, JSON.stringify(items));
}

// ================= APP LISTENERS =================
function initAppListeners() {
  // Sidebar Nav
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentPage = btn.dataset.page;
      currentFilter = 'all';
      closeMobileSidebar();
      renderPage();
    });
  });

  // Mobile Menu
  document.getElementById('btn-mobile-menu').addEventListener('click', () => {
    document.getElementById('sidebar').classList.add('open');
    document.getElementById('sidebar-overlay').classList.add('active');
  });
  document.getElementById('sidebar-overlay').addEventListener('click', closeMobileSidebar);

  // Modals Close
  document.querySelectorAll('.modal-close').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.close).classList.add('hidden');
    });
  });

  // Add Item Modal
  document.getElementById('btn-add-item').addEventListener('click', () => openItemModal(null));

  document.getElementById('add-type').addEventListener('change', e => updateModalTypeUI(e.target.value));

  document.getElementById('form-add-item').addEventListener('submit', e => {
    e.preventDefault();
    const type = document.getElementById('add-type').value;
    const category = document.getElementById('add-category').value.trim();
    const title = document.getElementById('add-title').value.trim();
    const risk = type === 'sql' ? document.getElementById('add-risk').value : 'safe';
    const tagsRaw = document.getElementById('add-tags').value.trim();
    const desc = document.getElementById('add-desc').value.trim();
    const content = document.getElementById('add-content').value.trim();
    const today = new Date().toISOString().slice(0, 10);
    const parsedTags = tagsRaw ? tagsRaw.split(',').map(t => t.trim()).filter(Boolean) : [];

    const items = getItems();
    if (editingItemId) {
      let editedObj = null;
      const updated = items.map(i => {
        if (i.id !== editingItemId) return i;
        editedObj = {
          ...i,
          type,
          category,
          title,
          desc,
          risk,
          tags: parsedTags,
          content,
          updatedAt: today
        };
        return editedObj;
      });
      saveItems(updated);
      if (editedObj) upsertCloudItems([editedObj]);
      showToast('Catatan berhasil diperbarui!', 'success');
    } else {
      const newItem = {
        id: `${type}-${Date.now()}`,
        type,
        category,
        title,
        desc,
        risk,
        pinned: false,
        tags: parsedTags,
        content,
        updatedAt: today
      };
      items.unshift(newItem);
      saveItems(items);
      upsertCloudItems([newItem]);
      showToast('Catatan baru berhasil disimpan!', 'success');
    }

    editingItemId = null;
    document.getElementById('form-add-item').reset();
    document.getElementById('modal-add').classList.add('hidden');
    renderPage();
  });

  // Confirm Delete
  document.getElementById('btn-confirm-delete').addEventListener('click', () => {
    if (!pendingDeleteId) return;
    const targetId = pendingDeleteId;
    const items = getItems().filter(i => i.id !== targetId);
    saveItems(items);
    deleteCloudItem(targetId);
    pendingDeleteId = null;
    document.getElementById('modal-confirm').classList.add('hidden');
    showToast('Catatan dihapus.', 'info');
    renderPage();
  });

  // Command Palette (Ctrl+K)
  document.getElementById('btn-open-search').addEventListener('click', openSearchModal);
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (!document.getElementById('app-view').classList.contains('hidden')) {
        openSearchModal();
      }
    }
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-backdrop').forEach(m => m.classList.add('hidden'));
    }
  });

  document.getElementById('cp-input').addEventListener('input', e => {
    renderSearchResults(e.target.value);
  });

  // Export JSON
  document.getElementById('btn-export-json').addEventListener('click', () => {
    const dataStr = JSON.stringify(getItems(), null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `it-support-midi-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Backup JSON berhasil diunduh.', 'success');
  });

  // Import JSON (with safe Merge vs Replace dialog)
  document.getElementById('btn-import-json').addEventListener('click', () => {
    const input = document.getElementById('import-file-input');
    input.value = '';
    input.click();
  });
  const mobileImportBtn = document.getElementById('btn-mobile-import');
  if (mobileImportBtn) {
    mobileImportBtn.addEventListener('click', () => {
      closeMobileSidebar();
      document.getElementById('btn-import-json').click();
    });
  }
  const mobileExportBtn = document.getElementById('btn-mobile-export');
  if (mobileExportBtn) {
    mobileExportBtn.addEventListener('click', () => {
      closeMobileSidebar();
      document.getElementById('btn-export-json').click();
    });
  }
  document.getElementById('import-file-input').addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const parsed = JSON.parse(ev.target.result);
        if (!Array.isArray(parsed)) throw new Error('Format tidak valid');
        pendingImportItems = parsed;
        document.getElementById('import-confirm-text').textContent =
          `Ditemukan ${parsed.length} catatan di file backup. Pilih Gabung agar catatan lama tetap aman, atau Ganti Semua untuk menimpa.`;
        document.getElementById('modal-import').classList.remove('hidden');
      } catch {
        showToast('File JSON tidak valid.', 'error');
      }
    };
    reader.readAsText(file);
  });

  document.getElementById('btn-import-merge').addEventListener('click', () => {
    if (!pendingImportItems) return;
    const current = getItems();
    const map = new Map(current.map(i => [i.id, i]));
    let added = 0;
    pendingImportItems.forEach(raw => {
      const clean = sanitizeImportedItem(raw);
      if (clean) {
        if (!map.has(clean.id)) added++;
        map.set(clean.id, clean);
      }
    });
    const merged = Array.from(map.values());
    saveItems(merged);
    upsertCloudItems(merged);
    pendingImportItems = null;
    document.getElementById('modal-import').classList.add('hidden');
    showToast(`Import gabung selesai (+${added} catatan baru).`, 'success');
    renderPage();
  });

  document.getElementById('btn-import-replace').addEventListener('click', () => {
    if (!pendingImportItems) return;
    const valid = pendingImportItems.map(sanitizeImportedItem).filter(Boolean);
    if (valid.length === 0) {
      showToast('Tidak ada catatan valid di file JSON tersebut.', 'error');
      return;
    }
    saveItems(valid);
    replaceCloudItems(valid);
    pendingImportItems = null;
    document.getElementById('modal-import').classList.add('hidden');
    showToast(`Berhasil ganti dengan ${valid.length} catatan.`, 'success');
    renderPage();
  });

  window.addEventListener('online', () => {
    if (isSupabaseMode()) syncFromSupabase();
  });

  // Authenticator 2FA (TOTP) setup modal
  const mfaBtn = document.getElementById('btn-setup-mfa');
  if (mfaBtn) {
    mfaBtn.addEventListener('click', openMfaSetupModal);
  }
  const copySecretBtn = document.getElementById('btn-copy-mfa-secret');
  if (copySecretBtn) {
    copySecretBtn.addEventListener('click', () => {
      const secret = document.getElementById('mfa-secret-text').textContent;
      if (secret && secret !== '----') {
        copyTextSafe(secret).then(() => showToast('Kode rahasia disalin!', 'success'));
      }
    });
  }
  const mfaVerifyForm = document.getElementById('form-mfa-verify');
  if (mfaVerifyForm) {
    mfaVerifyForm.addEventListener('submit', async e => {
      e.preventDefault();
      const session = getStoredSession();
      if (!session || !session.accessToken || !enrollFactorId) return;
      const code = document.getElementById('mfa-verify-code').value.replace(/\D/g, '');
      if (code.length !== 6) {
        showToast('Masukkan 6 digit kode dari aplikasi Authenticator.', 'error');
        return;
      }
      try {
        const ch = await supabaseMfaRequest(`factors/${enrollFactorId}/challenge`, {
          method: 'POST',
          accessToken: session.accessToken
        });
        const res = await supabaseMfaRequest(`factors/${enrollFactorId}/verify`, {
          method: 'POST',
          accessToken: session.accessToken,
          body: { challenge_id: ch.id, code }
        });
        const remember = Boolean(localStorage.getItem(STORAGE_KEYS.SESSION));
        saveSession({ ...session, accessToken: res.access_token, refreshToken: res.refresh_token }, remember);
        document.getElementById('mfa-verify-code').value = '';
        document.getElementById('modal-mfa').classList.add('hidden');
        refreshMfaStatusDot();
        showToast('Google Authenticator berhasil diaktifkan!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }
  const disableMfaBtn = document.getElementById('btn-disable-mfa');
  if (disableMfaBtn) {
    disableMfaBtn.addEventListener('click', async () => {
      const session = getStoredSession();
      if (!session || !session.accessToken || !enrollFactorId) return;
      try {
        await supabaseMfaRequest(`factors/${enrollFactorId}`, {
          method: 'DELETE',
          accessToken: session.accessToken
        });
        enrollFactorId = null;
        document.getElementById('modal-mfa').classList.add('hidden');
        refreshMfaStatusDot();
        showToast('Authenticator 2FA dinonaktifkan.', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }
}

async function refreshMfaStatusDot() {
  const dot = document.getElementById('mfa-status-dot');
  const session = getStoredSession();
  if (!dot || !isSupabaseMode() || !session || !session.accessToken) return;
  try {
    const factors = await supabaseMfaRequest('factors', { accessToken: session.accessToken });
    const hasVerified = Array.isArray(factors) && factors.some(f => f.factor_type === 'totp' && f.status === 'verified');
    dot.classList.toggle('active', hasVerified);
  } catch {}
}

async function openMfaSetupModal() {
  if (!isSupabaseMode()) {
    showToast('Authenticator 2FA hanya tersedia di mode Supabase Cloud.', 'warning');
    return;
  }
  const session = getStoredSession();
  if (!session || !session.accessToken) return;

  const modal = document.getElementById('modal-mfa');
  const enrollView = document.getElementById('mfa-enroll-view');
  const activeView = document.getElementById('mfa-active-view');
  enrollView.classList.add('hidden');
  activeView.classList.add('hidden');
  modal.classList.remove('hidden');

  try {
    const factors = await supabaseMfaRequest('factors', { accessToken: session.accessToken });
    const verified = Array.isArray(factors) ? factors.find(f => f.factor_type === 'totp' && f.status === 'verified') : null;
    if (verified) {
      enrollFactorId = verified.id;
      activeView.classList.remove('hidden');
      return;
    }

    // Clean up any stale unverified TOTP factors before enrolling a fresh one
    if (Array.isArray(factors)) {
      for (const f of factors.filter(x => x.factor_type === 'totp' && x.status !== 'verified')) {
        await supabaseMfaRequest(`factors/${f.id}`, { method: 'DELETE', accessToken: session.accessToken }).catch(() => {});
      }
    }

    const enrolled = await supabaseMfaRequest('factors', {
      method: 'POST',
      accessToken: session.accessToken,
      body: { factor_type: 'totp', friendly_name: 'IT Support Midi' }
    });
    enrollFactorId = enrolled.id;
    document.getElementById('mfa-qr-img').src = enrolled.totp.qr_code;
    document.getElementById('mfa-secret-text').textContent = enrolled.totp.secret;
    document.getElementById('mfa-verify-code').value = '';
    enrollView.classList.remove('hidden');
    setTimeout(() => document.getElementById('mfa-verify-code').focus(), 60);
  } catch (err) {
    modal.classList.add('hidden');
    showToast(err.message, 'error');
  }
}

function updateModalTypeUI(type) {
  const isSql = type === 'sql';
  document.getElementById('add-sql-options').style.display = isSql ? 'grid' : 'none';
  document.getElementById('add-content-label').innerHTML = isSql
    ? 'Syntak SQL (Gunakan <code>{{nama_param}}</code> untuk input dinamis)'
    : 'Langkah Perbaikan / Checklist (1 baris = 1 langkah)';
}

function openItemModal(item) {
  const modal = document.getElementById('modal-add');
  const titleEl = document.getElementById('modal-add-title');
  const submitBtn = document.getElementById('btn-add-submit');
  if (item) {
    editingItemId = item.id;
    titleEl.textContent = 'Edit Catatan / Query';
    submitBtn.textContent = 'Simpan Perubahan';
    document.getElementById('add-type').value = item.type;
    document.getElementById('add-category').value = item.category || '';
    document.getElementById('add-title').value = item.title || '';
    document.getElementById('add-risk').value = item.risk || 'safe';
    document.getElementById('add-tags').value = Array.isArray(item.tags) ? item.tags.join(', ') : '';
    document.getElementById('add-desc').value = item.desc || '';
    document.getElementById('add-content').value = item.content || '';
    updateModalTypeUI(item.type);
  } else {
    editingItemId = null;
    titleEl.textContent = '+ Tambah Catatan / Query Manual';
    submitBtn.textContent = 'Simpan ke Playbook';
    document.getElementById('form-add-item').reset();
    const defaultType = currentPage === 'dashboard' ? 'sql' : currentPage;
    document.getElementById('add-type').value = defaultType;
    updateModalTypeUI(defaultType);
  }
  modal.classList.remove('hidden');
  setTimeout(() => document.getElementById('add-title').focus(), 40);
}

function closeMobileSidebar() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebar-overlay').classList.remove('active');
}

// ================= RENDERING =================
const CARD_ICONS = {
  pin: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
  edit: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`,
  dup: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`,
  trash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`,
  copy: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`,
  check: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`
};

function renderPage(highlightId = null) {
  const main = document.getElementById('main-content');
  const items = getItems();

  if (currentPage === 'dashboard') {
    const pinned = items.filter(i => i.pinned);
    const sqlCount = items.filter(i => i.type === 'sql').length;
    const hwCount = items.filter(i => i.type === 'hardware').length;
    const sopCount = items.filter(i => i.type === 'sop').length;
    const lastCopied = safeJsonParse(localStorage.getItem(STORAGE_KEYS.LAST_COPIED), null);

    main.innerHTML = `
      <div class="section-header">
        <div>
          <h1 class="section-title">Command Center</h1>
          <p class="section-sub">Akses cepat query SQL &amp; panduan troubleshooting toko.</p>
        </div>
      </div>
      <div class="stats-grid">
        <div class="stat-card">
          <div>
            <div class="stat-label">SQL Query Vault</div>
            <div class="stat-value">${sqlCount}</div>
          </div>
          <div class="stat-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/></svg></div>
        </div>
        <div class="stat-card">
          <div>
            <div class="stat-label">Hardware Guide</div>
            <div class="stat-value">${hwCount}</div>
          </div>
          <div class="stat-icon success"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/></svg></div>
        </div>
        <div class="stat-card">
          <div>
            <div class="stat-label">SOP &amp; Checklist</div>
            <div class="stat-value">${sopCount}</div>
          </div>
          <div class="stat-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect width="6" height="4" x="9" y="3" rx="1"/><path d="m9 14 2 2 4-4"/></svg></div>
        </div>
        <div class="stat-card">
          <div>
            <div class="stat-label">Pinned Favorit</div>
            <div class="stat-value">${pinned.length}</div>
          </div>
          <div class="stat-icon danger">${CARD_ICONS.pin}</div>
        </div>
      </div>
      ${lastCopied ? `
        <div class="last-copied-bar">
          <span>Query terakhir disalin: <strong>${escapeHtml(lastCopied.title)}</strong></span>
          <span class="card-date">${escapeHtml(lastCopied.time)}</span>
        </div>
      ` : ''}
      <h2 style="font-size:0.9rem; color:var(--text-secondary); margin-bottom:10px;">Pinned / Sering Dipakai (${pinned.length})</h2>
      <div class="grid-cards" id="cards-container"></div>
      <h2 style="font-size:0.9rem; color:var(--text-secondary); margin:26px 0 10px;">Semua Catatan Terbaru</h2>
      <div class="grid-cards" id="recent-container"></div>
    `;
    renderCards(pinned, document.getElementById('cards-container'));
    renderCards(items.slice(0, 6), document.getElementById('recent-container'));
  } else {
    const typeMap = { sql: 'sql', hardware: 'hardware', sop: 'sop' };
    const titleMap = { sql: 'SQL Query Vault', hardware: 'Hardware Support', sop: 'SOP & Checklist' };
    const filteredByType = items.filter(i => i.type === typeMap[currentPage]);
    const categories = ['all', ...new Set(filteredByType.map(i => i.category))];
    const finalItems = currentFilter === 'all' ? filteredByType : filteredByType.filter(i => i.category === currentFilter);

    main.innerHTML = `
      <div class="section-header">
        <div>
          <h1 class="section-title">${titleMap[currentPage]}</h1>
          <p class="section-sub">Total ${filteredByType.length} panduan tersimpan.</p>
        </div>
      </div>
      <div class="filter-pills">
        ${categories.map(c => `<button class="pill-btn ${currentFilter === c ? 'active' : ''}" data-cat="${escapeHtml(c)}">${c === 'all' ? 'Semua' : escapeHtml(c)}</button>`).join('')}
      </div>
      <div class="grid-cards" id="cards-container"></div>
    `;

    main.querySelectorAll('.pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        currentFilter = btn.dataset.cat;
        renderPage();
      });
    });

    renderCards(finalItems, document.getElementById('cards-container'));
  }

  if (highlightId) {
    const targetCard = main.querySelector(`.card[data-id="${CSS.escape(highlightId)}"]`);
    if (targetCard) {
      targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetCard.classList.add('is-highlighted');
      setTimeout(() => targetCard.classList.remove('is-highlighted'), 2200);
    }
  } else if (typeof gsap !== 'undefined') {
    gsap.fromTo('.card', { y: 12, opacity: 0 }, { y: 0, opacity: 1, duration: 0.25, stagger: 0.03, ease: 'power2.out' });
  }
}

function renderCards(items, container) {
  if (!container) return;
  if (items.length === 0) {
    container.innerHTML = `<p style="color:var(--text-muted); font-size:0.85rem;">Belum ada catatan di kategori ini.</p>`;
    return;
  }
  container.innerHTML = '';
  items.forEach(item => {
    const card = document.createElement('article');
    card.className = 'card';
    card.dataset.id = item.id;
    card.innerHTML = item.type === 'sql' ? buildSqlCardHtml(item) : buildGuideCardHtml(item);
    container.appendChild(card);
    attachCardEvents(card, item);
  });
}

function buildCardMetaHtml(item) {
  const tags = Array.isArray(item.tags) ? item.tags.filter(Boolean) : [];
  const tagsHtml = tags.length > 0
    ? tags.map(t => `<span class="tag-pill">${escapeHtml(t.startsWith('#') ? t : '#' + t)}</span>`).join('')
    : `<span class="tag-pill">${escapeHtml(item.type.toUpperCase())}</span>`;
  return `
    <div class="card-meta">
      <div class="card-tags">${tagsHtml}</div>
      <span class="card-date">Upd: ${escapeHtml(item.updatedAt || '-')}</span>
    </div>
  `;
}

function buildCardActionsHtml(item) {
  return `
    <div class="card-actions">
      <button class="card-icon-btn pin-btn ${item.pinned ? 'pinned' : ''}" title="Pin / Unpin">${CARD_ICONS.pin}</button>
      <button class="card-icon-btn edit edit-btn" title="Edit catatan">${CARD_ICONS.edit}</button>
      <button class="card-icon-btn dup dup-btn" title="Duplikat catatan">${CARD_ICONS.dup}</button>
      <button class="card-icon-btn delete delete-btn" title="Hapus catatan">${CARD_ICONS.trash}</button>
    </div>
  `;
}

function buildSqlCardHtml(item) {
  const params = extractSqlParams(item.content);
  const riskBadge = item.risk === 'danger'
    ? `<span class="badge badge-danger">DANGER - USE WHERE</span>`
    : `<span class="badge badge-safe">AMAN (READ-ONLY)</span>`;

  return `
    <div class="card-top">
      <div class="badges">
        ${riskBadge}
        <span class="badge badge-cat">${escapeHtml(item.category)}</span>
      </div>
      ${buildCardActionsHtml(item)}
    </div>
    <div>
      <h3 class="card-title">${escapeHtml(item.title)}</h3>
      <p class="card-desc">${escapeHtml(item.desc)}</p>
    </div>
    ${params.length > 0 ? `
      <div class="sql-params">
        ${params.map(p => `
          <div class="param-field">
            <label>${escapeHtml(p)}</label>
            <input type="text" class="sql-param-input" data-param="${escapeHtml(p)}" placeholder="${escapeHtml(p)}" />
          </div>
        `).join('')}
      </div>
    ` : ''}
    <div class="sql-toolbar">
      <label class="checkbox-label">
        <input type="checkbox" class="begin-tran-toggle" />
        <span>Bungkus <code>BEGIN TRAN</code></span>
      </label>
      <button class="copy-btn">${CARD_ICONS.copy} <span>1-Click Copy</span></button>
    </div>
    <div class="code-block-wrap">
      <pre class="code-block"></pre>
    </div>
    ${buildCardMetaHtml(item)}
  `;
}

function buildGuideCardHtml(item) {
  const steps = item.content.split('\n').filter(Boolean);
  return `
    <div class="card-top">
      <div class="badges">
        <span class="badge badge-cat">${escapeHtml(item.category)}</span>
      </div>
      ${buildCardActionsHtml(item)}
    </div>
    <div>
      <h3 class="card-title">${escapeHtml(item.title)}</h3>
      <p class="card-desc">${escapeHtml(item.desc)}</p>
    </div>
    <div class="steps-header">
      <span class="steps-progress">0/${steps.length} selesai</span>
      <button type="button" class="btn-inline-reset reset-steps-btn">Reset Ceklis</button>
    </div>
    <ul class="steps-list">
      ${steps.map(s => `
        <li class="step-item">
          <input type="checkbox" />
          <span>${escapeHtml(s)}</span>
        </li>
      `).join('')}
    </ul>
    ${buildCardMetaHtml(item)}
  `;
}

function attachCardEvents(card, item) {
  card.querySelector('.pin-btn').addEventListener('click', () => {
    let toggled = null;
    const items = getItems().map(i => {
      if (i.id !== item.id) return i;
      toggled = { ...i, pinned: !i.pinned };
      return toggled;
    });
    saveItems(items);
    if (toggled) upsertCloudItems([toggled]);
    renderPage();
  });

  card.querySelector('.edit-btn').addEventListener('click', () => openItemModal(item));

  card.querySelector('.dup-btn').addEventListener('click', () => {
    const copy = {
      ...item,
      id: `${item.type}-${Date.now()}`,
      title: `${item.title} (Copy)`,
      pinned: false,
      updatedAt: new Date().toISOString().slice(0, 10)
    };
    const items = getItems();
    items.unshift(copy);
    saveItems(items);
    upsertCloudItems([copy]);
    showToast('Catatan berhasil diduplikasi.', 'success');
    renderPage(copy.id);
  });

  card.querySelector('.delete-btn').addEventListener('click', () => {
    pendingDeleteId = item.id;
    document.getElementById('confirm-text').textContent = isSupabaseMode()
      ? `Hapus "${item.title}" dari cloud & perangkat ini?`
      : `Hapus "${item.title}" dari penyimpanan lokal?`;
    document.getElementById('modal-confirm').classList.remove('hidden');
  });

  if (item.type === 'sql') {
    const codeEl = card.querySelector('.code-block');
    const paramInputs = card.querySelectorAll('.sql-param-input');
    const tranToggle = card.querySelector('.begin-tran-toggle');
    const copyBtn = card.querySelector('.copy-btn');

    const updateSqlPreview = () => {
      let sql = item.content;
      paramInputs.forEach(inp => {
        const val = inp.value.trim() || `{{${inp.dataset.param}}}`;
        sql = sql.replaceAll(`{{${inp.dataset.param}}}`, val);
      });
      if (tranToggle.checked) {
        sql = `BEGIN TRANSACTION;\n\n${sql}\n\n-- COMMIT;\n-- ROLLBACK;`;
      }
      codeEl.innerHTML = highlightSql(sql);
      return sql;
    };

    updateSqlPreview();
    paramInputs.forEach(inp => inp.addEventListener('input', updateSqlPreview));
    tranToggle.addEventListener('change', updateSqlPreview);

    copyBtn.addEventListener('click', () => {
      const finalSql = updateSqlPreview();
      const missingParams = [...finalSql.matchAll(/\{\{([a-zA-Z0-9_]+)\}\}/g)].map(m => m[1]);
      const isRiskyNoWhere = /\b(DELETE|UPDATE)\b/i.test(finalSql) && !/\bWHERE\b/i.test(finalSql);

      copyTextSafe(finalSql).then(() => {
        copyBtn.classList.add('copied');
        copyBtn.innerHTML = `${CARD_ICONS.check} <span>Copied!</span>`;
        localStorage.setItem(STORAGE_KEYS.LAST_COPIED, JSON.stringify({
          title: item.title,
          time: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
        }));

        if (isRiskyNoWhere) {
          showToast('Peringatan: DELETE/UPDATE tanpa WHERE! Cek ulang sebelum jalankan.', 'warning');
        } else if (missingParams.length > 0) {
          showToast(`Disalin — hati-hati parameter belum diisi: ${missingParams.join(', ')}`, 'warning');
        } else {
          showToast('Query SQL disalin ke clipboard!', 'success');
        }

        setTimeout(() => {
          copyBtn.classList.remove('copied');
          copyBtn.innerHTML = `${CARD_ICONS.copy} <span>1-Click Copy</span>`;
        }, 1800);
      }).catch(() => {
        showToast('Gagal menyalin otomatis. Salin manual dari blok kode.', 'error');
      });
    });
  } else {
    const checkboxes = card.querySelectorAll('.step-item input[type="checkbox"]');
    const progressEl = card.querySelector('.steps-progress');
    const resetBtn = card.querySelector('.reset-steps-btn');

    const updateProgress = () => {
      const done = Array.from(checkboxes).filter(c => c.checked).length;
      if (progressEl) progressEl.textContent = `${done}/${checkboxes.length} selesai`;
    };

    checkboxes.forEach(cb => {
      cb.addEventListener('change', () => {
        cb.closest('.step-item').classList.toggle('checked', cb.checked);
        updateProgress();
      });
    });

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        checkboxes.forEach(cb => {
          cb.checked = false;
          cb.closest('.step-item').classList.remove('checked');
        });
        updateProgress();
      });
    }
  }
}

// ================= COMMAND PALETTE SEARCH =================
function openSearchModal() {
  const modal = document.getElementById('modal-search');
  const input = document.getElementById('cp-input');
  modal.classList.remove('hidden');
  input.value = '';
  renderSearchResults('');
  setTimeout(() => input.focus(), 50);
}

function renderSearchResults(query) {
  const q = query.trim().toLowerCase();
  const items = getItems().filter(i => {
    const tagsStr = Array.isArray(i.tags) ? i.tags.join(' ').toLowerCase() : '';
    return (
      i.title.toLowerCase().includes(q) ||
      i.desc.toLowerCase().includes(q) ||
      i.category.toLowerCase().includes(q) ||
      i.content.toLowerCase().includes(q) ||
      tagsStr.includes(q)
    );
  });
  const container = document.getElementById('cp-results');
  if (items.length === 0) {
    container.innerHTML = `<div style="padding:16px; text-align:center; color:var(--text-muted); font-size:0.85rem;">Tidak ditemukan hasil untuk "${escapeHtml(query)}"</div>`;
    return;
  }
  container.innerHTML = items.slice(0, 8).map(i => `
    <div class="cp-item" data-type="${escapeHtml(i.type)}" data-id="${escapeHtml(i.id)}">
      <div>
        <div style="font-weight:600; font-size:0.88rem;">${escapeHtml(i.title)}</div>
        <div style="font-size:0.75rem; color:var(--text-secondary);">${escapeHtml(i.category)} • ${escapeHtml(i.type.toUpperCase())}${Array.isArray(i.tags) && i.tags.length ? ' • ' + escapeHtml(i.tags.slice(0, 2).join(' ')) : ''}</div>
      </div>
      <span style="font-size:0.75rem; color:var(--accent);">Buka →</span>
    </div>
  `).join('');

  container.querySelectorAll('.cp-item').forEach(el => {
    el.addEventListener('click', () => {
      const targetPage = el.dataset.type;
      const targetId = el.dataset.id;
      document.getElementById('modal-search').classList.add('hidden');
      document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.page === targetPage));
      currentPage = targetPage;
      currentFilter = 'all';
      closeMobileSidebar();
      renderPage(targetId);
    });
  });
}

// ================= HELPERS =================
function extractSqlParams(sql) {
  const matches = [...sql.matchAll(/\{\{([a-zA-Z0-9_]+)\}\}/g)].map(m => m[1]);
  return [...new Set(matches)];
}

function copyTextSafe(text) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text);
  }
  return new Promise((resolve, reject) => {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (ok) resolve();
      else reject(new Error('copy_failed'));
    } catch (err) {
      reject(err);
    }
  });
}

function highlightSql(sql) {
  const tokenRegex = /('(?:''|[^'])*'|\b(?:DELETE|UPDATE|DROP|TRUNCATE|SELECT|FROM|WHERE|SET|AND|OR|BEGIN|TRANSACTION|COMMIT|ROLLBACK)\b)/gi;
  let result = '';
  let lastIndex = 0;
  for (const match of sql.matchAll(tokenRegex)) {
    result += escapeHtml(sql.slice(lastIndex, match.index));
    const token = match[0];
    if (token.startsWith("'")) {
      result += `<span class="sql-str">${escapeHtml(token)}</span>`;
    } else if (/^(DELETE|UPDATE|DROP|TRUNCATE)$/i.test(token)) {
      result += `<span class="sql-danger-kw">${escapeHtml(token)}</span>`;
    } else {
      result += `<span class="sql-kw">${escapeHtml(token)}</span>`;
    }
    lastIndex = match.index + token.length;
  }
  result += escapeHtml(sql.slice(lastIndex));
  return result;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ================= MINI IT PATROL BOT & FULL-BODY RUNAWAY ROBOT =================
function initPatrolBot() {
  const bot = document.getElementById('patrol-bot');
  const virus = document.getElementById('patrol-virus');
  const spark = document.getElementById('patrol-spark');
  const chip = document.getElementById('patrol-chip');
  const sidebarRobot = document.getElementById('user-avatar');

  const rBot = document.getElementById('runaway-bot');
  const rBubble = document.getElementById('runaway-bubble');
  const rAlert = document.getElementById('runaway-alert');
  const rDust = document.getElementById('runaway-dust');

  if (!bot || !virus || !spark || !chip) return;

  const IDLE_LIMIT_MS = 30000; // 30 detik tidak ada interaksi -> robot keluar kabur!
  const peekMessages = [
    'DB Aman! ✓',
    'Cek WHERE dulu~',
    'Monitor toko OK',
    'Siaga IT Support!',
    'Semua terkendali'
  ];
  const escapeQuotes = [
    'Kabuuur!!',
    'Akhirnya bebas~',
    'Main bentar ah!',
    'Loh kok sepi?',
    'Hup! Lariii!'
  ];
  const caughtQuotes = [
    'Eh ketahuan!!',
    'Waduh balik!',
    'Ampun bos!',
    'Kabur ke slot!'
  ];

  let busy = false;
  let idleMode = false;
  let idleTimer = null;
  let patrolLoopTimer = null;
  let chipTimer = null;
  let currentAnims = [];
  let sceneCount = 0;

  // Runaway full-body robot state: 'in-slot' | 'escaping' | 'roaming' | 'returning'
  let rState = 'in-slot';
  let rAnim = null;
  let rRoamTimer = null;
  let rDustTimer = null;
  let rBubbleTimer = null;
  let rPos = { x: 0, y: 0 };
  let rFacing = 1; // 1 = right, -1 = left
  let lastMouse = null;

  const isAppVisible = () => {
    const app = document.getElementById('app-view');
    return app && !app.classList.contains('hidden');
  };
  const isModalOpen = () =>
    Array.from(document.querySelectorAll('.modal-backdrop')).some(m => !m.classList.contains('hidden'));

  function cancelAnims() {
    currentAnims.forEach(a => { try { a.cancel(); } catch {} });
    currentAnims = [];
  }

  function showChip(text, side = 'top', duration = 2200) {
    clearTimeout(chipTimer);
    chip.className = 'patrol-chip';
    if (side === 'left') chip.classList.add('chip-left');
    if (side === 'right') chip.classList.add('chip-right');
    chip.textContent = text;
    chip.classList.add('show');
    if (duration > 0) {
      chipTimer = setTimeout(() => chip.classList.remove('show'), duration);
    }
  }

  function hideChip() {
    clearTimeout(chipTimer);
    chip.classList.remove('show');
  }

  function resetBotVisual() {
    bot.className = 'patrol-actor patrol-bot';
    virus.style.opacity = '0';
    hideChip();
  }

  function trackAnim(el, keyframes, options) {
    const anim = el.animate(keyframes, options);
    currentAnims.push(anim);
    return anim;
  }

  function hideOffscreen() {
    cancelAnims();
    resetBotVisual();
    bot.style.opacity = '0';
    bot.style.transform = 'translate3d(-120px, -120px, 0)';
    virus.style.transform = 'translate3d(-120px, -120px, 0)';
    busy = false;
  }

  const STORAGE_KEYS_SFX = 'midi_sfx';
  let sfxEnabled = localStorage.getItem(STORAGE_KEYS_SFX) !== 'off';
  let motionEnabled = localStorage.getItem(STORAGE_KEYS.MOTION) !== 'off';
  let audioCtx = null;
  const sfxBtn = document.getElementById('app-sfx-toggle');
  const motionBtn = document.getElementById('app-motion-toggle');

  function updateMotionIcon() {
    if (!motionBtn) return;
    motionBtn.querySelector('.motion-icon-on').classList.toggle('hidden', !motionEnabled);
    motionBtn.querySelector('.motion-icon-off').classList.toggle('hidden', motionEnabled);
    motionBtn.title = motionEnabled
      ? 'Animasi Robot: ON (Klik untuk Mode Fokus)'
      : 'Animasi Robot: OFF / Mode Fokus (Klik untuk aktifkan)';
  }

  function updateSfxIcon() {
    if (!sfxBtn) return;
    sfxBtn.querySelector('.sfx-icon-on').classList.toggle('hidden', !sfxEnabled);
    sfxBtn.querySelector('.sfx-icon-off').classList.toggle('hidden', sfxEnabled);
    sfxBtn.title = sfxEnabled ? 'Sound Efek Robot: ON (Klik untuk mute)' : 'Sound Efek Robot: OFF (Klik untuk nyalakan)';
  }

  function ensureAudioCtx() {
    if (!sfxEnabled) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtx) audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  function tone(freqStart, freqEnd, duration, type = 'sine', vol = 0.06, delay = 0) {
    const ctx = ensureAudioCtx();
    if (!ctx || ctx.state !== 'running') return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(40, freqStart), t0);
    if (freqEnd && freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t0 + duration);
    }
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.015, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  // Cute retro-game Web Audio sound effects (zero external files, 100% offline)
  const sfx = {
    unlock: () => {
      tone(330, 440, 0.08, 'triangle', 0.055, 0);
      tone(440, 620, 0.09, 'triangle', 0.055, 0.09);
      tone(620, 880, 0.12, 'sine', 0.06, 0.18);
    },
    jump: () => {
      tone(280, 740, 0.18, 'sine', 0.065, 0);
      tone(420, 920, 0.12, 'triangle', 0.035, 0.04);
    },
    land: () => {
      tone(190, 95, 0.1, 'triangle', 0.05, 0);
    },
    step: () => {
      tone(240 + Math.random() * 80, 140, 0.045, 'triangle', 0.02, 0);
    },
    wave: () => {
      tone(580, 720, 0.07, 'sine', 0.045, 0);
      tone(720, 620, 0.07, 'sine', 0.04, 0.08);
    },
    alert: () => {
      tone(880, 1320, 0.09, 'square', 0.045, 0);
      tone(1180, 1560, 0.13, 'square', 0.04, 0.09);
    },
    dash: () => {
      tone(920, 320, 0.18, 'sawtooth', 0.032, 0);
      tone(380, 1040, 0.24, 'sine', 0.045, 0.12);
    },
    dock: () => {
      tone(523, 659, 0.08, 'sine', 0.06, 0);
      tone(659, 784, 0.09, 'sine', 0.06, 0.07);
      tone(1046, 1046, 0.14, 'triangle', 0.055, 0.14);
    },
    peek: () => {
      tone(520, 680, 0.08, 'sine', 0.045, 0);
      tone(680, 860, 0.1, 'sine', 0.045, 0.085);
    },
    chase: () => {
      tone(420, 640, 0.07, 'square', 0.025, 0);
      tone(540, 800, 0.07, 'square', 0.025, 0.085);
    },
    zap: () => {
      tone(1400, 240, 0.16, 'sawtooth', 0.05, 0);
      tone(740, 1280, 0.12, 'sine', 0.05, 0.1);
    },
    happy: () => {
      tone(587, 784, 0.07, 'sine', 0.055, 0);
      tone(784, 988, 0.07, 'sine', 0.055, 0.07);
      tone(988, 1318, 0.14, 'triangle', 0.06, 0.14);
    },
    hoverChirp: () => {
      tone(660, 920, 0.065, 'sine', 0.032, 0);
    }
  };

  updateSfxIcon();
  updateMotionIcon();
  if (motionBtn) {
    motionBtn.addEventListener('click', () => {
      motionEnabled = !motionEnabled;
      localStorage.setItem(STORAGE_KEYS.MOTION, motionEnabled ? 'on' : 'off');
      updateMotionIcon();
      if (!motionEnabled) {
        clearTimeout(idleTimer);
        clearTimeout(patrolLoopTimer);
        hideOffscreen();
        hideRunawayBot();
        showToast('Mode Fokus aktif: animasi robot dijeda.', 'info');
      } else {
        resetIdleTimer();
        scheduleNextEvent(5000);
        showToast('Animasi robot diaktifkan kembali!', 'success');
      }
    });
  }
  if (sfxBtn) {
    sfxBtn.addEventListener('click', () => {
      sfxEnabled = !sfxEnabled;
      localStorage.setItem(STORAGE_KEYS_SFX, sfxEnabled ? 'on' : 'off');
      updateSfxIcon();
      if (sfxEnabled) sfx.happy();
      showToast(sfxEnabled ? 'Sound efek robot aktif.' : 'Sound efek robot dimatikan.', 'info');
    });
  }

  // Unlock AudioContext on first user interaction
  ['click', 'keydown', 'touchstart'].forEach(evt => {
    window.addEventListener(evt, () => { ensureAudioCtx(); }, { once: true, passive: true });
  });

  // Cute chirp on sidebar robot hover/click
  if (sidebarRobot) {
    let lastHoverSfx = 0;
    sidebarRobot.addEventListener('mouseenter', () => {
      if (rState === 'in-slot' && Date.now() - lastHoverSfx > 900) {
        lastHoverSfx = Date.now();
        sfx.hoverChirp();
      }
    });
    sidebarRobot.addEventListener('click', () => {
      if (rState === 'in-slot') sfx.happy();
    });
  }

  // Click easter egg on flying/peeking patrol bot
  bot.addEventListener('click', e => {
    e.stopPropagation();
    if (!busy && !idleMode) return;
    sfx.happy();
    bot.classList.add('mood-happy');
    showChip('Bip! Semangat!', 'top', 1500);
    const current = getComputedStyle(bot).transform;
    trackAnim(bot, [
      { transform: `${current} rotate(0deg) scale(1)` },
      { transform: `${current} rotate(360deg) scale(1.22)` },
      { transform: `${current} rotate(360deg) scale(1)` }
    ], { duration: 550, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
  });

  // Scene 1: Peek curiously from a random screen edge
  function runEdgePeek() {
    if (busy || rState !== 'in-slot' || document.hidden || isModalOpen()) return;
    busy = true;
    resetBotVisual();

    const w = window.innerWidth;
    const h = window.innerHeight;
    const modes = ['right', 'left', 'bottom'];
    const mode = modes[Math.floor(Math.random() * modes.length)];
    const msg = peekMessages[Math.floor(Math.random() * peekMessages.length)];
    const safeY = Math.max(120, Math.min(h - 140, 140 + Math.random() * Math.max(60, h - 300)));

    let frames;
    let chipSide = 'top';
    if (mode === 'right') {
      chipSide = 'left';
      frames = [
        { transform: `translate3d(${w + 18}px, ${safeY}px, 0) rotate(-32deg)`, opacity: 0 },
        { transform: `translate3d(${w - 40}px, ${safeY}px, 0) rotate(-18deg)`, opacity: 1, offset: 0.18 },
        { transform: `translate3d(${w - 42}px, ${safeY - 4}px, 0) rotate(-12deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate3d(${w - 40}px, ${safeY + 2}px, 0) rotate(-22deg)`, opacity: 1, offset: 0.72 },
        { transform: `translate3d(${w - 40}px, ${safeY}px, 0) rotate(-18deg)`, opacity: 1, offset: 0.85 },
        { transform: `translate3d(${w + 18}px, ${safeY}px, 0) rotate(-32deg)`, opacity: 0 }
      ];
    } else if (mode === 'left') {
      chipSide = 'right';
      frames = [
        { transform: `translate3d(-56px, ${safeY}px, 0) rotate(32deg)`, opacity: 0 },
        { transform: `translate3d(-6px, ${safeY}px, 0) rotate(18deg)`, opacity: 1, offset: 0.18 },
        { transform: `translate3d(-4px, ${safeY - 4}px, 0) rotate(12deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate3d(-6px, ${safeY + 2}px, 0) rotate(22deg)`, opacity: 1, offset: 0.72 },
        { transform: `translate3d(-6px, ${safeY}px, 0) rotate(18deg)`, opacity: 1, offset: 0.85 },
        { transform: `translate3d(-56px, ${safeY}px, 0) rotate(32deg)`, opacity: 0 }
      ];
    } else {
      chipSide = 'top';
      const bx = Math.max(90, w - 130);
      frames = [
        { transform: `translate3d(${bx}px, ${h + 16}px, 0) rotate(0deg)`, opacity: 0 },
        { transform: `translate3d(${bx}px, ${h - 46}px, 0) rotate(-6deg)`, opacity: 1, offset: 0.18 },
        { transform: `translate3d(${bx}px, ${h - 50}px, 0) rotate(6deg)`, opacity: 1, offset: 0.5 },
        { transform: `translate3d(${bx}px, ${h - 46}px, 0) rotate(-3deg)`, opacity: 1, offset: 0.82 },
        { transform: `translate3d(${bx}px, ${h + 16}px, 0) rotate(0deg)`, opacity: 0 }
      ];
    }

    const anim = trackAnim(bot, frames, { duration: 4200, easing: 'ease-in-out' });
    sfx.peek();
    setTimeout(() => { if (busy) showChip(msg, chipSide, 2500); }, 650);
    setTimeout(() => { if (busy) bot.classList.add('mood-happy'); }, 2200);
    anim.onfinish = () => hideOffscreen();
  }

  // Scene 2: Fly across screen chasing a sneaky red virus & zap it!
  function runVirusChase() {
    if (busy || rState !== 'in-slot' || document.hidden || isModalOpen()) return;
    busy = true;
    resetBotVisual();

    const w = window.innerWidth;
    const h = window.innerHeight;
    const fromLeft = Math.random() > 0.35;
    const laneY = Math.max(82, Math.min(h - 110, h - 135 - Math.random() * 80));
    const startX = fromLeft ? -70 : w + 70;
    const zapX = fromLeft ? w * 0.62 : w * 0.38;
    const endX = fromLeft ? w + 80 : -80;
    const dir = fromLeft ? 1 : -1;

    bot.classList.add('is-flying', 'mood-alert');
    virus.style.opacity = '1';

    const vAnim = trackAnim(virus, [
      { transform: `translate3d(${startX + dir * 75}px, ${laneY + 12}px, 0) rotate(0deg)`, opacity: 1 },
      { transform: `translate3d(${startX + dir * (w * 0.25)}px, ${laneY - 14}px, 0) rotate(${dir * 12}deg)`, opacity: 1, offset: 0.33 },
      { transform: `translate3d(${startX + dir * (w * 0.48)}px, ${laneY + 16}px, 0) rotate(${-dir * 12}deg)`, opacity: 1, offset: 0.66 },
      { transform: `translate3d(${zapX}px, ${laneY}px, 0) scale(1.1) rotate(${dir * 25}deg)`, opacity: 1, offset: 0.96 },
      { transform: `translate3d(${zapX}px, ${laneY}px, 0) scale(0.1) rotate(${dir * 180}deg)`, opacity: 0 }
    ], { duration: 3000, easing: 'ease-in-out' });

    const bAnim = trackAnim(bot, [
      { transform: `translate3d(${startX - dir * 10}px, ${laneY + 4}px, 0) rotate(${dir * 16}deg)`, opacity: 1 },
      { transform: `translate3d(${startX + dir * (w * 0.2)}px, ${laneY - 18}px, 0) rotate(${dir * 20}deg)`, opacity: 1, offset: 0.25 },
      { transform: `translate3d(${startX + dir * (w * 0.42)}px, ${laneY + 8}px, 0) rotate(${dir * 18}deg)`, opacity: 1, offset: 0.48 },
      { transform: `translate3d(${zapX - dir * 48}px, ${laneY - 4}px, 0) rotate(${dir * 8}deg)`, opacity: 1, offset: 0.66 },
      { transform: `translate3d(${zapX - dir * 32}px, ${laneY - 12}px, 0) rotate(0deg) scale(1.08)`, opacity: 1, offset: 0.78 },
      { transform: `translate3d(${endX}px, ${laneY - 42}px, 0) rotate(${dir * 18}deg)`, opacity: 0 }
    ], { duration: 4700, easing: 'ease-in-out' });

    showChip('Kejar virus!', 'top', 2400);
    sfx.chase();

    vAnim.onfinish = () => {
      virus.style.opacity = '0';
      sfx.zap();
      spark.style.left = `${zapX + 13}px`;
      spark.style.top = `${laneY + 13}px`;
      spark.classList.remove('burst');
      void spark.offsetWidth;
      spark.classList.add('burst');

      bot.classList.remove('mood-alert');
      bot.classList.add('mood-happy');
      showChip('Virus Cleared! ✓', 'top', 1500);
    };

    bAnim.onfinish = () => hideOffscreen();
  }

  // ================= FULL-BODY RUNAWAY ROBOT HELPERS =================
  function getSlotCenter() {
    if (sidebarRobot) {
      const rect = sidebarRobot.getBoundingClientRect();
      if (rect.width > 0 && rect.right > 0 && rect.left < window.innerWidth) {
        return { x: rect.left + rect.width / 2 - 29, y: rect.top + rect.height / 2 - 37 };
      }
    }
    return { x: 18, y: window.innerHeight - 130 };
  }

  function showRBubble(text, danger = false, duration = 2200) {
    if (!rBubble) return;
    clearTimeout(rBubbleTimer);
    rBubble.textContent = text;
    rBubble.className = 'runaway-bubble show' + (danger ? ' danger' : '');
    if (duration > 0) {
      rBubbleTimer = setTimeout(() => rBubble.classList.remove('show'), duration);
    }
  }

  function hideRBubble() {
    clearTimeout(rBubbleTimer);
    if (rBubble) rBubble.classList.remove('show');
  }

  function popRAlert() {
    if (!rAlert) return;
    rAlert.classList.remove('pop');
    void rAlert.offsetWidth;
    rAlert.classList.add('pop');
  }

  function spawnDust(x, y, count = 1, cyan = false) {
    if (!rDust) return;
    for (let i = 0; i < count; i++) {
      const puff = document.createElement('div');
      puff.className = 'dust-puff' + (cyan ? ' cyan' : '');
      puff.style.left = `${x + (Math.random() - 0.5) * 14}px`;
      puff.style.top = `${y + (Math.random() - 0.5) * 10}px`;
      puff.style.setProperty('--dx', `${(Math.random() - 0.5) * 34}px`);
      puff.style.setProperty('--dy', `${-10 - Math.random() * 20}px`);
      rDust.appendChild(puff);
      setTimeout(() => puff.remove(), 600);
    }
  }

  function getCurrentRPos() {
    if (!rBot) return { ...rPos };
    const m = new DOMMatrixReadOnly(getComputedStyle(rBot).transform);
    return { x: m.m41, y: m.m42 };
  }

  function placeRBot(x, y, scaleX = 1, scaleY = 1) {
    rPos = { x, y };
    rBot.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scaleX}, ${scaleY})`;
  }

  function stopRTimers() {
    clearTimeout(rRoamTimer);
    clearInterval(rDustTimer);
    rDustTimer = null;
    if (rAnim) {
      try { rAnim.cancel(); } catch {}
      rAnim = null;
    }
    if (rBot && rBot.getAnimations) {
      rBot.getAnimations().forEach(a => { try { a.cancel(); } catch {} });
    }
  }

  function hideRunawayBot() {
    stopRTimers();
    hideRBubble();
    if (rBot) {
      rBot.className = 'runaway-bot';
      rBot.style.opacity = '0';
      rBot.style.visibility = 'hidden';
      rBot.style.transform = 'translate3d(-160px, -160px, 0)';
    }
    rPos = { x: -160, y: -160 };
    if (sidebarRobot) {
      sidebarRobot.classList.remove('is-empty', 'is-escaping');
    }
    rState = 'in-slot';
  }

  function flashPortal() {
    if (!sidebarRobot) return;
    sidebarRobot.classList.remove('portal-flash');
    void sidebarRobot.offsetWidth;
    sidebarRobot.classList.add('portal-flash');
    setTimeout(() => sidebarRobot.classList.remove('portal-flash'), 500);
  }

  // Click runaway robot directly -> caught & dashes back!
  if (rBot) {
    rBot.addEventListener('click', e => {
      e.stopPropagation();
      if (rState === 'roaming' || rState === 'escaping') {
        returnRobotToSlot('Aduh ketangkap!');
      }
    });
  }

  // Scene 3: 30s Idle -> Robot jumps out of sidebar logo into FULL BODY & runs away!
  function startRunawayEscape() {
    if (!rBot || rState !== 'in-slot' || document.hidden || isModalOpen() || !isAppVisible()) return;

    idleMode = true;
    rState = 'escaping';
    hideOffscreen(); // Clear any small patrol bot so runaway robot gets the spotlight

    const slot = getSlotCenter();
    const w = window.innerWidth;
    const h = window.innerHeight;
    const groundY = Math.max(120, h - 98);
    const landX = Math.max(slot.x + 125, Math.min(w - 180, slot.x + 190));

    // 1) Shake the badge like a game character unlocking!
    if (sidebarRobot) sidebarRobot.classList.add('is-escaping');
    sfx.unlock();

    rRoamTimer = setTimeout(() => {
      if (rState !== 'escaping') return;

      // 2) Pop out of the box with a cyan portal flash!
      if (sidebarRobot) {
        sidebarRobot.classList.remove('is-escaping');
        sidebarRobot.classList.add('is-empty');
        flashPortal();
      }
      spawnDust(slot.x + 29, slot.y + 37, 6, true);
      sfx.jump();

      rBot.style.visibility = 'visible';
      rBot.className = 'runaway-bot is-visible mood-happy is-dashing';
      rBot.style.opacity = '1';
      showRBubble(escapeQuotes[Math.floor(Math.random() * escapeQuotes.length)], false, 2400);

      // Jump arc out of the sidebar badge to the floor!
      rAnim = rBot.animate([
        { transform: `translate3d(${slot.x}px, ${slot.y}px, 0) scale(0.45, 0.45)`, opacity: 1 },
        { transform: `translate3d(${slot.x + 65}px, ${Math.max(40, slot.y - 95)}px, 0) scale(1.08, 1.12) rotate(16deg)`, opacity: 1, offset: 0.42 },
        { transform: `translate3d(${landX - 10}px, ${groundY + 6}px, 0) scale(1.18, 0.82) rotate(0deg)`, opacity: 1, offset: 0.82 },
        { transform: `translate3d(${landX}px, ${groundY}px, 0) scale(1, 1)`, opacity: 1 }
      ], { duration: 780, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });

      rAnim.onfinish = () => {
        if (rState !== 'escaping') return;
        rAnim = null;
        placeRBot(landX, groundY, 1, 1);
        spawnDust(landX + 29, groundY + 66, 5, false);
        sfx.land();
        rState = 'roaming';
        runNextRoamAction();
      };
    }, 650);
  }

  function runNextRoamAction() {
    if (rState !== 'roaming') return;
    stopRTimers();

    const w = window.innerWidth;
    const h = window.innerHeight;
    const groundY = Math.max(120, h - 98);
    const minX = 28;
    const maxX = Math.max(minX + 120, w - 90);
    const from = getCurrentRPos();

    // Pick a fun target far enough away across the screen
    let targetX = minX + Math.random() * (maxX - minX);
    if (Math.abs(targetX - from.x) < 160) {
      targetX = from.x < (minX + maxX) / 2 ? maxX - 30 : minX + 30;
    }
    targetX = Math.max(minX, Math.min(maxX, targetX));

    const dir = targetX >= from.x ? 1 : -1;
    rFacing = dir;
    const dist = Math.abs(targetX - from.x);
    const duration = Math.max(950, Math.min(2600, dist * 3.6));
    const doJump = Math.random() > 0.45;
    const midX = (from.x + targetX) / 2;

    rBot.className = 'runaway-bot is-visible mood-happy is-running';
    if (Math.random() > 0.45) {
      showRBubble(escapeQuotes[Math.floor(Math.random() * escapeQuotes.length)], false, 1800);
    }

    // Leave cute dust puffs & soft footsteps while sprinting!
    rDustTimer = setInterval(() => {
      if (rState !== 'roaming') return;
      const p = getCurrentRPos();
      spawnDust(p.x + 29 - rFacing * 14, p.y + 66, 1, false);
      if (!doJump) sfx.step();
    }, 180);

    if (doJump) sfx.jump();

    const frames = doJump
      ? [
          { transform: `translate3d(${from.x}px, ${groundY}px, 0) scale(1, 1)` },
          { transform: `translate3d(${midX}px, ${groundY - 58}px, 0) scale(1.06, 1.06) rotate(${dir * 8}deg)`, offset: 0.5 },
          { transform: `translate3d(${targetX}px, ${groundY + 4}px, 0) scale(1.12, 0.88)`, offset: 0.9 },
          { transform: `translate3d(${targetX}px, ${groundY}px, 0) scale(1, 1)` }
        ]
      : [
          { transform: `translate3d(${from.x}px, ${groundY}px, 0)` },
          { transform: `translate3d(${targetX}px, ${groundY}px, 0)` }
        ];

    rAnim = rBot.animate(frames, { duration, easing: 'ease-in-out' });
    rAnim.onfinish = () => {
      if (rState !== 'roaming') return;
      rAnim = null;
      clearInterval(rDustTimer);
      rDustTimer = null;
      placeRBot(targetX, groundY, 1, 1);
      if (doJump) {
        spawnDust(targetX + 29, groundY + 66, 3, false);
        sfx.land();
      }

      // Pause briefly, wave cheekily, then sprint again!
      rBot.className = 'runaway-bot is-visible mood-happy is-waving';
      sfx.wave();
      rRoamTimer = setTimeout(runNextRoamAction, 1200 + Math.random() * 1400);
    };
  }

  function returnRobotToSlot(customMsg) {
    if (!rBot || (rState !== 'roaming' && rState !== 'escaping')) return;
    const wasBeforeJump = rState === 'escaping' && rBot.style.visibility !== 'visible';
    const capturedFrom = wasBeforeJump ? { ...rPos } : getCurrentRPos();
    rState = 'returning';
    idleMode = false;
    stopRTimers();

    if (wasBeforeJump) {
      hideRunawayBot();
      return;
    }

    const from = capturedFrom;
    const slot = getSlotCenter();

    // Freeze at exact current position while panicking
    placeRBot(from.x, from.y, 1, 1);

    // 1) Freeze & panic with red "!" game alert!
    rBot.className = 'runaway-bot is-visible mood-panic is-panicking';
    popRAlert();
    sfx.alert();
    showRBubble(customMsg || caughtQuotes[Math.floor(Math.random() * caughtQuotes.length)], true, 1600);
    spawnDust(from.x + 29, from.y + 66, 4, false);

    rRoamTimer = setTimeout(() => {
      if (rState !== 'returning') return;

      // 2) Rocket dash straight back into the sidebar logo box!
      rBot.className = 'runaway-bot is-visible mood-panic is-dashing';
      sfx.dash();
      const arcY = Math.min(from.y, slot.y) - 65;
      const midX = (from.x + slot.x) / 2;

      rAnim = rBot.animate([
        { transform: `translate3d(${from.x}px, ${from.y}px, 0) scale(1, 1)`, opacity: 1 },
        { transform: `translate3d(${midX}px, ${Math.max(30, arcY)}px, 0) scale(0.95, 1.05) rotate(-18deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate3d(${slot.x}px, ${slot.y}px, 0) scale(0.35, 0.35) rotate(0deg)`, opacity: 0.25 }
      ], { duration: 540, easing: 'cubic-bezier(0.55, 0, 0.3, 1)' });

      rAnim.onfinish = () => {
        hideRunawayBot();
        flashPortal();
        sfx.dock();
        spawnDust(slot.x + 29, slot.y + 37, 6, true);
      };
    }, 360);
  }

  function resetIdleTimer(evt) {
    // Ignore tiny mouse jitter so desk vibration doesn't interrupt the animation
    if (evt && evt.type === 'mousemove') {
      if (lastMouse && Math.hypot(evt.clientX - lastMouse.x, evt.clientY - lastMouse.y) < 8) return;
      lastMouse = { x: evt.clientX, y: evt.clientY };
    }
    if (rState === 'roaming' || rState === 'escaping') {
      returnRobotToSlot();
    }
    clearTimeout(idleTimer);
    if (!motionEnabled) return;
    idleTimer = setTimeout(startRunawayEscape, IDLE_LIMIT_MS);
  }

  // Listen for user activity to reset 30-second idle timer
  ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'].forEach(evt => {
    window.addEventListener(evt, resetIdleTimer, { passive: true });
  });

  // Periodic subtle patrol bot appearances while active (only when robot is in slot & Focus Mode is OFF)
  function scheduleNextEvent(delayMs) {
    clearTimeout(patrolLoopTimer);
    if (!motionEnabled) return;
    patrolLoopTimer = setTimeout(() => {
      if (motionEnabled && rState === 'in-slot' && !idleMode && !busy && !document.hidden && !isModalOpen() && isAppVisible()) {
        sceneCount++;
        if (sceneCount % 2 === 1) runVirusChase();
        else runEdgePeek();
      }
      const nextDelay = 22000 + Math.floor(Math.random() * 10000);
      scheduleNextEvent(nextDelay);
    }, delayMs);
  }

  resetIdleTimer();
  scheduleNextEvent(6000);
}
