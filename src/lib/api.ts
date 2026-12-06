import type { AuthSession } from '../types.ts';

let authTokenMemory: string | null = null;
let onSessionInvalidatedCallback: ((reason: string) => void) | null = null;

const AUTH_STORAGE_KEY = 'ec_auth_session_v1';
const ROUTE_STORAGE_PREFIX = 'ec_route_state_v1_';

export const SINGLE_DEVICE_LOGOUT_MSG =
  'You have been signed out because your account was logged in from another device.';

export function setAuthToken(token: string | null): void {
  authTokenMemory = token;
}

export function getAuthToken(): string | null {
  return authTokenMemory;
}

export function setSessionInvalidatedHandler(cb: ((reason: string) => void) | null): void {
  onSessionInvalidatedCallback = cb;
}

export function savePersistedAuth(session: AuthSession): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore quota or storage restriction errors
  }
}

export function loadPersistedAuth(): AuthSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthSession;
    if (!parsed || typeof parsed.token !== 'string' || !parsed.user?.id) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearPersistedAuth(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function saveActiveRouteState(userId: string, state: Record<string, string | null | undefined>): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    const existing = loadActiveRouteState(userId);
    const merged: Record<string, string> = { ...existing };
    for (const [k, v] of Object.entries(state)) {
      if (v === null || v === undefined || v === '') {
        delete merged[k];
      } else {
        merged[k] = v;
      }
    }
    window.localStorage.setItem(`${ROUTE_STORAGE_PREFIX}${userId}`, JSON.stringify(merged));
  } catch {
    // ignore
  }
}

export function loadActiveRouteState(userId: string): Record<string, string> {
  if (typeof window === 'undefined' || !userId) return {};
  try {
    const raw = window.localStorage.getItem(`${ROUTE_STORAGE_PREFIX}${userId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function clearActiveRouteState(userId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (userId) {
      window.localStorage.removeItem(`${ROUTE_STORAGE_PREFIX}${userId}`);
      return;
    }
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(ROUTE_STORAGE_PREFIX)) {
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // ignore
  }
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (authTokenMemory) {
    headers.set('Authorization', `Bearer ${authTokenMemory}`);
  }

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }

  if (!res.ok) {
    const errObj = data as { error?: string; code?: string };
    if (res.status === 401 && errObj.code === 'SESSION_INVALIDATED' && onSessionInvalidatedCallback) {
      onSessionInvalidatedCallback(SINGLE_DEVICE_LOGOUT_MSG);
    }
    throw new Error(errObj.error || `Request failed (${res.status})`);
  }

  return data as T;
}

export function uploadFileWithProgress(input: {
  fileName: string;
  mimeType: string;
  base64Data: string;
  folderPath: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}): Promise<{ fileId: string; directUrl: string; viewUrl: string; downloadUrl: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files/upload', true);
    xhr.setRequestHeader('Content-Type', 'application/json');
    if (authTokenMemory) {
      xhr.setRequestHeader('Authorization', `Bearer ${authTokenMemory}`);
    }

    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Upload cancelled', 'AbortError'));
    };

    if (input.signal) {
      if (input.signal.aborted) {
        onAbort();
        return;
      }
      input.signal.addEventListener('abort', onAbort, { once: true });
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && input.onProgress) {
        input.onProgress(Math.min(98, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.onload = () => {
      if (input.signal) {
        input.signal.removeEventListener('abort', onAbort);
      }
      let parsed: Record<string, unknown> = {};
      try {
        parsed = xhr.responseText ? (JSON.parse(xhr.responseText) as Record<string, unknown>) : {};
      } catch {
        parsed = { error: xhr.responseText };
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        input.onProgress?.(100);
        resolve(parsed as { fileId: string; directUrl: string; viewUrl: string; downloadUrl: string });
      } else {
        if (
          xhr.status === 401 &&
          parsed.code === 'SESSION_INVALIDATED' &&
          onSessionInvalidatedCallback
        ) {
          onSessionInvalidatedCallback(SINGLE_DEVICE_LOGOUT_MSG);
        }
        reject(new Error(String(parsed.error || `Upload failed (${xhr.status})`)));
      }
    };

    xhr.onerror = () => {
      if (input.signal) {
        input.signal.removeEventListener('abort', onAbort);
      }
      reject(new Error('Network error while uploading file'));
    };

    xhr.send(
      JSON.stringify({
        fileName: input.fileName,
        mimeType: input.mimeType,
        base64Data: input.base64Data,
        folderPath: input.folderPath,
      }),
    );
  });
}

export function getAuthorizedFileUrl(fileId: string, download = false): string {
  const token = authTokenMemory ? `token=${encodeURIComponent(authTokenMemory)}` : '';
  const dl = download ? 'download=1' : '';
  const query = [token, dl].filter(Boolean).join('&');
  return `/api/files/${encodeURIComponent(fileId)}/raw${query ? `?${query}` : ''}`;
}

// IndexedDB client-side cache for Question Papers & heavy Drive files
const DB_NAME = 'exam_centre_cache_v1';
const STORE_NAME = 'files';

function openCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'fileId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export interface CachedDriveFile {
  fileId: string;
  fileName: string;
  mimeType: string;
  base64Data: string;
  cachedAt: number;
}

export async function fetchFileBase64Cached(fileId: string, forceRefresh = false): Promise<CachedDriveFile> {
  if (!forceRefresh && typeof indexedDB !== 'undefined') {
    try {
      const db = await openCacheDb();
      const cached = await new Promise<CachedDriveFile | undefined>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(fileId);
        req.onsuccess = () => resolve(req.result as CachedDriveFile | undefined);
        req.onerror = () => resolve(undefined);
      });
      if (cached && Date.now() - cached.cachedAt < 1000 * 60 * 60 * 6) {
        return cached;
      }
    } catch {
      // ignore IndexedDB errors
    }
  }

  const fetched = await apiFetch<{
    fileId: string;
    fileName: string;
    mimeType: string;
    base64Data: string;
  }>(`/api/files/${encodeURIComponent(fileId)}/base64`);

  const entry: CachedDriveFile = {
    ...fetched,
    cachedAt: Date.now(),
  };

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openCacheDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore cache write failure
    }
  }

  return entry;
}

export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
