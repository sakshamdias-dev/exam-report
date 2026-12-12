import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface FileUploadInput {
  fileName: string;
  mimeType: string;
  base64Data: string;
  folderPath: string;
}

export interface FileUpdateInput {
  fileId: string;
  base64Data: string;
  fileName?: string;
  mimeType?: string;
}

export interface StoredFileMeta {
  fileId: string;
  fileName: string;
  mimeType: string;
  folderPath: string;
  createdAt: string;
}

const DATA_DIR = process.env.VERCEL
  ? path.resolve('/tmp', 'exam_centre_data')
  : path.resolve(process.cwd(), 'data');
const UPLOAD_DIR = path.resolve(DATA_DIR, 'uploads');
const META_PATH = path.resolve(DATA_DIR, 'files_meta.json');

function ensureStorageDirs(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  }
}

function readMetaMap(): Record<string, StoredFileMeta> {
  ensureStorageDirs();
  if (!fs.existsSync(META_PATH)) {
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(META_PATH, 'utf-8')) as Record<string, StoredFileMeta>;
  } catch {
    return {};
  }
}

function writeMetaMap(map: Record<string, StoredFileMeta>): void {
  ensureStorageDirs();
  fs.writeFileSync(META_PATH, JSON.stringify(map, null, 2), 'utf-8');
}

function sanitizeFileId(fileId: string): string {
  if (!/^[a-zA-Z0-9_-]{6,128}$/.test(fileId)) {
    throw new Error('Invalid file identifier');
  }
  return fileId;
}

function resolveSafeUploadPath(fileId: string): string {
  const safeId = sanitizeFileId(fileId);
  const resolved = path.resolve(UPLOAD_DIR, `${safeId}.bin`);
  if (!resolved.startsWith(UPLOAD_DIR + path.sep)) {
    throw new Error('Invalid upload path');
  }
  return resolved;
}

export function isAppsScriptConfigured(): boolean {
  return Boolean(process.env.APPS_SCRIPT_WEB_APP_URL && process.env.APPS_SCRIPT_WEB_APP_URL.trim().length > 0);
}

async function callAppsScript(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const url = process.env.APPS_SCRIPT_WEB_APP_URL!.trim();
  const body = {
    ...payload,
    ...(process.env.APPS_SCRIPT_SECRET ? { secret: process.env.APPS_SCRIPT_SECRET } : {}),
  };

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error(`Google Apps Script error (${response.status})`);
  }

  const data = (await response.json()) as Record<string, unknown>;
  if (typeof data.error === 'string' && data.error.length > 0) {
    throw new Error(data.error);
  }
  return data;
}

export async function uploadFileToDrive(input: FileUploadInput): Promise<{
  fileId: string;
  directUrl: string;
  viewUrl: string;
  downloadUrl: string;
}> {
  if (isAppsScriptConfigured()) {
    const res = await callAppsScript({
      action: 'UPLOAD',
      fileName: input.fileName,
      mimeType: input.mimeType,
      base64Data: input.base64Data,
      folderPath: input.folderPath,
    });
    const fileId = String(res.fileId);
    const directUrl =
      typeof res.directUrl === 'string' && res.directUrl.startsWith('http')
        ? res.directUrl
        : `https://lh3.googleusercontent.com/d/${encodeURIComponent(fileId)}`;
    return {
      fileId,
      directUrl,
      viewUrl: `/api/files/${encodeURIComponent(fileId)}/raw`,
      downloadUrl: `/api/files/${encodeURIComponent(fileId)}/raw?download=1`,
    };
  }

  ensureStorageDirs();
  const fileId = `loc_${crypto.randomUUID().replace(/-/g, '')}`;
  const filePath = resolveSafeUploadPath(fileId);
  const buffer = Buffer.from(input.base64Data, 'base64');
  fs.writeFileSync(filePath, buffer);

  const meta = readMetaMap();
  meta[fileId] = {
    fileId,
    fileName: path.basename(input.fileName || 'document.bin'),
    mimeType: input.mimeType || 'application/octet-stream',
    folderPath: input.folderPath || 'misc',
    createdAt: new Date().toISOString(),
  };
  writeMetaMap(meta);

  return {
    fileId,
    directUrl: `/api/branding/asset/${encodeURIComponent(fileId)}`,
    viewUrl: `/api/files/${encodeURIComponent(fileId)}/raw`,
    downloadUrl: `/api/files/${encodeURIComponent(fileId)}/raw?download=1`,
  };
}

