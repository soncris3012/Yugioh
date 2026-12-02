const STORAGE_KEY = 'yugioh-cloud-config-v1';

let fileDefaults = null;
let loadedOnce = false;

function normalizeUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function defaultPvpUrl() {
  if (typeof window === 'undefined') return 'http://localhost:3001';
  const { hostname, protocol } = window.location;
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return `${protocol}//${hostname}:3001`;
  }
  return '';
}

export async function loadRuntimeDefaults() {
  if (loadedOnce) return fileDefaults;
  loadedOnce = true;
  if (typeof fetch !== 'function' || typeof window === 'undefined') return null;
  try {
    const r = await fetch('/runtime-config.json', { cache: 'no-store' });
    if (r.ok) fileDefaults = await r.json();
  } catch {
    fileDefaults = null;
  }
  return fileDefaults;
}

export function getStoredCloudOverrides() {
  if (typeof localStorage === 'undefined') return {};
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

export function getCloudConfig() {
  const stored = getStoredCloudOverrides();
  const base = fileDefaults || {};
  return {
    supabaseUrl: normalizeUrl(stored.supabaseUrl || base.supabaseUrl || ''),
    supabaseKey: String(stored.supabaseKey || base.supabaseKey || '').trim(),
    pvpServerUrl: normalizeUrl(stored.pvpServerUrl || base.pvpServerUrl || defaultPvpUrl())
  };
}

export function saveCloudConfig({ supabaseUrl, supabaseKey, pvpServerUrl }) {
  const clean = {
    supabaseUrl: normalizeUrl(supabaseUrl),
    supabaseKey: String(supabaseKey || '').trim(),
    pvpServerUrl: normalizeUrl(pvpServerUrl)
  };
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
  }
  return getCloudConfig();
}

export function clearCloudOverrides() {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(STORAGE_KEY);
  }
  return getCloudConfig();
}
