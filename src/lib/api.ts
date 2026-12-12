import type {
  AuthSession,
  BatchPromotionLog,
  ExamDeletePreview,
  InstitutionClass,
  InstitutionRegistryPayload,
  InstitutionSubject,
  UserProfile,
} from '../types.ts';

let authTokenMemory: string | null = null;
let onSessionInvalidatedCallback: ((reason: string) => void) | null = null;

const AUTH_STORAGE_KEY = 'ec_auth_session_v1';
const ROUTE_STORAGE_PREFIX = 'ec_route_state_v1_';

export const SINGLE_DEVICE_LOGOUT_MSG =
  'You have been signed out because your account was logged in from another device.';

export interface GlobalProgressState {
  active: boolean;
  percent: number | null; // null => smooth indeterminate sweep
  label?: string;
}

type GlobalProgressListener = (state: GlobalProgressState) => void;
const progressListeners = new Set<GlobalProgressListener>();
let activeFetchCount = 0;
let manualProgressOverride: GlobalProgressState | null = null;

function emitGlobalProgress(): void {
  const effective: GlobalProgressState =
    manualProgressOverride && manualProgressOverride.active
      ? manualProgressOverride
      : activeFetchCount > 0
        ? { active: true, percent: null }
        : { active: false, percent: null };
  for (const listener of progressListeners) {
    try {
      listener(effective);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeGlobalProgress(listener: GlobalProgressListener): () => void {
  progressListeners.add(listener);
  listener(
    manualProgressOverride && manualProgressOverride.active
      ? manualProgressOverride
      : activeFetchCount > 0
        ? { active: true, percent: null }
        : { active: false, percent: null },
  );
  return () => {
    progressListeners.delete(listener);
  };
}

export function setGlobalProgress(state: GlobalProgressState | null): void {
  manualProgressOverride = state && state.active ? state : null;
  emitGlobalProgress();
}

function isSilentBackgroundUrl(url: string): boolean {
  return (
    url.includes('/proctor-events') ||
    url.includes('/proctor-recordings/') ||
    url.includes('/doubts') ||
    url.includes('/warnings') ||
    url.includes('/ping') ||
    url.includes('/rtc/')
  );
}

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

export interface ApiFetchOptions extends RequestInit {
  skipGlobalProgress?: boolean;
}

export async function apiFetch<T>(url: string, options: ApiFetchOptions = {}): Promise<T> {
  const { skipGlobalProgress, ...fetchInit } = options;
  const headers = new Headers(fetchInit.headers || {});
  if (!headers.has('Content-Type') && fetchInit.body && typeof fetchInit.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (authTokenMemory) {
    headers.set('Authorization', `Bearer ${authTokenMemory}`);
  }

  const trackProgress = !skipGlobalProgress && !isSilentBackgroundUrl(url);
  if (trackProgress) {
    activeFetchCount += 1;
    emitGlobalProgress();
  }

  try {
    const res = await fetch(url, { ...fetchInit, headers });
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
  } finally {
    if (trackProgress) {
      activeFetchCount = Math.max(0, activeFetchCount - 1);
      emitGlobalProgress();
    }
  }
}

export function uploadFileWithProgress(input: {
  fileName: string;
  mimeType: string;
  base64Data: string;
  folderPath: string;
  updateFileId?: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  trackGlobalProgress?: boolean;
}): Promise<{ fileId: string; directUrl: string; viewUrl: string; downloadUrl: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', input.updateFileId ? '/api/files/update' : '/api/files/upload', true);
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
      if (ev.lengthComputable) {
        const pct = Math.min(98, Math.round((ev.loaded / ev.total) * 100));
        input.onProgress?.(pct);
        if (input.trackGlobalProgress !== false) {
          setGlobalProgress({ active: true, percent: pct, label: `Uploading ${input.fileName}...` });
        }
      }
    };

    xhr.onload = () => {
      if (input.signal) {
        input.signal.removeEventListener('abort', onAbort);
      }
      if (input.trackGlobalProgress !== false) {
        setGlobalProgress(null);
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
      if (input.trackGlobalProgress !== false) {
        setGlobalProgress(null);
      }
      reject(new Error('Network error while uploading file'));
    };

    xhr.send(
      JSON.stringify(
        input.updateFileId
          ? {
              fileId: input.updateFileId,
              fileName: input.fileName,
              mimeType: input.mimeType,
              base64Data: input.base64Data,
            }
          : {
              fileName: input.fileName,
              mimeType: input.mimeType,
              base64Data: input.base64Data,
              folderPath: input.folderPath,
            },
      ),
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

// --- Delete Exam, Structured Registry & Batch Promotion Helpers ---

export function fetchExamDeletePreview(examId: string): Promise<ExamDeletePreview> {
  return apiFetch<ExamDeletePreview>(`/api/exams/${encodeURIComponent(examId)}/delete-preview`);
}

export function deleteExam(
  examId: string,
  confirmCode?: string,
): Promise<{ deleted: boolean; driveDeletedCount: number; preservedBankCount: number }> {
  const query = confirmCode ? `?confirm_code=${encodeURIComponent(confirmCode)}` : '';
  return apiFetch(`/api/exams/${encodeURIComponent(examId)}${query}`, {
    method: 'DELETE',
    body: confirmCode ? JSON.stringify({ confirm_code: confirmCode }) : undefined,
  });
}

export function fetchInstitutionRegistry(institutionId?: string | null): Promise<InstitutionRegistryPayload> {
  const qs = institutionId ? `?institution_id=${encodeURIComponent(institutionId)}` : '';
  return apiFetch<InstitutionRegistryPayload>(`/api/registry${qs}`);
}

export function saveRegistryClass(input: {
  id?: string;
  institution_id?: string | null;
  class_name: string;
  sort_order?: number;
  is_active?: boolean;
}): Promise<InstitutionClass> {
  return apiFetch<InstitutionClass>('/api/registry/classes', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteRegistryClass(id: string, institutionId?: string | null): Promise<{ ok: boolean }> {
  const qs = institutionId ? `?institution_id=${encodeURIComponent(institutionId)}` : '';
  return apiFetch<{ ok: boolean }>(`/api/registry/classes/${encodeURIComponent(id)}${qs}`, {
    method: 'DELETE',
  });
}

export function saveRegistrySubject(input: {
  id?: string;
  institution_id?: string | null;
  subject_name: string;
  subject_code?: string | null;
  is_active?: boolean;
}): Promise<InstitutionSubject> {
  return apiFetch<InstitutionSubject>('/api/registry/subjects', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteRegistrySubject(id: string, institutionId?: string | null): Promise<{ ok: boolean }> {
  const qs = institutionId ? `?institution_id=${encodeURIComponent(institutionId)}` : '';
  return apiFetch<{ ok: boolean }>(`/api/registry/subjects/${encodeURIComponent(id)}${qs}`, {
    method: 'DELETE',
  });
}

export function setRegistryMapping(input: {
  institution_id?: string | null;
  class_id: string;
  subject_id: string;
  linked: boolean;
}): Promise<{ linked: boolean }> {
  return apiFetch<{ linked: boolean }>('/api/registry/mappings', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function previewBatchPromotion(input: {
  institution_id?: string | null;
  source_class: string;
  batch_year?: number | null;
}): Promise<{ students: UserProfile[] }> {
  const params = new URLSearchParams();
  if (input.institution_id) params.set('institution_id', input.institution_id);
  params.set('source_class', input.source_class);
  if (input.batch_year !== undefined && input.batch_year !== null) {
    params.set('batch_year', String(input.batch_year));
  }
  return apiFetch<{ students: UserProfile[] }>(`/api/admin/promotion/preview?${params.toString()}`);
}

export function executeBatchPromotion(input: {
  institution_id?: string | null;
  source_class_name: string;
  source_batch_year?: number | null;
  target_class_name?: string | null;
  target_batch_year?: number | null;
  graduate_to_alumni?: boolean;
  hold_back_student_ids?: string[];
  notes?: string;
}): Promise<{ promotedCount: number; heldBackCount: number; log: BatchPromotionLog }> {
  return apiFetch('/api/admin/promotion/execute', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function fetchBatchPromotionLogs(institutionId?: string | null): Promise<BatchPromotionLog[]> {
  const qs = institutionId ? `?institution_id=${encodeURIComponent(institutionId)}` : '';
  return apiFetch<BatchPromotionLog[]>(`/api/admin/promotion/logs${qs}`);
}