export async function updateFileInDrive(input: FileUpdateInput): Promise<{
  fileId: string;
  directUrl: string;
  viewUrl: string;
  downloadUrl: string;
}> {
  if (isAppsScriptConfigured()) {
    const res = await callAppsScript({
      action: 'UPDATE',
      fileId: input.fileId,
      base64Data: input.base64Data,
      fileName: input.fileName,
      mimeType: input.mimeType,
    });
    const fileId = String(res.fileId || input.fileId);
    const directUrl =
      typeof res.directUrl === 'string' && res.directUrl.startsWith('http')
        ? res.directUrl
        : `https://lh3.googleusercontent.com/d/${encodeURIComponent(fileId)}`;
    return {
      fileId,
      directUrl,
      viewUrl: `/api/files/${encodeURIComponent(fileId)}/raw`,
      downloadUrl: `/api/files/${encodeURIComponent(fileId)}/raw?download=1`,
    };
  }

  const filePath = resolveSafeUploadPath(input.fileId);
  const buffer = Buffer.from(input.base64Data, 'base64');
  fs.writeFileSync(filePath, buffer);

  const meta = readMetaMap();
  const existing = meta[input.fileId];
  meta[input.fileId] = {
    fileId: input.fileId,
    fileName: input.fileName ? path.basename(input.fileName) : existing?.fileName || 'document.bin',
    mimeType: input.mimeType || existing?.mimeType || 'application/octet-stream',
    folderPath: existing?.folderPath || 'misc',
    createdAt: new Date().toISOString(),
  };
  writeMetaMap(meta);

  return {
    fileId: input.fileId,
    directUrl: `/api/branding/asset/${encodeURIComponent(input.fileId)}`,
    viewUrl: `/api/files/${encodeURIComponent(input.fileId)}/raw`,
    downloadUrl: `/api/files/${encodeURIComponent(input.fileId)}/raw?download=1`,
  };
}

export async function deleteFileFromDrive(fileId: string): Promise<{ success: boolean }> {
  if (isAppsScriptConfigured()) {
    await callAppsScript({
      action: 'DELETE',
      fileId,
    });
    return { success: true };
  }

  const filePath = resolveSafeUploadPath(fileId);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
  const meta = readMetaMap();
  delete meta[fileId];
  writeMetaMap(meta);
  return { success: true };
}

export async function getFileBase64FromDrive(fileId: string): Promise<{
  fileId: string;
  fileName: string;
  mimeType: string;
  base64Data: string;
}> {
  if (isAppsScriptConfigured()) {
    const res = await callAppsScript({
      action: 'GET_BASE64',
      fileId,
    });
    return {
      fileId,
      fileName: String(res.fileName || 'file'),
      mimeType: String(res.mimeType || 'application/octet-stream'),
      base64Data: String(res.base64Data || ''),
    };
  }

  const filePath = resolveSafeUploadPath(fileId);
  if (!fs.existsSync(filePath)) {
    throw new Error('File not found');
  }
  const meta = readMetaMap();
  const entry = meta[fileId];
  const bytes = fs.readFileSync(filePath);
  return {
    fileId,
    fileName: entry?.fileName || 'document.bin',
    mimeType: entry?.mimeType || 'application/octet-stream',
    base64Data: bytes.toString('base64'),
  };
}

export async function uploadProctorChunk(input: {
  examCode: string;
  studentId: string;
  chunkIndex: number;
  mimeType: string;
  base64Data: string;
}): Promise<{
  fileId: string;
  directUrl: string;
  viewUrl: string;
}> {
  const folderPath = `exams/${input.examCode}/Proctoring/${input.studentId}`;
  const fileName = `chunk_${String(input.chunkIndex).padStart(3, '0')}.webm`;

  if (isAppsScriptConfigured()) {
    try {
      const res = await callAppsScript({
        action: 'UPLOAD_PROCTOR_CHUNK',
        examCode: input.examCode,
        studentId: input.studentId,
        chunkIndex: input.chunkIndex,
        fileName,
        mimeType: input.mimeType || 'video/webm',
        base64Data: input.base64Data,
        folderPath,
      });
      const fileId = String(res.fileId);
      const directUrl =
        typeof res.directUrl === 'string' && res.directUrl.startsWith('http')
          ? res.directUrl
          : `/api/files/${encodeURIComponent(fileId)}/raw`;
      return {
        fileId,
        directUrl,
        viewUrl: `/api/files/${encodeURIComponent(fileId)}/raw`,
      };
    } catch {
      // Fallback to standard UPLOAD action if Apps Script hasn't added UPLOAD_PROCTOR_CHUNK alias
    }
  }

  const uploaded = await uploadFileToDrive({
    fileName,
    mimeType: input.mimeType || 'video/webm',
    base64Data: input.base64Data,
    folderPath,
  });
  return {
    fileId: uploaded.fileId,
    directUrl: uploaded.directUrl,
    viewUrl: uploaded.viewUrl,
  };
}

export async function deleteFolderTree(folderPath: string): Promise<{ deletedCount: number }> {
  const normalized = folderPath.replace(/^\/+|\/+$/g, '');
  if (!normalized) return { deletedCount: 0 };

  if (isAppsScriptConfigured()) {
    try {
      const res = await callAppsScript({
        action: 'DELETE_FOLDER_TREE',
        folderPath: normalized,
      });
      return { deletedCount: Number(res.deletedCount || 0) };
    } catch {
      // Ignore remote Apps Script error so DB cascade still completes cleanly
      return { deletedCount: 0 };
    }
  }

  const meta = readMetaMap();
  let deletedCount = 0;
  for (const [fid, entry] of Object.entries(meta)) {
    const entryFolder = (entry.folderPath || '').replace(/^\/+|\/+$/g, '');
    if (entryFolder === normalized || entryFolder.startsWith(`${normalized}/`)) {
      try {
        const fp = resolveSafeUploadPath(fid);
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {
        // ignore invalid file path
      }
      delete meta[fid];
      deletedCount += 1;
    }
  }
  if (deletedCount > 0) {
    writeMetaMap(meta);
  }
  return { deletedCount };
}
