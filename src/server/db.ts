import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { hashPassword, verifyPassword, generateSessionToken } from './auth.ts';
import type {
  AdminStats,
  DoubtMessage,
  DoubtMessageType,
  Exam,
  Institution,
  InstitutionBranding,
  InstitutionDetails,
  ProctorLogEvent,
  ProctorWarning,
  ProctorWarningSeverity,
  QPQuestionPart,
  StudentGroup,
  Submission,
  SubmissionStatus,
  UserProfile,
  UserRole,
} from '../types.ts';

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() &&
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() &&
      process.env.SUPABASE_ANON_KEY?.trim(),
  );
}

let supabaseAdminClient: SupabaseClient | null = null;
let supabaseAnonClient: SupabaseClient | null = null;

function getSupabaseAdmin(): SupabaseClient {
  if (!supabaseAdminClient) {
    supabaseAdminClient = createClient(
      process.env.SUPABASE_URL!.trim(),
      process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(),
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
  }
  return supabaseAdminClient;
}

function getSupabaseAnon(): SupabaseClient {
  if (!supabaseAnonClient) {
    supabaseAnonClient = createClient(
      process.env.SUPABASE_URL!.trim(),
      process.env.SUPABASE_ANON_KEY!.trim(),
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
  }
  return supabaseAnonClient;
}

let sqliteDb: BetterSqlite3.Database | null = null;

function getSqlite(): BetterSqlite3.Database {
  if (sqliteDb) return sqliteDb;
  const dataDir = process.env.VERCEL
    ? path.resolve('/tmp', 'exam_centre_data')
    : path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const dbPath = path.resolve(dataDir, 'exam_centre.db');
  const req = createRequire(import.meta.url);
  const Database = req('better-sqlite3') as typeof BetterSqlite3;
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS institutions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      logo_file_id TEXT,
      logo_url TEXT,
      favicon_url TEXT,
      primary_color TEXT DEFAULT '#0D6EFD',
      secondary_color TEXT DEFAULT '#0A3D62',
      accent_color TEXT DEFAULT '#FD7E14',
      tagline TEXT,
      branding_updated_at TEXT DEFAULT (datetime('now')),
      details TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      institution_id TEXT REFERENCES institutions(id) ON DELETE SET NULL,
      role TEXT CHECK (role IN ('admin', 'teacher', 'student')) NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      candidate_or_staff_id TEXT UNIQUE,
      class_name TEXT,
      subjects TEXT DEFAULT '[]',
      batch_year INTEGER,
      active_session_token TEXT,
      session_updated_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS student_groups (
      id TEXT PRIMARY KEY,
      institution_id TEXT REFERENCES institutions(id) ON DELETE CASCADE,
      created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      group_name TEXT NOT NULL,
      student_ids TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS exams (
      id TEXT PRIMARY KEY,
      exam_code TEXT UNIQUE NOT NULL,
      institution_id TEXT REFERENCES institutions(id) ON DELETE CASCADE,
      exam_name TEXT NOT NULL,
      exam_date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      submission_window_mins INTEGER DEFAULT 5,
      qp_drive_file_id TEXT,
      qp_structure TEXT DEFAULT '[]',
      examiner_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      assigned_student_ids TEXT DEFAULT '[]',
      results_returned INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS submissions (
      id TEXT PRIMARY KEY,
      exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
      student_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      status TEXT CHECK (status IN ('not_started', 'in_progress', 'submitted', 'unattempted')) DEFAULT 'not_started',
      started_at TEXT,
      submitted_at TEXT,
      exited_at TEXT,
      tab_switch_count INTEGER DEFAULT 0,
      proctor_logs TEXT DEFAULT '[]',
      answer_sheet_file_id TEXT,
      checked_sheet_file_id TEXT,
      question_marks TEXT DEFAULT '{}',
      question_remarks TEXT DEFAULT '{}',
      evaluator_name TEXT,
      checked_at TEXT,
      total_marks REAL,
      is_checked INTEGER DEFAULT 0,
      UNIQUE(exam_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS doubts (
      id TEXT PRIMARY KEY,
      exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
      student_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      sender_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      message_type TEXT CHECK (message_type IN ('text', 'audio', 'screen_recording', 'image', 'file')) NOT NULL,
      content TEXT NOT NULL,
      file_id TEXT,
      file_name TEXT,
      mime_type TEXT,
      file_size INTEGER,
      file_url TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS webrtc_signals (
      id TEXT PRIMARY KEY,
      exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
      student_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      from_user_id TEXT NOT NULL,
      target_user_id TEXT,
      signal_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS proctor_warnings (
      id TEXT PRIMARY KEY,
      exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
      student_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      teacher_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      teacher_name TEXT,
      message TEXT NOT NULL,
      severity TEXT CHECK (severity IN ('info', 'strict')) NOT NULL DEFAULT 'info',
      sent_at TEXT DEFAULT (datetime('now')),
      acknowledged_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_profiles_inst_role ON profiles(institution_id, role);
    CREATE INDEX IF NOT EXISTS idx_profiles_active_session ON profiles(active_session_token);
    CREATE INDEX IF NOT EXISTS idx_exams_inst_date ON exams(institution_id, exam_date DESC, start_time DESC);
    CREATE INDEX IF NOT EXISTS idx_exams_examiner ON exams(examiner_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_exam_status ON submissions(exam_id, status);
    CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(student_id);
    CREATE INDEX IF NOT EXISTS idx_doubts_exam_student_time ON doubts(exam_id, student_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_webrtc_signals_exam_time ON webrtc_signals(exam_id, created_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_proctor_warnings_exam_student ON proctor_warnings(exam_id, student_id, sent_at DESC);
  `);

  // Safe migration for existing local SQLite tables
  const instCols = new Set(
    (db.prepare(`PRAGMA table_info(institutions)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const instMigrations: Array<[string, string]> = [
    ['logo_url', 'TEXT'],
    ['favicon_url', 'TEXT'],
    ['primary_color', "TEXT DEFAULT '#0D6EFD'"],
    ['secondary_color', "TEXT DEFAULT '#FFFFFF'"],
    ['accent_color', "TEXT DEFAULT '#FD7E14'"],
    ['tagline', 'TEXT'],
    ['branding_updated_at', 'TEXT'],
  ];
  for (const [col, def] of instMigrations) {
    if (!instCols.has(col)) {
      db.exec(`ALTER TABLE institutions ADD COLUMN ${col} ${def}`);
    }
  }

  const profCols = new Set(
    (db.prepare(`PRAGMA table_info(profiles)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!profCols.has('session_updated_at')) {
    db.exec(`ALTER TABLE profiles ADD COLUMN session_updated_at TEXT`);
  }

  const subCols = new Set(
    (db.prepare(`PRAGMA table_info(submissions)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const subMigrations: Array<[string, string]> = [
    ['question_remarks', "TEXT DEFAULT '{}'"],
    ['evaluator_name', 'TEXT'],
    ['checked_at', 'TEXT'],
  ];
  for (const [col, def] of subMigrations) {
    if (!subCols.has(col)) {
      db.exec(`ALTER TABLE submissions ADD COLUMN ${col} ${def}`);
    }
  }

  // Migrate existing SQLite doubts table if message_type CHECK constraint didn't allow 'image'/'file'
  const doubtsMaster = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'doubts'`)
    .get() as { sql?: string } | undefined;
  if (doubtsMaster?.sql && !doubtsMaster.sql.includes("'image'")) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE doubts_new (
        id TEXT PRIMARY KEY,
        exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
        student_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
        sender_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
        message_type TEXT CHECK (message_type IN ('text', 'audio', 'screen_recording', 'image', 'file')) NOT NULL,
        content TEXT NOT NULL,
        file_id TEXT,
        file_name TEXT,
        mime_type TEXT,
        file_size INTEGER,
        file_url TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO doubts_new (id, exam_id, student_id, sender_id, message_type, content, created_at)
        SELECT id, exam_id, student_id, sender_id, message_type, content, created_at FROM doubts;
      DROP TABLE doubts;
      ALTER TABLE doubts_new RENAME TO doubts;
      CREATE INDEX IF NOT EXISTS idx_doubts_exam_student_time ON doubts(exam_id, student_id, created_at ASC);
      PRAGMA foreign_keys = ON;
    `);
  } else {
    const doubtCols = new Set(
      (db.prepare(`PRAGMA table_info(doubts)`).all() as Array<{ name: string }>).map((c) => c.name),
    );
    const doubtMigrations: Array<[string, string]> = [
      ['file_id', 'TEXT'],
      ['file_name', 'TEXT'],
      ['mime_type', 'TEXT'],
      ['file_size', 'INTEGER'],
      ['file_url', 'TEXT'],
    ];
    for (const [col, def] of doubtMigrations) {
      if (!doubtCols.has(col)) {
        db.exec(`ALTER TABLE doubts ADD COLUMN ${col} ${def}`);
      }
    }
  }

  sqliteDb = db;
  return db;
}

const DEFAULT_PRIMARY_COLOR = '#0D6EFD';
const DEFAULT_SECONDARY_COLOR = '#FFFFFF';
const DEFAULT_ACCENT_COLOR = '#FD7E14';

function sanitizeHexColor(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toUpperCase();
  }
  return fallback;
}

function sanitizeAssetUrl(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return trimmed;
  } catch {
    return null;
  }
  return null;
}

function parseJsonSafe<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val !== 'string') return val as T;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}

function mapInstitutionRecord(row: Record<string, unknown>): Institution {
  const rawDetails = parseJsonSafe<Record<string, unknown>>(row.details, {});
  const legacyBranding =
    rawDetails.branding && typeof rawDetails.branding === 'object'
      ? (rawDetails.branding as Record<string, unknown>)
      : {};
  const details: InstitutionDetails = {
    address: typeof rawDetails.address === 'string' ? rawDetails.address : undefined,
    contactEmail: typeof rawDetails.contactEmail === 'string' ? rawDetails.contactEmail : undefined,
    contactPhone: typeof rawDetails.contactPhone === 'string' ? rawDetails.contactPhone : undefined,
    website: typeof rawDetails.website === 'string' ? rawDetails.website : undefined,
    shortName: typeof rawDetails.shortName === 'string' ? rawDetails.shortName : undefined,
    faviconFileId: typeof rawDetails.faviconFileId === 'string' ? rawDetails.faviconFileId : null,
  };

  return {
    id: String(row.id),
    name: String(row.name),
    logo_file_id: row.logo_file_id ? String(row.logo_file_id) : null,
    logo_url: sanitizeAssetUrl(row.logo_url ?? legacyBranding.logo_url),
    favicon_url: sanitizeAssetUrl(row.favicon_url ?? legacyBranding.favicon_url),
    primary_color: sanitizeHexColor(row.primary_color ?? legacyBranding.primary_color, DEFAULT_PRIMARY_COLOR),
    secondary_color: sanitizeHexColor(row.secondary_color ?? legacyBranding.secondary_color, DEFAULT_SECONDARY_COLOR),
    accent_color: sanitizeHexColor(row.accent_color ?? legacyBranding.accent_color, DEFAULT_ACCENT_COLOR),
    tagline:
      typeof row.tagline === 'string'
        ? row.tagline
        : typeof legacyBranding.tagline === 'string'
          ? legacyBranding.tagline
          : null,
    branding_updated_at:
      typeof row.branding_updated_at === 'string'
        ? row.branding_updated_at
        : typeof legacyBranding.branding_updated_at === 'string'
          ? legacyBranding.branding_updated_at
          : String(row.created_at || ''),
    details,
    created_at: String(row.created_at || new Date().toISOString()),
  };
}

function toInstitutionBranding(inst: Institution | null | undefined): InstitutionBranding | null {
  if (!inst) return null;
  return {
    id: inst.id,
    name: inst.name,
    short_name: inst.details?.shortName || null,
    tagline: inst.tagline || null,
    logo_file_id: inst.logo_file_id || null,
    logo_url:
      sanitizeAssetUrl(inst.logo_url) ||
      (inst.logo_file_id ? `/api/branding/asset/${encodeURIComponent(inst.logo_file_id)}` : null),
    favicon_file_id: inst.details?.faviconFileId || null,
    favicon_url:
      sanitizeAssetUrl(inst.favicon_url) ||
      (inst.details?.faviconFileId
        ? `/api/branding/asset/${encodeURIComponent(inst.details.faviconFileId)}`
        : null),
    primary_color: sanitizeHexColor(inst.primary_color, DEFAULT_PRIMARY_COLOR),
    secondary_color: sanitizeHexColor(inst.secondary_color, DEFAULT_SECONDARY_COLOR),
    accent_color: sanitizeHexColor(inst.accent_color, DEFAULT_ACCENT_COLOR),
    branding_updated_at: inst.branding_updated_at || inst.created_at || null,
  };
}

function mapSqliteProfile(row: Record<string, unknown>): UserProfile {
  let instBranding: InstitutionBranding | null = null;
  if (row.institution_id && row.institution_name) {
    const mappedInst = mapInstitutionRecord({
      id: row.institution_id,
      name: row.institution_name,
      logo_file_id: row.inst_logo_file_id,
      logo_url: row.inst_logo_url,
      favicon_url: row.inst_favicon_url,
      primary_color: row.inst_primary_color,
      secondary_color: row.inst_secondary_color,
      accent_color: row.inst_accent_color,
      tagline: row.inst_tagline,
      branding_updated_at: row.inst_branding_updated_at,
      details: row.inst_details,
      created_at: row.created_at,
    });
    instBranding = toInstitutionBranding(mappedInst);
  }

  return {
    id: String(row.id),
    institution_id: row.institution_id ? String(row.institution_id) : null,
    institution_name: row.institution_name ? String(row.institution_name) : undefined,
    institution: instBranding,
    role: row.role as UserRole,
    full_name: String(row.full_name),
    email: String(row.email),
    candidate_or_staff_id: row.candidate_or_staff_id ? String(row.candidate_or_staff_id) : null,
    class_name: row.class_name ? String(row.class_name) : null,
    subjects: parseJsonSafe<string[]>(row.subjects, []),
    batch_year: typeof row.batch_year === 'number' ? row.batch_year : null,
    created_at: String(row.created_at),
  };
}

const SUPABASE_INSTITUTION_COLS =
  'id, name, logo_file_id, logo_url, favicon_url, primary_color, secondary_color, accent_color, tagline, branding_updated_at, details, created_at';
const SUPABASE_INSTITUTION_FALLBACK_COLS = 'id, name, logo_file_id, details, created_at';

const SUPABASE_PROFILE_COLS =
  'id, institution_id, role, full_name, candidate_or_staff_id, class_name, subjects, batch_year, created_at';
const SUPABASE_PROFILE_WITH_INST_COLS = `${SUPABASE_PROFILE_COLS}, institution:institutions(${SUPABASE_INSTITUTION_COLS})`;
const SUPABASE_PROFILE_WITH_INST_FALLBACK_COLS = `${SUPABASE_PROFILE_COLS}, institution:institutions(${SUPABASE_INSTITUTION_FALLBACK_COLS})`;

function isMissingColumnError(msg: string | undefined): boolean {
  const lower = (msg || '').toLowerCase();
  return lower.includes('does not exist') || lower.includes('schema cache');
}

function mapSupabaseProfile(row: Record<string, unknown>, emailOverride?: string): UserProfile {
  const rawInst =
    row.institution && !Array.isArray(row.institution) && typeof row.institution === 'object'
      ? (row.institution as Record<string, unknown>)
      : Array.isArray(row.institution) && row.institution.length > 0
        ? (row.institution[0] as Record<string, unknown>)
        : null;

  const mappedInst = rawInst ? mapInstitutionRecord(rawInst) : null;
  const instBranding = mappedInst ? toInstitutionBranding(mappedInst) : null;

  return {
    id: String(row.id),
    institution_id: row.institution_id ? String(row.institution_id) : null,
    institution_name: mappedInst?.name || (row.institution_name ? String(row.institution_name) : undefined),
    institution: instBranding,
    role: row.role as UserRole,
    full_name: String(row.full_name),
    email: emailOverride || (row.email ? String(row.email) : ''),
    candidate_or_staff_id: row.candidate_or_staff_id ? String(row.candidate_or_staff_id) : null,
    class_name: row.class_name ? String(row.class_name) : null,
    subjects: Array.isArray(row.subjects) ? (row.subjects as string[]) : [],
    batch_year: typeof row.batch_year === 'number' ? row.batch_year : null,
    created_at: String(row.created_at || new Date().toISOString()),
  };
}

async function findSupabaseAuthUserByEmail(sb: SupabaseClient, email: string) {
  const target = email.trim().toLowerCase();
  let page = 1;
  while (page <= 10) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data?.users?.length) break;
    const match = data.users.find((u) => (u.email || '').toLowerCase() === target);
    if (match) return match;
    if (data.users.length < 200) break;
    page += 1;
  }
  return null;
}

async function ensureSupabaseAuthUser(sb: SupabaseClient, email: string, password: string) {
  const existing = await findSupabaseAuthUserByEmail(sb, email);
  if (existing) {
    return existing;
  }
  const { data: created, error } = await sb.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error || !created.user) {
    throw new Error(error?.message || 'Failed to provision Supabase Auth user');
  }
  return created.user;
}

async function upsertSupabaseProfile(
  sb: SupabaseClient,
  payload: Record<string, unknown>,
  email: string,
): Promise<Record<string, unknown>> {
  const first = await sb
    .from('profiles')
    .upsert({ ...payload, email }, { onConflict: 'id' })
    .select(SUPABASE_PROFILE_COLS)
    .single();

  if (!first.error && first.data) {
    return first.data as unknown as Record<string, unknown>;
  }

  const msg = first.error?.message?.toLowerCase() || '';
  if (msg.includes('email') && (msg.includes('does not exist') || msg.includes('schema cache'))) {
    const retry = await sb
      .from('profiles')
      .upsert(payload, { onConflict: 'id' })
      .select(SUPABASE_PROFILE_COLS)
      .single();
    if (retry.error || !retry.data) {
      throw new Error(retry.error?.message || 'Failed to save user profile');
    }
    return retry.data as unknown as Record<string, unknown>;
  }

  throw new Error(first.error?.message || 'Failed to save user profile');
}

function mapSqliteExam(row: Record<string, unknown>): Exam {
  return {
    id: String(row.id),
    exam_code: String(row.exam_code),
    institution_id: row.institution_id ? String(row.institution_id) : null,
    institution_name: row.institution_name ? String(row.institution_name) : undefined,
    exam_name: String(row.exam_name),
    exam_date: String(row.exam_date),
    start_time: String(row.start_time),
    end_time: String(row.end_time),
    submission_window_mins: Number(row.submission_window_mins ?? 5),
    qp_drive_file_id: row.qp_drive_file_id ? String(row.qp_drive_file_id) : null,
    qp_structure: parseJsonSafe<QPQuestionPart[]>(row.qp_structure, []),
    examiner_id: row.examiner_id ? String(row.examiner_id) : null,
    examiner_name: row.examiner_name ? String(row.examiner_name) : undefined,
    assigned_student_ids: parseJsonSafe<string[]>(row.assigned_student_ids, []),
    results_returned: Boolean(row.results_returned),
    created_at: String(row.created_at),
  };
}

function sanitizeProctorLogs(raw: unknown): ProctorLogEvent[] {
  const arr = parseJsonSafe<Array<Record<string, unknown>>>(raw, []);
  return arr.filter(
    (e) =>
      Boolean(e) &&
      typeof e.type === 'string' &&
      e.type !== '__rtc_signal' &&
      e.type !== '__rtc_warning',
  ) as unknown as ProctorLogEvent[];
}

function extractLiveRtcEntries(raw: unknown, nowMs: number): Array<Record<string, unknown>> {
  const arr = parseJsonSafe<Array<Record<string, unknown>>>(raw, []);
  return arr.filter(
    (e) =>
      e &&
      e.type === '__rtc_signal' &&
      typeof e.ts === 'number' &&
      nowMs - e.ts <= 90_000,
  );
}

function extractWarningEntries(raw: unknown): Array<Record<string, unknown>> {
  const arr = parseJsonSafe<Array<Record<string, unknown>>>(raw, []);
  return arr.filter((e) => e && e.type === '__rtc_warning');
}

function splitMarksAndRemarks(
  rawMarks: unknown,
  rawRemarks?: unknown,
): {
  questionMarks: Record<string, number>;
  questionRemarks: Record<string, string>;
  evaluatorName?: string;
  checkedAt?: string | null;
} {
  const parsedMarks = parseJsonSafe<Record<string, unknown>>(rawMarks, {});
  const parsedRemarks = parseJsonSafe<Record<string, unknown>>(rawRemarks, {});
  const questionMarks: Record<string, number> = {};
  const questionRemarks: Record<string, string> = {};

  for (const [k, v] of Object.entries(parsedMarks)) {
    if (k === '__remarks' && v && typeof v === 'object') {
      for (const [rk, rv] of Object.entries(v as Record<string, unknown>)) {
        if (typeof rv === 'string' && rv.trim()) questionRemarks[rk] = rv;
      }
      continue;
    }
    if (k === '__evaluator' || k === '__checked_at') continue;
    const n = Number(v);
    if (Number.isFinite(n)) questionMarks[k] = n;
  }

  for (const [k, v] of Object.entries(parsedRemarks)) {
    if (typeof v === 'string' && v.trim()) {
      questionRemarks[k] = v;
    }
  }

  return {
    questionMarks,
    questionRemarks,
    evaluatorName: typeof parsedMarks.__evaluator === 'string' ? parsedMarks.__evaluator : undefined,
    checkedAt: typeof parsedMarks.__checked_at === 'string' ? parsedMarks.__checked_at : null,
  };
}

function mapSupabaseSubmission(row: Record<string, unknown>): Submission {
  const { questionMarks, questionRemarks, evaluatorName, checkedAt } = splitMarksAndRemarks(
    row.question_marks,
    row.question_remarks,
  );
  return {
    id: String(row.id),
    exam_id: String(row.exam_id),
    student_id: String(row.student_id),
    status: row.status as SubmissionStatus,
    started_at: row.started_at ? String(row.started_at) : null,
    submitted_at: row.submitted_at ? String(row.submitted_at) : null,
    exited_at: row.exited_at ? String(row.exited_at) : null,
    tab_switch_count: Number(row.tab_switch_count ?? 0),
    proctor_logs: sanitizeProctorLogs(row.proctor_logs),
    answer_sheet_file_id: row.answer_sheet_file_id ? String(row.answer_sheet_file_id) : null,
    checked_sheet_file_id: row.checked_sheet_file_id ? String(row.checked_sheet_file_id) : null,
    question_marks: questionMarks,
    question_remarks: questionRemarks,
    evaluator_name: evaluatorName,
    checked_at: checkedAt,
    total_marks: row.total_marks !== null && row.total_marks !== undefined ? Number(row.total_marks) : null,
    is_checked: Boolean(row.is_checked),
  };
}

function mapSqliteSubmission(row: Record<string, unknown>): Submission {
  const { questionMarks, questionRemarks, evaluatorName, checkedAt } = splitMarksAndRemarks(
    row.question_marks,
    row.question_remarks,
  );
  return {
    id: String(row.id),
    exam_id: String(row.exam_id),
    student_id: String(row.student_id),
    student_name: row.student_name ? String(row.student_name) : undefined,
    candidate_id: row.candidate_id ? String(row.candidate_id) : undefined,
    class_name: row.class_name ? String(row.class_name) : undefined,
    status: row.status as SubmissionStatus,
    started_at: row.started_at ? String(row.started_at) : null,
    submitted_at: row.submitted_at ? String(row.submitted_at) : null,
    exited_at: row.exited_at ? String(row.exited_at) : null,
    tab_switch_count: Number(row.tab_switch_count ?? 0),
    proctor_logs: sanitizeProctorLogs(row.proctor_logs),
    answer_sheet_file_id: row.answer_sheet_file_id ? String(row.answer_sheet_file_id) : null,
    checked_sheet_file_id: row.checked_sheet_file_id ? String(row.checked_sheet_file_id) : null,
    question_marks: questionMarks,
    question_remarks: questionRemarks,
    evaluator_name: row.evaluator_name ? String(row.evaluator_name) : evaluatorName,
    checked_at: row.checked_at ? String(row.checked_at) : checkedAt,
    total_marks: row.total_marks !== null && row.total_marks !== undefined ? Number(row.total_marks) : null,
    is_checked: Boolean(row.is_checked),
  };
}

export async function getBootstrapStatus(): Promise<{
  needsAdminSetup: boolean;
  backendMode: 'supabase' | 'local';
  envAdminConfigured: boolean;
}> {
  const envAdminPass = process.env.ADMIN_PASSCODE?.trim();
  const envAdminEmail = process.env.ADMIN_EMAIL?.trim();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { count } = await sb
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin');
    return {
      needsAdminSetup: (count ?? 0) === 0 && !envAdminPass,
      backendMode: 'supabase',
      envAdminConfigured: Boolean(envAdminPass && envAdminEmail),
    };
  }

  const db = getSqlite();
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'admin'`).get() as { cnt: number };
  return {
    needsAdminSetup: row.cnt === 0 && !envAdminPass,
    backendMode: 'local',
    envAdminConfigured: Boolean(envAdminPass && envAdminEmail),
  };
}

export async function claimInitialAdmin(input: {
  fullName: string;
  email: string;
  password: string;
}): Promise<{
  user: UserProfile;
  sessionToken: string;
  sessionUpdatedAt: string;
  supabaseSession?: { access_token: string; refresh_token: string } | null;
}> {
  const status = await getBootstrapStatus();
  if (!status.needsAdminSetup) {
    throw new Error('Admin account already configured');
  }

  const normalizedEmail = input.email.trim().toLowerCase();
  const sessionToken = generateSessionToken();
  const sessionUpdatedAt = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const authUser = await ensureSupabaseAuthUser(sb, normalizedEmail, input.password);

    let profile: Record<string, unknown>;
    try {
      profile = await upsertSupabaseProfile(
        sb,
        {
          id: authUser.id,
          role: 'admin',
          full_name: input.fullName.trim(),
          candidate_or_staff_id: 'ADMIN-001',
          active_session_token: sessionToken,
          session_updated_at: sessionUpdatedAt,
        },
        normalizedEmail,
      );
    } catch (err) {
      if (err instanceof Error && isMissingColumnError(err.message)) {
        profile = await upsertSupabaseProfile(
          sb,
          {
            id: authUser.id,
            role: 'admin',
            full_name: input.fullName.trim(),
            candidate_or_staff_id: 'ADMIN-001',
            active_session_token: sessionToken,
          },
          normalizedEmail,
        );
      } else {
        throw err;
      }
    }

    let supabaseSession: { access_token: string; refresh_token: string } | null = null;
    try {
      const { data: si } = await getSupabaseAnon().auth.signInWithPassword({
        email: normalizedEmail,
        password: input.password,
      });
      if (si.session?.access_token && si.session?.refresh_token) {
        supabaseSession = {
          access_token: si.session.access_token,
          refresh_token: si.session.refresh_token,
        };
      }
    } catch {
      // optional realtime session hydration
    }

    return {
      user: mapSupabaseProfile(profile, normalizedEmail),
      sessionToken,
      sessionUpdatedAt,
      supabaseSession,
    };
  }

  const db = getSqlite();
  const id = crypto.randomUUID();
  const passwordHash = hashPassword(input.password);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO profiles (id, institution_id, role, full_name, email, password_hash, candidate_or_staff_id, active_session_token, session_updated_at, created_at)
    VALUES (?, NULL, 'admin', ?, ?, ?, 'ADMIN-001', ?, ?, ?)
  `).run(id, input.fullName.trim(), normalizedEmail, passwordHash, sessionToken, sessionUpdatedAt, now);

  const row = db
    .prepare(`SELECT id, institution_id, role, full_name, email, candidate_or_staff_id, class_name, subjects, batch_year, created_at FROM profiles WHERE id = ?`)
    .get(id) as Record<string, unknown>;

  return { user: mapSqliteProfile(row), sessionToken, sessionUpdatedAt, supabaseSession: null };
}

export async function authenticateUser(
  identifier: string,
  password: string,
): Promise<{
  user: UserProfile;
  sessionToken: string;
  sessionUpdatedAt: string;
  supabaseSession?: { access_token: string; refresh_token: string } | null;
}> {
  const cleanId = identifier.trim();
  const lowerId = cleanId.toLowerCase();
  const envAdminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const envAdminPass = process.env.ADMIN_PASSCODE?.trim();
  const sessionUpdatedAt = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();

    // Support login by email or candidate_or_staff_id
    let lookupEmail = lowerId;
    if (!lowerId.includes('@')) {
      if (envAdminEmail && cleanId.toUpperCase() === 'ADMIN-001') {
        lookupEmail = envAdminEmail;
      } else {
        const { data: byCode } = await sb
          .from('profiles')
          .select('id')
          .eq('candidate_or_staff_id', cleanId)
          .maybeSingle();
        if (!byCode?.id) {
          throw new Error('Invalid email/ID or password');
        }
        const { data: authLookup } = await sb.auth.admin.getUserById(String(byCode.id));
        if (!authLookup?.user?.email) {
          throw new Error('Invalid email/ID or password');
        }
        lookupEmail = authLookup.user.email.toLowerCase();
      }
    }

    if (envAdminEmail && envAdminPass && lookupEmail === envAdminEmail) {
      const expectedBuf = Buffer.from(envAdminPass);
      const actualBuf = Buffer.from(password);
      if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
        throw new Error('Invalid credentials');
      }

      const authUser = await ensureSupabaseAuthUser(sb, envAdminEmail, envAdminPass);
      const sessionToken = generateSessionToken();

      const { data: existingAdmin, error: fetchErr } = await sb
        .from('profiles')
        .select(SUPABASE_PROFILE_COLS)
        .eq('id', authUser.id)
        .maybeSingle();

      if (fetchErr) {
        if (fetchErr.message.toLowerCase().includes('permission denied')) {
          throw new Error(
            'Supabase permission denied for table profiles. Run the GRANT statements in supabase/schema.sql in your Supabase SQL Editor and confirm SUPABASE_SERVICE_ROLE_KEY is your service_role key.',
          );
        }
        throw new Error(`Supabase profiles query failed: ${fetchErr.message}`);
      }

      let supabaseSession: { access_token: string; refresh_token: string } | null = null;
      try {
        const { data: si } = await getSupabaseAnon().auth.signInWithPassword({
          email: envAdminEmail,
          password: envAdminPass,
        });
        if (si.session?.access_token && si.session?.refresh_token) {
          supabaseSession = {
            access_token: si.session.access_token,
            refresh_token: si.session.refresh_token,
          };
        }
      } catch {
        // optional
      }

      if (existingAdmin) {
        let updErr = (
          await sb
            .from('profiles')
            .update({ active_session_token: sessionToken, session_updated_at: sessionUpdatedAt })
            .eq('id', existingAdmin.id)
        ).error;
        if (updErr && isMissingColumnError(updErr.message)) {
          updErr = (
            await sb
              .from('profiles')
              .update({ active_session_token: sessionToken })
              .eq('id', existingAdmin.id)
          ).error;
        }
        if (updErr) throw new Error(updErr.message);
        return {
          user: mapSupabaseProfile(existingAdmin, envAdminEmail),
          sessionToken,
          sessionUpdatedAt,
          supabaseSession,
        };
      }

      let newProf: Record<string, unknown>;
      try {
        newProf = await upsertSupabaseProfile(
          sb,
          {
            id: authUser.id,
            role: 'admin',
            full_name: String(authUser.user_metadata?.full_name || 'Platform Administrator'),
            candidate_or_staff_id: 'ADMIN-001',
            active_session_token: sessionToken,
            session_updated_at: sessionUpdatedAt,
          },
          envAdminEmail,
        );
      } catch (err) {
        if (err instanceof Error && isMissingColumnError(err.message)) {
          newProf = await upsertSupabaseProfile(
            sb,
            {
              id: authUser.id,
              role: 'admin',
              full_name: String(authUser.user_metadata?.full_name || 'Platform Administrator'),
              candidate_or_staff_id: 'ADMIN-001',
              active_session_token: sessionToken,
            },
            envAdminEmail,
          );
        } else {
          throw err;
        }
      }
      return {
        user: mapSupabaseProfile(newProf, envAdminEmail),
        sessionToken,
        sessionUpdatedAt,
        supabaseSession,
      };
    }

    const anon = getSupabaseAnon();
    const { data: signInData, error: signInErr } = await anon.auth.signInWithPassword({
      email: lookupEmail,
      password,
    });
    if (signInErr || !signInData.user) {
      throw new Error(signInErr?.message || 'Invalid credentials');
    }

    const supabaseSession =
      signInData.session?.access_token && signInData.session?.refresh_token
        ? {
            access_token: signInData.session.access_token,
            refresh_token: signInData.session.refresh_token,
          }
        : null;

    const sessionToken = generateSessionToken();
    let profileRes = await sb
      .from('profiles')
      .update({ active_session_token: sessionToken, session_updated_at: sessionUpdatedAt })
      .eq('id', signInData.user.id)
      .select(SUPABASE_PROFILE_WITH_INST_COLS)
      .maybeSingle();

    if (profileRes.error && isMissingColumnError(profileRes.error.message)) {
      profileRes = await sb
        .from('profiles')
        .update({ active_session_token: sessionToken })
        .eq('id', signInData.user.id)
        .select(SUPABASE_PROFILE_WITH_INST_FALLBACK_COLS)
        .maybeSingle();
    }

    const profile = profileRes.data as Record<string, unknown> | null;
    const profErr = profileRes.error;

    if (profErr) {
      throw new Error(`Supabase profiles error: ${profErr.message}`);
    }

    if (!profile) {
      const { count: adminCount } = await sb
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('role', 'admin');

      const metaRole = String(signInData.user.user_metadata?.role || '');
      if (metaRole === 'admin' || (adminCount ?? 0) === 0 || (envAdminEmail && lookupEmail === envAdminEmail)) {
        const createdAdmin = await upsertSupabaseProfile(
          sb,
          {
            id: signInData.user.id,
            role: 'admin',
            full_name: String(signInData.user.user_metadata?.full_name || 'Platform Administrator'),
            candidate_or_staff_id: 'ADMIN-001',
            active_session_token: sessionToken,
          },
          lookupEmail,
        );
        return {
          user: mapSupabaseProfile(createdAdmin, lookupEmail),
          sessionToken,
          sessionUpdatedAt,
          supabaseSession,
        };
      }

      throw new Error('Account profile not found in profiles table');
    }

    return {
      user: mapSupabaseProfile(profile, signInData.user.email || lookupEmail),
      sessionToken,
      sessionUpdatedAt,
      supabaseSession,
    };
  }

  // Local SQLite auth
  const db = getSqlite();

  if (envAdminEmail && envAdminPass && lowerId === envAdminEmail) {
    const expectedBuf = Buffer.from(envAdminPass);
    const actualBuf = Buffer.from(password);
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      throw new Error('Invalid credentials');
    }

    const sessionToken = generateSessionToken();
    let row = db
      .prepare(`SELECT id, institution_id, role, full_name, email, candidate_or_staff_id, class_name, subjects, batch_year, created_at FROM profiles WHERE lower(email) = ?`)
      .get(envAdminEmail) as Record<string, unknown> | undefined;

    if (!row) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO profiles (id, institution_id, role, full_name, email, password_hash, candidate_or_staff_id, active_session_token, session_updated_at, created_at)
        VALUES (?, NULL, 'admin', 'Platform Administrator', ?, ?, 'ADMIN-001', ?, ?, ?)
      `).run(id, envAdminEmail, hashPassword(envAdminPass), sessionToken, sessionUpdatedAt, now);
      row = db
        .prepare(`SELECT id, institution_id, role, full_name, email, candidate_or_staff_id, class_name, subjects, batch_year, created_at FROM profiles WHERE id = ?`)
        .get(id) as Record<string, unknown>;
    } else {
      db.prepare(`UPDATE profiles SET active_session_token = ?, session_updated_at = ? WHERE id = ?`).run(
        sessionToken,
        sessionUpdatedAt,
        String(row.id),
      );
    }

    return { user: mapSqliteProfile(row), sessionToken, sessionUpdatedAt, supabaseSession: null };
  }

  const row = db
    .prepare(
      `SELECT p.id, p.institution_id,
              i.name AS institution_name, i.logo_file_id AS inst_logo_file_id, i.logo_url AS inst_logo_url,
              i.favicon_url AS inst_favicon_url, i.primary_color AS inst_primary_color,
              i.secondary_color AS inst_secondary_color, i.accent_color AS inst_accent_color,
              i.tagline AS inst_tagline, i.branding_updated_at AS inst_branding_updated_at, i.details AS inst_details,
              p.role, p.full_name, p.email, p.password_hash, p.candidate_or_staff_id, p.class_name, p.subjects, p.batch_year, p.created_at
       FROM profiles p
       LEFT JOIN institutions i ON i.id = p.institution_id
       WHERE lower(p.email) = ? OR p.candidate_or_staff_id = ?`,
    )
    .get(lowerId, cleanId) as Record<string, unknown> | undefined;

  if (!row || !verifyPassword(password, String(row.password_hash))) {
    throw new Error('Invalid email/ID or password');
  }

  const sessionToken = generateSessionToken();
  db.prepare(`UPDATE profiles SET active_session_token = ?, session_updated_at = ? WHERE id = ?`).run(
    sessionToken,
    sessionUpdatedAt,
    String(row.id),
  );

  return { user: mapSqliteProfile(row), sessionToken, sessionUpdatedAt, supabaseSession: null };
}

export async function verifyActiveSession(userId: string, sessionToken: string): Promise<UserProfile | null> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let res = await sb
      .from('profiles')
      .select(`${SUPABASE_PROFILE_WITH_INST_COLS}, active_session_token`)
      .eq('id', userId)
      .maybeSingle();

    if (res.error && isMissingColumnError(res.error.message)) {
      res = await sb
        .from('profiles')
        .select(`${SUPABASE_PROFILE_WITH_INST_FALLBACK_COLS}, active_session_token`)
        .eq('id', userId)
        .maybeSingle();
    }

    const data = res.data as Record<string, unknown> | null;
    if (!data || data.active_session_token !== sessionToken) {
      return null;
    }
    return mapSupabaseProfile(data);
  }

  const db = getSqlite();
  const row = db
    .prepare(
      `SELECT p.id, p.institution_id,
              i.name AS institution_name, i.logo_file_id AS inst_logo_file_id, i.logo_url AS inst_logo_url,
              i.favicon_url AS inst_favicon_url, i.primary_color AS inst_primary_color,
              i.secondary_color AS inst_secondary_color, i.accent_color AS inst_accent_color,
              i.tagline AS inst_tagline, i.branding_updated_at AS inst_branding_updated_at, i.details AS inst_details,
              p.role, p.full_name, p.email, p.candidate_or_staff_id, p.class_name, p.subjects, p.batch_year, p.active_session_token, p.created_at
       FROM profiles p
       LEFT JOIN institutions i ON i.id = p.institution_id
       WHERE p.id = ?`,
    )
    .get(userId) as Record<string, unknown> | undefined;

  if (!row || row.active_session_token !== sessionToken) {
    return null;
  }
  return mapSqliteProfile(row);
}

export async function clearSessionToken(userId: string): Promise<void> {
  if (isSupabaseConfigured()) {
    await getSupabaseAdmin().from('profiles').update({ active_session_token: null }).eq('id', userId);
    return;
  }
  getSqlite().prepare(`UPDATE profiles SET active_session_token = NULL WHERE id = ?`).run(userId);
}

// --- Admin Stats ---

export async function getAdminStats(): Promise<AdminStats> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data, error } = await sb.rpc('get_admin_stats');
    if (!error && data) {
      return data as AdminStats;
    }

    const [instRes, teacherRes, studentRes, examsRes] = await Promise.all([
      sb.from('institutions').select('id', { count: 'exact', head: true }),
      sb.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'teacher'),
      sb.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'student'),
      sb.from('exams').select('start_time, end_time, submission_window_mins'),
    ]);

    const examsList = (examsRes.data || []) as Array<{
      start_time: string;
      end_time: string;
      submission_window_mins: number;
    }>;
    const nowMs = Date.now();
    let ongoingExams = 0;
    let completedExams = 0;
    for (const ex of examsList) {
      const startMs = Date.parse(ex.start_time);
      const closeMs = Date.parse(ex.end_time) + (ex.submission_window_mins || 5) * 60_000;
      if (nowMs >= startMs && nowMs <= closeMs) ongoingExams += 1;
      else if (nowMs > closeMs) completedExams += 1;
    }

    return {
      totalInstitutions: instRes.count ?? 0,
      activeTeachers: teacherRes.count ?? 0,
      activeStudents: studentRes.count ?? 0,
      totalExams: examsList.length,
      ongoingExams,
      completedExams,
    };
  }

  const db = getSqlite();
  const nowIso = new Date().toISOString();
  const inst = (db.prepare(`SELECT COUNT(*) AS c FROM institutions`).get() as { c: number }).c;
  const teachers = (db.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE role = 'teacher'`).get() as { c: number }).c;
  const students = (db.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE role = 'student'`).get() as { c: number }).c;
  const exams = db.prepare(`SELECT start_time, end_time, submission_window_mins FROM exams`).all() as Array<{
    start_time: string;
    end_time: string;
    submission_window_mins: number;
  }>;

  let ongoingExams = 0;
  let completedExams = 0;
  const nowMs = Date.parse(nowIso);
  for (const ex of exams) {
    const startMs = Date.parse(ex.start_time);
    const closeMs = Date.parse(ex.end_time) + (ex.submission_window_mins || 5) * 60_000;
    if (nowMs >= startMs && nowMs <= closeMs) ongoingExams += 1;
    else if (nowMs > closeMs) completedExams += 1;
  }

  return {
    totalInstitutions: inst,
    activeTeachers: teachers,
    activeStudents: students,
    totalExams: exams.length,
    ongoingExams,
    completedExams,
  };
}

// --- Institutions ---

export async function listInstitutions(): Promise<Institution[]> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const res = await sb
      .from('institutions')
      .select(SUPABASE_INSTITUTION_COLS)
      .order('created_at', { ascending: false });

    if (res.error && isMissingColumnError(res.error.message)) {
      const fallback = await sb
        .from('institutions')
        .select(SUPABASE_INSTITUTION_FALLBACK_COLS)
        .order('created_at', { ascending: false });
      if (fallback.error) throw new Error(fallback.error.message);
      return (fallback.data || []).map((r) => mapInstitutionRecord(r as unknown as Record<string, unknown>));
    }
    if (res.error) throw new Error(res.error.message);
    return (res.data || []).map((r) => mapInstitutionRecord(r as unknown as Record<string, unknown>));
  }

  const rows = getSqlite()
    .prepare(
      `SELECT id, name, logo_file_id, logo_url, favicon_url, primary_color, secondary_color, accent_color, tagline, branding_updated_at, details, created_at
       FROM institutions
       ORDER BY created_at DESC`,
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map(mapInstitutionRecord);
}

export async function getInstitutionBrandingById(institutionId: string): Promise<InstitutionBranding | null> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let res = await sb
      .from('institutions')
      .select(SUPABASE_INSTITUTION_COLS)
      .eq('id', institutionId)
      .maybeSingle();
    if (res.error && isMissingColumnError(res.error.message)) {
      res = await sb
        .from('institutions')
        .select(SUPABASE_INSTITUTION_FALLBACK_COLS)
        .eq('id', institutionId)
        .maybeSingle();
    }
    if (res.error || !res.data) return null;
    return toInstitutionBranding(mapInstitutionRecord(res.data as unknown as Record<string, unknown>));
  }

  const row = getSqlite()
    .prepare(
      `SELECT id, name, logo_file_id, logo_url, favicon_url, primary_color, secondary_color, accent_color, tagline, branding_updated_at, details, created_at
       FROM institutions WHERE id = ?`,
    )
    .get(institutionId) as Record<string, unknown> | undefined;

  return row ? toInstitutionBranding(mapInstitutionRecord(row)) : null;
}

export async function isRegisteredBrandingAsset(fileId: string): Promise<boolean> {
  const institutions = await listInstitutions();
  return institutions.some(
    (inst) => inst.logo_file_id === fileId || inst.details?.faviconFileId === fileId,
  );
}

export async function upsertInstitution(input: {
  id?: string;
  name: string;
  logo_file_id?: string | null;
  logo_url?: string | null;
  favicon_url?: string | null;
  primary_color?: string | null;
  secondary_color?: string | null;
  accent_color?: string | null;
  tagline?: string | null;
  details?: InstitutionDetails;
}): Promise<Institution> {
  const nowIso = new Date().toISOString();
  const primaryColor = sanitizeHexColor(input.primary_color, DEFAULT_PRIMARY_COLOR);
  const secondaryColor = sanitizeHexColor(input.secondary_color, DEFAULT_SECONDARY_COLOR);
  const accentColor = sanitizeHexColor(input.accent_color, DEFAULT_ACCENT_COLOR);
  const logoFileId = input.logo_file_id ?? null;
  const logoUrl =
    sanitizeAssetUrl(input.logo_url) ||
    (logoFileId ? `/api/branding/asset/${encodeURIComponent(logoFileId)}` : null);
  const faviconFileId = input.details?.faviconFileId ?? null;
  const faviconUrl =
    sanitizeAssetUrl(input.favicon_url) ||
    (faviconFileId ? `/api/branding/asset/${encodeURIComponent(faviconFileId)}` : null);
  const tagline = input.tagline?.trim() ? input.tagline.trim() : null;

  const cleanDetails: InstitutionDetails = {
    ...(input.details ?? {}),
    shortName: input.details?.shortName?.trim() || undefined,
    faviconFileId,
  };

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const fullRow = {
      name: input.name.trim(),
      logo_file_id: logoFileId,
      logo_url: logoUrl,
      favicon_url: faviconUrl,
      primary_color: primaryColor,
      secondary_color: secondaryColor,
      accent_color: accentColor,
      tagline,
      branding_updated_at: nowIso,
      details: cleanDetails,
    };

    if (input.id) {
      const res = await sb
        .from('institutions')
        .update(fullRow)
        .eq('id', input.id)
        .select(SUPABASE_INSTITUTION_COLS)
        .single();

      if (res.error && isMissingColumnError(res.error.message)) {
        const legacyDetails = {
          ...cleanDetails,
          branding: {
            logo_url: logoUrl,
            favicon_url: faviconUrl,
            primary_color: primaryColor,
            secondary_color: secondaryColor,
            accent_color: accentColor,
            tagline,
            branding_updated_at: nowIso,
          },
        };
        const fb = await sb
          .from('institutions')
          .update({ name: input.name.trim(), logo_file_id: logoFileId, details: legacyDetails })
          .eq('id', input.id)
          .select(SUPABASE_INSTITUTION_FALLBACK_COLS)
          .single();
        if (fb.error || !fb.data) throw new Error(fb.error?.message || 'Update failed');
        return mapInstitutionRecord(fb.data as unknown as Record<string, unknown>);
      }
      if (res.error || !res.data) throw new Error(res.error?.message || 'Update failed');
      return mapInstitutionRecord(res.data as unknown as Record<string, unknown>);
    }

    const res = await sb
      .from('institutions')
      .insert(fullRow)
      .select(SUPABASE_INSTITUTION_COLS)
      .single();

    if (res.error && isMissingColumnError(res.error.message)) {
      const legacyDetails = {
        ...cleanDetails,
        branding: {
          logo_url: logoUrl,
          favicon_url: faviconUrl,
          primary_color: primaryColor,
          secondary_color: secondaryColor,
          accent_color: accentColor,
          tagline,
          branding_updated_at: nowIso,
        },
      };
      const fb = await sb
        .from('institutions')
        .insert({ name: input.name.trim(), logo_file_id: logoFileId, details: legacyDetails })
        .select(SUPABASE_INSTITUTION_FALLBACK_COLS)
        .single();
      if (fb.error || !fb.data) throw new Error(fb.error?.message || 'Insert failed');
      return mapInstitutionRecord(fb.data as unknown as Record<string, unknown>);
    }
    if (res.error || !res.data) throw new Error(res.error?.message || 'Insert failed');
    return mapInstitutionRecord(res.data as unknown as Record<string, unknown>);
  }

  const db = getSqlite();
  if (input.id) {
    db.prepare(
      `UPDATE institutions
       SET name = ?, logo_file_id = ?, logo_url = ?, favicon_url = ?,
           primary_color = ?, secondary_color = ?, accent_color = ?,
           tagline = ?, branding_updated_at = ?, details = ?
       WHERE id = ?`,
    ).run(
      input.name.trim(),
      logoFileId,
      logoUrl,
      faviconUrl,
      primaryColor,
      secondaryColor,
      accentColor,
      tagline,
      nowIso,
      JSON.stringify(cleanDetails),
      input.id,
    );
    const row = db
      .prepare(
        `SELECT id, name, logo_file_id, logo_url, favicon_url, primary_color, secondary_color, accent_color, tagline, branding_updated_at, details, created_at
         FROM institutions WHERE id = ?`,
      )
      .get(input.id) as Record<string, unknown>;
    return mapInstitutionRecord(row);
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO institutions (id, name, logo_file_id, logo_url, favicon_url, primary_color, secondary_color, accent_color, tagline, branding_updated_at, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.name.trim(),
    logoFileId,
    logoUrl,
    faviconUrl,
    primaryColor,
    secondaryColor,
    accentColor,
    tagline,
    nowIso,
    JSON.stringify(cleanDetails),
    nowIso,
  );
  return {
    id,
    name: input.name.trim(),
    logo_file_id: logoFileId,
    logo_url: logoUrl,
    favicon_url: faviconUrl,
    primary_color: primaryColor,
    secondary_color: secondaryColor,
    accent_color: accentColor,
    tagline,
    branding_updated_at: nowIso,
    details: cleanDetails,
    created_at: nowIso,
  };
}

// --- Users ---

export async function listUsers(filters?: {
  institution_id?: string;
  role?: UserRole;
  class_name?: string;
  limit?: number;
  offset?: number;
}): Promise<UserProfile[]> {
  const limit = Math.min(filters?.limit ?? 100, 500);
  const offset = filters?.offset ?? 0;

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let q = sb
      .from('profiles')
      .select(SUPABASE_PROFILE_COLS)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (filters?.institution_id) q = q.eq('institution_id', filters.institution_id);
    if (filters?.role) q = q.eq('role', filters.role);
    if (filters?.class_name) q = q.eq('class_name', filters.class_name);

    const { data, error } = await q;
    if (error) throw new Error(error.message);

    // Enrich emails from Supabase Auth
    const emailMap = new Map<string, string>();
    const { data: authUsers } = await sb.auth.admin.listUsers({ page: 1, perPage: 1000 });
    for (const u of authUsers?.users || []) {
      if (u.email) emailMap.set(u.id, u.email);
    }

    return (data || []).map((r) => {
      const rec = r as Record<string, unknown>;
      return mapSupabaseProfile(rec, emailMap.get(String(rec.id)));
    });
  }

  const db = getSqlite();
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.institution_id) {
    clauses.push('p.institution_id = ?');
    params.push(filters.institution_id);
  }
  if (filters?.role) {
    clauses.push('p.role = ?');
    params.push(filters.role);
  }
  if (filters?.class_name) {
    clauses.push('p.class_name = ?');
    params.push(filters.class_name);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(limit, offset);

  const rows = db
    .prepare(
      `SELECT p.id, p.institution_id, i.name AS institution_name, p.role, p.full_name, p.email, p.candidate_or_staff_id, p.class_name, p.subjects, p.batch_year, p.created_at
       FROM profiles p
       LEFT JOIN institutions i ON i.id = p.institution_id
       ${whereSql}
       ORDER BY p.created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map(mapSqliteProfile);
}

export async function createUserAccount(input: {
  role: 'teacher' | 'student';
  full_name: string;
  email: string;
  password: string;
  institution_id: string;
  candidate_or_staff_id: string;
  class_name?: string | null;
  subjects?: string[];
  batch_year?: number | null;
}): Promise<UserProfile> {
  const email = input.email.trim().toLowerCase();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data: authData, error: authErr } = await sb.auth.admin.createUser({
      email,
      password: input.password,
      email_confirm: true,
    });
    if (authErr || !authData.user) {
      throw new Error(authErr?.message || 'Failed to create Auth user');
    }
    const prof = await upsertSupabaseProfile(
      sb,
      {
        id: authData.user.id,
        institution_id: input.institution_id,
        role: input.role,
        full_name: input.full_name.trim(),
        candidate_or_staff_id: input.candidate_or_staff_id.trim(),
        class_name: input.class_name?.trim() || null,
        subjects: input.subjects ?? [],
        batch_year: input.batch_year ?? null,
      },
      email,
    );
    return mapSupabaseProfile(prof, email);
  }

  const db = getSqlite();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const passwordHash = hashPassword(input.password);

  db.prepare(`
    INSERT INTO profiles (id, institution_id, role, full_name, email, password_hash, candidate_or_staff_id, class_name, subjects, batch_year, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.institution_id,
    input.role,
    input.full_name.trim(),
    email,
    passwordHash,
    input.candidate_or_staff_id.trim(),
    input.class_name?.trim() || null,
    JSON.stringify(input.subjects ?? []),
    input.batch_year ?? null,
    now,
  );

  const row = db
    .prepare(
      `SELECT p.id, p.institution_id, i.name AS institution_name, p.role, p.full_name, p.email, p.candidate_or_staff_id, p.class_name, p.subjects, p.batch_year, p.created_at
       FROM profiles p
       LEFT JOIN institutions i ON i.id = p.institution_id
       WHERE p.id = ?`,
    )
    .get(id) as Record<string, unknown>;

  return mapSqliteProfile(row);
}

export async function updateUserAccount(
  userId: string,
  updates: {
    full_name?: string;
    institution_id?: string | null;
    class_name?: string | null;
    subjects?: string[];
    batch_year?: number | null;
    password?: string;
  },
): Promise<UserProfile> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (updates.password) {
      await sb.auth.admin.updateUserById(userId, { password: updates.password });
    }
    const patch: Record<string, unknown> = {};
    if (updates.full_name !== undefined) patch.full_name = updates.full_name.trim();
    if (updates.institution_id !== undefined) patch.institution_id = updates.institution_id;
    if (updates.class_name !== undefined) patch.class_name = updates.class_name;
    if (updates.subjects !== undefined) patch.subjects = updates.subjects;
    if (updates.batch_year !== undefined) patch.batch_year = updates.batch_year;

    const { data, error } = await sb
      .from('profiles')
      .update(patch)
      .eq('id', userId)
      .select(SUPABASE_PROFILE_COLS)
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to update user');
    return mapSupabaseProfile(data);
  }

  const db = getSqlite();
  const sets: string[] = [];
  const params: Array<string | number | null> = [];

  if (updates.full_name !== undefined) {
    sets.push('full_name = ?');
    params.push(updates.full_name.trim());
  }
  if (updates.institution_id !== undefined) {
    sets.push('institution_id = ?');
    params.push(updates.institution_id);
  }
  if (updates.class_name !== undefined) {
    sets.push('class_name = ?');
    params.push(updates.class_name);
  }
  if (updates.subjects !== undefined) {
    sets.push('subjects = ?');
    params.push(JSON.stringify(updates.subjects));
  }
  if (updates.batch_year !== undefined) {
    sets.push('batch_year = ?');
    params.push(updates.batch_year);
  }
  if (updates.password) {
    sets.push('password_hash = ?');
    params.push(hashPassword(updates.password));
  }

  if (sets.length > 0) {
    params.push(userId);
    db.prepare(`UPDATE profiles SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  const row = db
    .prepare(
      `SELECT p.id, p.institution_id, i.name AS institution_name, p.role, p.full_name, p.email, p.candidate_or_staff_id, p.class_name, p.subjects, p.batch_year, p.created_at
       FROM profiles p
       LEFT JOIN institutions i ON i.id = p.institution_id
       WHERE p.id = ?`,
    )
    .get(userId) as Record<string, unknown>;

  return mapSqliteProfile(row);
}

// --- Student Groups ---

export async function listStudentGroups(institutionId: string | null): Promise<StudentGroup[]> {
  if (isSupabaseConfigured()) {
    let q = getSupabaseAdmin().from('student_groups').select('id, institution_id, created_by, group_name, student_ids');
    if (institutionId) q = q.eq('institution_id', institutionId);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data || []) as StudentGroup[];
  }

  const db = getSqlite();
  const rows = (institutionId
    ? db.prepare(`SELECT id, institution_id, created_by, group_name, student_ids FROM student_groups WHERE institution_id = ?`).all(institutionId)
    : db.prepare(`SELECT id, institution_id, created_by, group_name, student_ids FROM student_groups`).all()) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    institution_id: r.institution_id ? String(r.institution_id) : null,
    created_by: r.created_by ? String(r.created_by) : null,
    group_name: String(r.group_name),
    student_ids: parseJsonSafe<string[]>(r.student_ids, []),
  }));
}

export async function createStudentGroup(input: {
  institution_id: string | null;
  created_by: string;
  group_name: string;
  student_ids: string[];
}): Promise<StudentGroup> {
  if (isSupabaseConfigured()) {
    const { data, error } = await getSupabaseAdmin()
      .from('student_groups')
      .insert(input)
      .select('id, institution_id, created_by, group_name, student_ids')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to create group');
    return data as StudentGroup;
  }

  const id = crypto.randomUUID();
  getSqlite()
    .prepare(`INSERT INTO student_groups (id, institution_id, created_by, group_name, student_ids) VALUES (?, ?, ?, ?, ?)`)
    .run(id, input.institution_id, input.created_by, input.group_name.trim(), JSON.stringify(input.student_ids));

  return {
    id,
    institution_id: input.institution_id,
    created_by: input.created_by,
    group_name: input.group_name.trim(),
    student_ids: input.student_ids,
  };
}

// --- Exams ---

export async function listExams(filters?: {
  institution_id?: string | null;
  examiner_id?: string;
  student_id?: string;
  limit?: number;
  offset?: number;
}): Promise<Exam[]> {
  const limit = Math.min(filters?.limit ?? 50, 200);
  const offset = filters?.offset ?? 0;

  if (isSupabaseConfigured()) {
    let q = getSupabaseAdmin()
      .from('exams')
      .select('id, exam_code, institution_id, exam_name, exam_date, start_time, end_time, submission_window_mins, qp_drive_file_id, qp_structure, examiner_id, assigned_student_ids, results_returned, created_at')
      .order('exam_date', { ascending: false })
      .order('start_time', { ascending: false })
      .range(offset, offset + limit - 1);

    if (filters?.institution_id) q = q.eq('institution_id', filters.institution_id);
    if (filters?.examiner_id) q = q.eq('examiner_id', filters.examiner_id);
    if (filters?.student_id) q = q.contains('assigned_student_ids', [filters.student_id]);

    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data || []) as Exam[];
  }

  const db = getSqlite();
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.institution_id) {
    clauses.push('e.institution_id = ?');
    params.push(filters.institution_id);
  }
  if (filters?.examiner_id) {
    clauses.push('e.examiner_id = ?');
    params.push(filters.examiner_id);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(limit, offset);

  const rows = db
    .prepare(
      `SELECT e.id, e.exam_code, e.institution_id, i.name AS institution_name, e.exam_name, e.exam_date, e.start_time, e.end_time, e.submission_window_mins, e.qp_drive_file_id, e.qp_structure, e.examiner_id, p.full_name AS examiner_name, e.assigned_student_ids, e.results_returned, e.created_at
       FROM exams e
       LEFT JOIN institutions i ON i.id = e.institution_id
       LEFT JOIN profiles p ON p.id = e.examiner_id
       ${whereSql}
       ORDER BY e.exam_date DESC, e.start_time DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params) as Array<Record<string, unknown>>;

  let mapped = rows.map(mapSqliteExam);
  if (filters?.student_id) {
    mapped = mapped.filter((ex) => ex.assigned_student_ids.includes(filters.student_id!));
  }
  return mapped;
}

export async function getExamById(examId: string): Promise<Exam | null> {
  if (isSupabaseConfigured()) {
    const { data } = await getSupabaseAdmin()
      .from('exams')
      .select('id, exam_code, institution_id, exam_name, exam_date, start_time, end_time, submission_window_mins, qp_drive_file_id, qp_structure, examiner_id, assigned_student_ids, results_returned, created_at')
      .eq('id', examId)
      .maybeSingle();
    return (data as Exam | null) ?? null;
  }

  const row = getSqlite()
    .prepare(
      `SELECT e.id, e.exam_code, e.institution_id, i.name AS institution_name, e.exam_name, e.exam_date, e.start_time, e.end_time, e.submission_window_mins, e.qp_drive_file_id, e.qp_structure, e.examiner_id, p.full_name AS examiner_name, e.assigned_student_ids, e.results_returned, e.created_at
       FROM exams e
       LEFT JOIN institutions i ON i.id = e.institution_id
       LEFT JOIN profiles p ON p.id = e.examiner_id
       WHERE e.id = ?`,
    )
    .get(examId) as Record<string, unknown> | undefined;

  return row ? mapSqliteExam(row) : null;
}

export async function createOrUpdateExam(input: {
  id?: string;
  exam_code: string;
  institution_id: string | null;
  exam_name: string;
  exam_date: string;
  start_time: string;
  end_time: string;
  submission_window_mins: number;
  qp_drive_file_id: string | null;
  qp_structure: QPQuestionPart[];
  examiner_id: string;
  assigned_student_ids: string[];
}): Promise<Exam> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (input.id) {
      const { data, error } = await sb
        .from('exams')
        .update({
          exam_code: input.exam_code.trim(),
          institution_id: input.institution_id,
          exam_name: input.exam_name.trim(),
          exam_date: input.exam_date,
          start_time: input.start_time,
          end_time: input.end_time,
          submission_window_mins: input.submission_window_mins,
          qp_drive_file_id: input.qp_drive_file_id,
          qp_structure: input.qp_structure,
          examiner_id: input.examiner_id,
          assigned_student_ids: input.assigned_student_ids,
        })
        .eq('id', input.id)
        .select('id, exam_code, institution_id, exam_name, exam_date, start_time, end_time, submission_window_mins, qp_drive_file_id, qp_structure, examiner_id, assigned_student_ids, results_returned, created_at')
        .single();
      if (error || !data) throw new Error(error?.message || 'Failed to update exam');
      return data as Exam;
    }

    const { data, error } = await sb
      .from('exams')
      .insert({
        exam_code: input.exam_code.trim(),
        institution_id: input.institution_id,
        exam_name: input.exam_name.trim(),
        exam_date: input.exam_date,
        start_time: input.start_time,
        end_time: input.end_time,
        submission_window_mins: input.submission_window_mins,
        qp_drive_file_id: input.qp_drive_file_id,
        qp_structure: input.qp_structure,
        examiner_id: input.examiner_id,
        assigned_student_ids: input.assigned_student_ids,
      })
      .select('id, exam_code, institution_id, exam_name, exam_date, start_time, end_time, submission_window_mins, qp_drive_file_id, qp_structure, examiner_id, assigned_student_ids, results_returned, created_at')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to create exam');
    return data as Exam;
  }

  const db = getSqlite();
  if (input.id) {
    db.prepare(`
      UPDATE exams
      SET exam_code = ?, institution_id = ?, exam_name = ?, exam_date = ?, start_time = ?, end_time = ?,
          submission_window_mins = ?, qp_drive_file_id = ?, qp_structure = ?, examiner_id = ?, assigned_student_ids = ?
      WHERE id = ?
    `).run(
      input.exam_code.trim(),
      input.institution_id,
      input.exam_name.trim(),
      input.exam_date,
      input.start_time,
      input.end_time,
      input.submission_window_mins,
      input.qp_drive_file_id,
      JSON.stringify(input.qp_structure),
      input.examiner_id,
      JSON.stringify(input.assigned_student_ids),
      input.id,
    );
    return (await getExamById(input.id))!;
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO exams (
      id, exam_code, institution_id, exam_name, exam_date, start_time, end_time,
      submission_window_mins, qp_drive_file_id, qp_structure, examiner_id, assigned_student_ids, results_returned, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    id,
    input.exam_code.trim(),
    input.institution_id,
    input.exam_name.trim(),
    input.exam_date,
    input.start_time,
    input.end_time,
    input.submission_window_mins,
    input.qp_drive_file_id,
    JSON.stringify(input.qp_structure),
    input.examiner_id,
    JSON.stringify(input.assigned_student_ids),
    now,
  );
  return (await getExamById(id))!;
}

export async function markExamResultsReturned(examId: string): Promise<Exam> {
  if (isSupabaseConfigured()) {
    const { data, error } = await getSupabaseAdmin()
      .from('exams')
      .update({ results_returned: true })
      .eq('id', examId)
      .select('id, exam_code, institution_id, exam_name, exam_date, start_time, end_time, submission_window_mins, qp_drive_file_id, qp_structure, examiner_id, assigned_student_ids, results_returned, created_at')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to return results');
    return data as Exam;
  }

  getSqlite().prepare(`UPDATE exams SET results_returned = 1 WHERE id = ?`).run(examId);
  return (await getExamById(examId))!;
}

// --- Submissions & Proctoring ---

const SUPABASE_SUBMISSION_COLS =
  'id, exam_id, student_id, status, started_at, submitted_at, exited_at, tab_switch_count, proctor_logs, answer_sheet_file_id, checked_sheet_file_id, question_marks, question_remarks, total_marks, is_checked';
const SUPABASE_SUBMISSION_FALLBACK_COLS =
  'id, exam_id, student_id, status, started_at, submitted_at, exited_at, tab_switch_count, proctor_logs, answer_sheet_file_id, checked_sheet_file_id, question_marks, total_marks, is_checked';

export async function listSubmissionsForExam(examId: string): Promise<Submission[]> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const exam = await getExamById(examId);
    if (!exam) throw new Error('Exam not found');

    let subRes = await sb.from('submissions').select(SUPABASE_SUBMISSION_COLS).eq('exam_id', examId);
    let subRows: Array<Record<string, unknown>> = (subRes.data || []) as Array<Record<string, unknown>>;
    if (subRes.error && isMissingColumnError(subRes.error.message)) {
      const fbRes = await sb
        .from('submissions')
        .select(SUPABASE_SUBMISSION_FALLBACK_COLS)
        .eq('exam_id', examId);
      subRows = (fbRes.data || []) as Array<Record<string, unknown>>;
    }
    const subs = subRows;

    const { data: students } = await sb
      .from('profiles')
      .select('id, full_name, candidate_or_staff_id, class_name')
      .in('id', exam.assigned_student_ids.length > 0 ? exam.assigned_student_ids : ['00000000-0000-0000-0000-000000000000']);

    const subByStudent = new Map(subs.map((s) => [String(s.student_id), s as unknown as Record<string, unknown>]));
    const studentMap = new Map((students || []).map((st) => [String(st.id), st]));

    const closeMs = Date.parse(exam.end_time) + (exam.submission_window_mins || 5) * 60_000;
    const isPastClose = Date.now() > closeMs;

    return exam.assigned_student_ids.map((sid) => {
      const st = studentMap.get(sid);
      const sub = subByStudent.get(sid);
      if (sub) {
        const mapped = mapSupabaseSubmission(sub);
        const computedStatus: SubmissionStatus =
          isPastClose && mapped.status !== 'submitted' && !mapped.answer_sheet_file_id
            ? 'unattempted'
            : mapped.status;
        return {
          ...mapped,
          status: computedStatus,
          student_name: st?.full_name ? String(st.full_name) : 'Assigned Student',
          candidate_id: st?.candidate_or_staff_id ? String(st.candidate_or_staff_id) : undefined,
          class_name: st?.class_name ? String(st.class_name) : undefined,
        };
      }
      return {
        id: `pending_${sid}`,
        exam_id: examId,
        student_id: sid,
        student_name: st?.full_name ? String(st.full_name) : 'Assigned Student',
        candidate_id: st?.candidate_or_staff_id ? String(st.candidate_or_staff_id) : undefined,
        class_name: st?.class_name ? String(st.class_name) : undefined,
        status: isPastClose ? 'unattempted' : 'not_started',
        started_at: null,
        submitted_at: null,
        exited_at: null,
        tab_switch_count: 0,
        proctor_logs: [],
        answer_sheet_file_id: null,
        checked_sheet_file_id: null,
        question_marks: {},
        question_remarks: {},
        total_marks: null,
        is_checked: false,
      };
    });
  }

  const db = getSqlite();
  const exam = await getExamById(examId);
  if (!exam) throw new Error('Exam not found');

  const subRows = db
    .prepare(
      `SELECT s.id, s.exam_id, s.student_id, p.full_name AS student_name, p.candidate_or_staff_id AS candidate_id, p.class_name,
              s.status, s.started_at, s.submitted_at, s.exited_at, s.tab_switch_count, s.proctor_logs,
              s.answer_sheet_file_id, s.checked_sheet_file_id, s.question_marks, s.question_remarks, s.evaluator_name, s.checked_at, s.total_marks, s.is_checked
       FROM submissions s
       LEFT JOIN profiles p ON p.id = s.student_id
       WHERE s.exam_id = ?`,
    )
    .all(examId) as Array<Record<string, unknown>>;

  const subByStudent = new Map<string, Submission>();
  for (const r of subRows) {
    const mapped = mapSqliteSubmission(r);
    subByStudent.set(mapped.student_id, mapped);
  }

  const closeMs = Date.parse(exam.end_time) + (exam.submission_window_mins || 5) * 60_000;
  const isPastClose = Date.now() > closeMs;

  const result: Submission[] = [];
  for (const sid of exam.assigned_student_ids) {
    const existing = subByStudent.get(sid);
    if (existing) {
      if (isPastClose && existing.status !== 'submitted' && !existing.answer_sheet_file_id) {
        existing.status = 'unattempted';
      }
      result.push(existing);
    } else {
      const st = db
        .prepare(`SELECT full_name, candidate_or_staff_id, class_name FROM profiles WHERE id = ?`)
        .get(sid) as { full_name: string; candidate_or_staff_id: string | null; class_name: string | null } | undefined;

      result.push({
        id: `pending_${sid}`,
        exam_id: examId,
        student_id: sid,
        student_name: st?.full_name || 'Assigned Student',
        candidate_id: st?.candidate_or_staff_id || undefined,
        class_name: st?.class_name || undefined,
        status: isPastClose ? 'unattempted' : 'not_started',
        started_at: null,
        submitted_at: null,
        exited_at: null,
        tab_switch_count: 0,
        proctor_logs: [],
        answer_sheet_file_id: null,
        checked_sheet_file_id: null,
        question_marks: {},
        question_remarks: {},
        total_marks: null,
        is_checked: false,
      });
    }
  }
  return result;
}

export async function getOrCreateSubmission(examId: string, studentId: string): Promise<Submission> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let existingRes = await sb
      .from('submissions')
      .select(SUPABASE_SUBMISSION_COLS)
      .eq('exam_id', examId)
      .eq('student_id', studentId)
      .maybeSingle();

    if (existingRes.error && isMissingColumnError(existingRes.error.message)) {
      existingRes = await sb
        .from('submissions')
        .select(SUPABASE_SUBMISSION_FALLBACK_COLS)
        .eq('exam_id', examId)
        .eq('student_id', studentId)
        .maybeSingle();
    }

    if (existingRes.data) {
      return mapSupabaseSubmission(existingRes.data as unknown as Record<string, unknown>);
    }

    let insertRes = await sb
      .from('submissions')
      .insert({ exam_id: examId, student_id: studentId, status: 'not_started' })
      .select(SUPABASE_SUBMISSION_COLS)
      .single();
    if (insertRes.error && isMissingColumnError(insertRes.error.message)) {
      insertRes = await sb
        .from('submissions')
        .insert({ exam_id: examId, student_id: studentId, status: 'not_started' })
        .select(SUPABASE_SUBMISSION_FALLBACK_COLS)
        .single();
    }
    if (insertRes.error || !insertRes.data) {
      throw new Error(insertRes.error?.message || 'Failed to init submission');
    }
    return mapSupabaseSubmission(insertRes.data as unknown as Record<string, unknown>);
  }

  const db = getSqlite();
  const row = db
    .prepare(
      `SELECT id, exam_id, student_id, status, started_at, submitted_at, exited_at, tab_switch_count, proctor_logs, answer_sheet_file_id, checked_sheet_file_id, question_marks, question_remarks, evaluator_name, checked_at, total_marks, is_checked
       FROM submissions WHERE exam_id = ? AND student_id = ?`,
    )
    .get(examId, studentId) as Record<string, unknown> | undefined;

  if (row) return mapSqliteSubmission(row);

  const id = crypto.randomUUID();
  db.prepare(`INSERT INTO submissions (id, exam_id, student_id, status) VALUES (?, ?, ?, 'not_started')`).run(
    id,
    examId,
    studentId,
  );
  const created = db
    .prepare(
      `SELECT id, exam_id, student_id, status, started_at, submitted_at, exited_at, tab_switch_count, proctor_logs, answer_sheet_file_id, checked_sheet_file_id, question_marks, question_remarks, evaluator_name, checked_at, total_marks, is_checked
       FROM submissions WHERE id = ?`,
    )
    .get(id) as Record<string, unknown>;
  return mapSqliteSubmission(created);
}

export async function listStudentSubmissions(studentId: string): Promise<Submission[]> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const res = await sb
      .from('submissions')
      .select(SUPABASE_SUBMISSION_COLS)
      .eq('student_id', studentId);
    let rows: Array<Record<string, unknown>> = (res.data || []) as Array<Record<string, unknown>>;
    let queryErr = res.error;
    if (queryErr && isMissingColumnError(queryErr.message)) {
      const fbRes = await sb
        .from('submissions')
        .select(SUPABASE_SUBMISSION_FALLBACK_COLS)
        .eq('student_id', studentId);
      rows = (fbRes.data || []) as Array<Record<string, unknown>>;
      queryErr = fbRes.error;
    }
    if (queryErr) throw new Error(queryErr.message);
    return rows.map((row) => mapSupabaseSubmission(row));
  }

  const rows = getSqlite()
    .prepare(
      `SELECT id, exam_id, student_id, status, started_at, submitted_at, exited_at, tab_switch_count, proctor_logs, answer_sheet_file_id, checked_sheet_file_id, question_marks, question_remarks, evaluator_name, checked_at, total_marks, is_checked
       FROM submissions WHERE student_id = ?`,
    )
    .all(studentId) as Array<Record<string, unknown>>;

  return rows.map(mapSqliteSubmission);
}

export async function appendProctorEvents(
  examId: string,
  studentId: string,
  events: ProctorLogEvent[],
  statusUpdate?: SubmissionStatus,
): Promise<Submission> {
  const sub = await getOrCreateSubmission(examId, studentId);
  const nextLogs = [...sub.proctor_logs, ...events].slice(-500);
  const tabIncrement = events.filter((e) => e.type === 'tab_switch' || e.type === 'window_blur').length;
  const nextTabCount = sub.tab_switch_count + tabIncrement;
  const startedAt =
    sub.started_at || events.find((e) => e.type === 'started_paper' || e.type === 'entered_room')?.timestamp || null;
  const exitedAt = events.find((e) => e.type === 'exited_room')?.timestamp || sub.exited_at;
  const nextStatus = statusUpdate || (sub.status === 'not_started' ? 'in_progress' : sub.status);

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data: rawRow } = await sb
      .from('submissions')
      .select('proctor_logs')
      .eq('id', sub.id)
      .maybeSingle();
    const preservedRtc = extractLiveRtcEntries(rawRow?.proctor_logs, Date.now());
    const preservedWarnings = extractWarningEntries(rawRow?.proctor_logs);
    const mergedLogs = [...nextLogs, ...preservedRtc, ...preservedWarnings];
    let updRes = await sb
      .from('submissions')
      .update({
        status: nextStatus,
        started_at: startedAt,
        exited_at: exitedAt,
        tab_switch_count: nextTabCount,
        proctor_logs: mergedLogs,
      })
      .eq('id', sub.id)
      .select(SUPABASE_SUBMISSION_COLS)
      .single();
    if (updRes.error && isMissingColumnError(updRes.error.message)) {
      updRes = await sb
        .from('submissions')
        .update({
          status: nextStatus,
          started_at: startedAt,
          exited_at: exitedAt,
          tab_switch_count: nextTabCount,
          proctor_logs: mergedLogs,
        })
        .eq('id', sub.id)
        .select(SUPABASE_SUBMISSION_FALLBACK_COLS)
        .single();
    }
    if (updRes.error || !updRes.data) throw new Error(updRes.error?.message || 'Failed to update proctor telemetry');
    return {
      ...mapSupabaseSubmission(updRes.data as unknown as Record<string, unknown>),
      proctor_logs: nextLogs,
    };
  }

  getSqlite()
    .prepare(
      `UPDATE submissions SET status = ?, started_at = ?, exited_at = ?, tab_switch_count = ?, proctor_logs = ? WHERE id = ?`,
    )
    .run(nextStatus, startedAt, exitedAt, nextTabCount, JSON.stringify(nextLogs), sub.id);

  return {
    ...sub,
    status: nextStatus,
    started_at: startedAt,
    exited_at: exitedAt,
    tab_switch_count: nextTabCount,
    proctor_logs: nextLogs,
  };
}

export async function saveStudentAnswerSubmission(
  examId: string,
  studentId: string,
  answerSheetFileId: string,
): Promise<Submission> {
  const sub = await getOrCreateSubmission(examId, studentId);
  const now = new Date().toISOString();
  const nextLogs: ProctorLogEvent[] = [
    ...sub.proctor_logs,
    { type: 'submitted', timestamp: now, detail: `File ${answerSheetFileId}` },
  ];

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data: rawRow } = await sb
      .from('submissions')
      .select('proctor_logs')
      .eq('id', sub.id)
      .maybeSingle();
    const preservedRtc = extractLiveRtcEntries(rawRow?.proctor_logs, Date.now());
    const preservedWarnings = extractWarningEntries(rawRow?.proctor_logs);
    const mergedLogs = [...nextLogs, ...preservedRtc, ...preservedWarnings];
    let updRes = await sb
      .from('submissions')
      .update({
        status: 'submitted',
        submitted_at: now,
        answer_sheet_file_id: answerSheetFileId,
        proctor_logs: mergedLogs,
      })
      .eq('id', sub.id)
      .select(SUPABASE_SUBMISSION_COLS)
      .single();
    if (updRes.error && isMissingColumnError(updRes.error.message)) {
      updRes = await sb
        .from('submissions')
        .update({
          status: 'submitted',
          submitted_at: now,
          answer_sheet_file_id: answerSheetFileId,
          proctor_logs: mergedLogs,
        })
        .eq('id', sub.id)
        .select(SUPABASE_SUBMISSION_FALLBACK_COLS)
        .single();
    }
    if (updRes.error || !updRes.data) throw new Error(updRes.error?.message || 'Failed to attach submission');
    return {
      ...mapSupabaseSubmission(updRes.data as unknown as Record<string, unknown>),
      proctor_logs: nextLogs,
    };
  }

  getSqlite()
    .prepare(
      `UPDATE submissions SET status = 'submitted', submitted_at = ?, answer_sheet_file_id = ?, proctor_logs = ? WHERE id = ?`,
    )
    .run(now, answerSheetFileId, JSON.stringify(nextLogs), sub.id);

  return {
    ...sub,
    status: 'submitted',
    submitted_at: now,
    answer_sheet_file_id: answerSheetFileId,
    proctor_logs: nextLogs,
  };
}

export async function saveCheckedEvaluation(input: {
  examId: string;
  studentId: string;
  checkedSheetFileId: string;
  questionMarks: Record<string, number>;
  questionRemarks?: Record<string, string>;
  evaluatorName?: string;
  totalMarks: number;
}): Promise<Submission> {
  const sub = await getOrCreateSubmission(input.examId, input.studentId);
  const checkedAt = new Date().toISOString();
  const cleanRemarks: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.questionRemarks || {})) {
    if (typeof v === 'string' && v.trim()) {
      cleanRemarks[k] = v.trim();
    }
  }

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const enrichedMarks: Record<string, unknown> = {
      ...input.questionMarks,
      ...(Object.keys(cleanRemarks).length > 0 ? { __remarks: cleanRemarks } : {}),
      ...(input.evaluatorName ? { __evaluator: input.evaluatorName } : {}),
      __checked_at: checkedAt,
    };

    const res = await sb
      .from('submissions')
      .update({
        checked_sheet_file_id: input.checkedSheetFileId,
        question_marks: input.questionMarks,
        question_remarks: cleanRemarks,
        total_marks: input.totalMarks,
        is_checked: true,
      })
      .eq('id', sub.id)
      .select(SUPABASE_SUBMISSION_COLS)
      .single();

    if (res.error && isMissingColumnError(res.error.message)) {
      const fb = await sb
        .from('submissions')
        .update({
          checked_sheet_file_id: input.checkedSheetFileId,
          question_marks: enrichedMarks,
          total_marks: input.totalMarks,
          is_checked: true,
        })
        .eq('id', sub.id)
        .select(SUPABASE_SUBMISSION_FALLBACK_COLS)
        .single();
      if (fb.error || !fb.data) throw new Error(fb.error?.message || 'Failed to save checked paper');
      return mapSupabaseSubmission(fb.data as unknown as Record<string, unknown>);
    }

    if (res.error || !res.data) throw new Error(res.error?.message || 'Failed to save checked paper');
    const mapped = mapSupabaseSubmission(res.data as unknown as Record<string, unknown>);
    return {
      ...mapped,
      evaluator_name: input.evaluatorName || mapped.evaluator_name,
      checked_at: checkedAt,
    };
  }

  getSqlite()
    .prepare(
      `UPDATE submissions
       SET checked_sheet_file_id = ?, question_marks = ?, question_remarks = ?, evaluator_name = ?, checked_at = ?, total_marks = ?, is_checked = 1
       WHERE id = ?`,
    )
    .run(
      input.checkedSheetFileId,
      JSON.stringify(input.questionMarks),
      JSON.stringify(cleanRemarks),
      input.evaluatorName || null,
      checkedAt,
      input.totalMarks,
      sub.id,
    );

  return {
    ...sub,
    checked_sheet_file_id: input.checkedSheetFileId,
    question_marks: input.questionMarks,
    question_remarks: cleanRemarks,
    evaluator_name: input.evaluatorName,
    checked_at: checkedAt,
    total_marks: input.totalMarks,
    is_checked: true,
  };
}

// --- Doubts Chat (with image & file attachment support + zero-migration fallback) ---

const DOUBT_ATT_PREFIX = '__ec_att__:';

function encodeDoubtAttachmentFallback(input: {
  message_type: DoubtMessageType;
  content: string;
  file_id?: string | null;
  file_name?: string | null;
  mime_type?: string | null;
  file_size?: number | null;
  file_url?: string | null;
}): string {
  return (
    DOUBT_ATT_PREFIX +
    JSON.stringify({
      t: input.message_type,
      c: input.content,
      fid: input.file_id ?? null,
      fn: input.file_name ?? null,
      mt: input.mime_type ?? null,
      fs: input.file_size ?? null,
      fu: input.file_url ?? null,
    })
  );
}

function decodeDoubtRow(row: Record<string, unknown>): DoubtMessage {
  const rawContent = String(row.content ?? '');
  let messageType = String(row.message_type) as DoubtMessageType;
  let content = rawContent;
  let fileId = row.file_id ? String(row.file_id) : null;
  let fileName = row.file_name ? String(row.file_name) : null;
  let mimeType = row.mime_type ? String(row.mime_type) : null;
  let fileSize = row.file_size !== null && row.file_size !== undefined ? Number(row.file_size) : null;
  let fileUrl = row.file_url ? String(row.file_url) : null;

  if (rawContent.startsWith(DOUBT_ATT_PREFIX)) {
    try {
      const parsed = JSON.parse(rawContent.slice(DOUBT_ATT_PREFIX.length)) as {
        t?: DoubtMessageType;
        c?: string;
        fid?: string | null;
        fn?: string | null;
        mt?: string | null;
        fs?: number | null;
        fu?: string | null;
      };
      if (parsed.t) messageType = parsed.t;
      if (typeof parsed.c === 'string') content = parsed.c;
      if (parsed.fid) fileId = parsed.fid;
      if (parsed.fn) fileName = parsed.fn;
      if (parsed.mt) mimeType = parsed.mt;
      if (typeof parsed.fs === 'number') fileSize = parsed.fs;
      if (parsed.fu) fileUrl = parsed.fu;
    } catch {
      // ignore malformed fallback payload
    }
  }

  return {
    id: String(row.id),
    exam_id: String(row.exam_id),
    student_id: String(row.student_id),
    sender_id: String(row.sender_id),
    sender_name: row.sender_name ? String(row.sender_name) : undefined,
    sender_role: row.sender_role ? (String(row.sender_role) as UserRole) : undefined,
    message_type: messageType,
    content,
    file_id: fileId,
    file_name: fileName,
    mime_type: mimeType,
    file_size: fileSize,
    file_url: fileUrl,
    created_at: String(row.created_at),
  };
}

const SUPABASE_DOUBT_COLS =
  'id, exam_id, student_id, sender_id, message_type, content, file_id, file_name, mime_type, file_size, file_url, created_at';
const SUPABASE_DOUBT_FALLBACK_COLS = 'id, exam_id, student_id, sender_id, message_type, content, created_at';

export async function listDoubts(examId: string, studentId?: string): Promise<DoubtMessage[]> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let q = sb
      .from('doubts')
      .select(SUPABASE_DOUBT_COLS)
      .eq('exam_id', examId)
      .order('created_at', { ascending: true });
    if (studentId) q = q.eq('student_id', studentId);

    const res = await q;
    let rows: Array<Record<string, unknown>> = (res.data || []) as Array<Record<string, unknown>>;
    let queryErr = res.error;
    if (queryErr && isMissingColumnError(queryErr.message)) {
      let fq = sb
        .from('doubts')
        .select(SUPABASE_DOUBT_FALLBACK_COLS)
        .eq('exam_id', examId)
        .order('created_at', { ascending: true });
      if (studentId) fq = fq.eq('student_id', studentId);
      const fbRes = await fq;
      rows = (fbRes.data || []) as Array<Record<string, unknown>>;
      queryErr = fbRes.error;
    }
    if (queryErr) throw new Error(queryErr.message);
    return rows.map((r) => decodeDoubtRow(r));
  }

  const db = getSqlite();
  const rows = (studentId
    ? db
        .prepare(
          `SELECT d.id, d.exam_id, d.student_id, d.sender_id, p.full_name AS sender_name, p.role AS sender_role,
                  d.message_type, d.content, d.file_id, d.file_name, d.mime_type, d.file_size, d.file_url, d.created_at
           FROM doubts d
           LEFT JOIN profiles p ON p.id = d.sender_id
           WHERE d.exam_id = ? AND d.student_id = ?
           ORDER BY d.created_at ASC`,
        )
        .all(examId, studentId)
    : db
        .prepare(
          `SELECT d.id, d.exam_id, d.student_id, d.sender_id, p.full_name AS sender_name, p.role AS sender_role,
                  d.message_type, d.content, d.file_id, d.file_name, d.mime_type, d.file_size, d.file_url, d.created_at
           FROM doubts d
           LEFT JOIN profiles p ON p.id = d.sender_id
           WHERE d.exam_id = ?
           ORDER BY d.created_at ASC`,
        )
        .all(examId)) as Array<Record<string, unknown>>;

  return rows.map(decodeDoubtRow);
}

export async function createDoubtMessage(input: {
  exam_id: string;
  student_id: string;
  sender_id: string;
  sender_name?: string;
  sender_role?: UserRole;
  message_type: DoubtMessageType;
  content: string;
  file_id?: string | null;
  file_name?: string | null;
  mime_type?: string | null;
  file_size?: number | null;
  file_url?: string | null;
}): Promise<DoubtMessage> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const res = await sb
      .from('doubts')
      .insert({
        exam_id: input.exam_id,
        student_id: input.student_id,
        sender_id: input.sender_id,
        message_type: input.message_type,
        content: input.content,
        file_id: input.file_id ?? null,
        file_name: input.file_name ?? null,
        mime_type: input.mime_type ?? null,
        file_size: input.file_size ?? null,
        file_url: input.file_url ?? null,
      })
      .select(SUPABASE_DOUBT_COLS)
      .single();

    if (
      res.error &&
      (isMissingColumnError(res.error.message) ||
        res.error.message.toLowerCase().includes('doubts_message_type_check') ||
        res.error.message.toLowerCase().includes('check constraint'))
    ) {
      const encoded =
        input.message_type === 'image' || input.message_type === 'file'
          ? encodeDoubtAttachmentFallback(input)
          : input.content;
      const fb = await sb
        .from('doubts')
        .insert({
          exam_id: input.exam_id,
          student_id: input.student_id,
          sender_id: input.sender_id,
          message_type: input.message_type === 'image' || input.message_type === 'file' ? 'text' : input.message_type,
          content: encoded,
        })
        .select(SUPABASE_DOUBT_FALLBACK_COLS)
        .single();
      if (fb.error || !fb.data) throw new Error(fb.error?.message || 'Failed to save doubt');
      return {
        ...decodeDoubtRow(fb.data as unknown as Record<string, unknown>),
        sender_name: input.sender_name,
        sender_role: input.sender_role,
      };
    }

    if (res.error || !res.data) throw new Error(res.error?.message || 'Failed to save doubt');
    return {
      ...decodeDoubtRow(res.data as unknown as Record<string, unknown>),
      sender_name: input.sender_name,
      sender_role: input.sender_role,
    };
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  getSqlite()
    .prepare(
      `INSERT INTO doubts (id, exam_id, student_id, sender_id, message_type, content, file_id, file_name, mime_type, file_size, file_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.exam_id,
      input.student_id,
      input.sender_id,
      input.message_type,
      input.content,
      input.file_id ?? null,
      input.file_name ?? null,
      input.mime_type ?? null,
      input.file_size ?? null,
      input.file_url ?? null,
      now,
    );

  return {
    id,
    exam_id: input.exam_id,
    student_id: input.student_id,
    sender_id: input.sender_id,
    sender_name: input.sender_name,
    sender_role: input.sender_role,
    message_type: input.message_type,
    content: input.content,
    file_id: input.file_id ?? null,
    file_name: input.file_name ?? null,
    mime_type: input.mime_type ?? null,
    file_size: input.file_size ?? null,
    file_url: input.file_url ?? null,
    created_at: now,
  };
}

// --- Real-Time Proctoring Warnings ---

let warningsTableFallbackUntil = 0;

function isWarningsTableMissing(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    Boolean(err.message?.includes('proctor_warnings'))
  );
}

function mapWarningRecord(row: Record<string, unknown>): ProctorWarning {
  return {
    id: String(row.id),
    exam_id: String(row.exam_id),
    student_id: String(row.student_id),
    teacher_id: row.teacher_id ? String(row.teacher_id) : null,
    teacher_name: row.teacher_name ? String(row.teacher_name) : null,
    message: String(row.message),
    severity: row.severity === 'strict' ? 'strict' : 'info',
    sent_at: String(row.sent_at),
    acknowledged_at: row.acknowledged_at ? String(row.acknowledged_at) : null,
  };
}

export async function listProctorWarnings(examId: string, studentId?: string): Promise<ProctorWarning[]> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (Date.now() > warningsTableFallbackUntil) {
      let q = sb
        .from('proctor_warnings')
        .select('id, exam_id, student_id, teacher_id, teacher_name, message, severity, sent_at, acknowledged_at')
        .eq('exam_id', examId)
        .order('sent_at', { ascending: false });
      if (studentId) q = q.eq('student_id', studentId);

      const { data, error } = await q;
      if (!error) {
        return (data || []).map((r) => mapWarningRecord(r as unknown as Record<string, unknown>));
      }
      if (!isWarningsTableMissing(error)) {
        throw new Error(error.message);
      }
      warningsTableFallbackUntil = Date.now() + 300_000;
    }

    // Zero-migration fallback in submissions.proctor_logs
    let q = sb.from('submissions').select('student_id, proctor_logs').eq('exam_id', examId);
    if (studentId) q = q.eq('student_id', studentId);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    const warnings: ProctorWarning[] = [];
    for (const row of data || []) {
      const entries = extractWarningEntries(row.proctor_logs);
      for (const e of entries) {
        warnings.push({
          id: String(e.id),
          exam_id: examId,
          student_id: String(row.student_id),
          teacher_id: e.teacher_id ? String(e.teacher_id) : null,
          teacher_name: e.teacher_name ? String(e.teacher_name) : null,
          message: String(e.message || ''),
          severity: e.severity === 'strict' ? 'strict' : 'info',
          sent_at: String(e.sent_at || new Date().toISOString()),
          acknowledged_at: e.acknowledged_at ? String(e.acknowledged_at) : null,
        });
      }
    }
    warnings.sort((a, b) => Date.parse(b.sent_at) - Date.parse(a.sent_at));
    return warnings;
  }

  const db = getSqlite();
  const rows = (studentId
    ? db
        .prepare(
          `SELECT id, exam_id, student_id, teacher_id, teacher_name, message, severity, sent_at, acknowledged_at
           FROM proctor_warnings
           WHERE exam_id = ? AND student_id = ?
           ORDER BY sent_at DESC`,
        )
        .all(examId, studentId)
    : db
        .prepare(
          `SELECT id, exam_id, student_id, teacher_id, teacher_name, message, severity, sent_at, acknowledged_at
           FROM proctor_warnings
           WHERE exam_id = ?
           ORDER BY sent_at DESC`,
        )
        .all(examId)) as Array<Record<string, unknown>>;
  return rows.map(mapWarningRecord);
}

export async function createProctorWarning(input: {
  examId: string;
  studentId: string;
  teacherId: string;
  teacherName: string;
  message: string;
  severity: ProctorWarningSeverity;
}): Promise<ProctorWarning> {
  const id = crypto.randomUUID();
  const sentAt = new Date().toISOString();
  const cleanMsg = input.message.trim();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (Date.now() > warningsTableFallbackUntil) {
      const { data, error } = await sb
        .from('proctor_warnings')
        .insert({
          id,
          exam_id: input.examId,
          student_id: input.studentId,
          teacher_id: input.teacherId,
          teacher_name: input.teacherName,
          message: cleanMsg,
          severity: input.severity,
          sent_at: sentAt,
        })
        .select('id, exam_id, student_id, teacher_id, teacher_name, message, severity, sent_at, acknowledged_at')
        .single();
      if (!error && data) {
        return mapWarningRecord(data as unknown as Record<string, unknown>);
      }
      if (!isWarningsTableMissing(error)) {
        throw new Error(error?.message || 'Failed to save warning');
      }
      warningsTableFallbackUntil = Date.now() + 300_000;
    }

    // Zero-migration fallback inside submissions.proctor_logs
    const sub = await getOrCreateSubmission(input.examId, input.studentId);
    const { data: rawRow } = await sb.from('submissions').select('proctor_logs').eq('id', sub.id).maybeSingle();
    const realLogs = sanitizeProctorLogs(rawRow?.proctor_logs);
    const liveRtc = extractLiveRtcEntries(rawRow?.proctor_logs, Date.now());
    const existingWarnings = extractWarningEntries(rawRow?.proctor_logs);
    const entry = {
      type: '__rtc_warning',
      id,
      exam_id: input.examId,
      student_id: input.studentId,
      teacher_id: input.teacherId,
      teacher_name: input.teacherName,
      message: cleanMsg,
      severity: input.severity,
      sent_at: sentAt,
      acknowledged_at: null,
    };
    const { error: updErr } = await sb
      .from('submissions')
      .update({ proctor_logs: [...realLogs, ...liveRtc, ...existingWarnings.slice(-40), entry] })
      .eq('id', sub.id);
    if (updErr) throw new Error(updErr.message);
    return {
      id,
      exam_id: input.examId,
      student_id: input.studentId,
      teacher_id: input.teacherId,
      teacher_name: input.teacherName,
      message: cleanMsg,
      severity: input.severity,
      sent_at: sentAt,
      acknowledged_at: null,
    };
  }

  getSqlite()
    .prepare(
      `INSERT INTO proctor_warnings (id, exam_id, student_id, teacher_id, teacher_name, message, severity, sent_at, acknowledged_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    )
    .run(id, input.examId, input.studentId, input.teacherId, input.teacherName, cleanMsg, input.severity, sentAt);

  return {
    id,
    exam_id: input.examId,
    student_id: input.studentId,
    teacher_id: input.teacherId,
    teacher_name: input.teacherName,
    message: cleanMsg,
    severity: input.severity,
    sent_at: sentAt,
    acknowledged_at: null,
  };
}

export async function acknowledgeProctorWarning(input: {
  examId: string;
  studentId: string;
  warningId: string;
}): Promise<ProctorWarning | null> {
  const ackAt = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (Date.now() > warningsTableFallbackUntil) {
      const { data, error } = await sb
        .from('proctor_warnings')
        .update({ acknowledged_at: ackAt })
        .eq('id', input.warningId)
        .eq('exam_id', input.examId)
        .eq('student_id', input.studentId)
        .select('id, exam_id, student_id, teacher_id, teacher_name, message, severity, sent_at, acknowledged_at')
        .maybeSingle();
      if (!error) {
        return data ? mapWarningRecord(data as unknown as Record<string, unknown>) : null;
      }
      if (!isWarningsTableMissing(error)) {
        throw new Error(error.message);
      }
      warningsTableFallbackUntil = Date.now() + 300_000;
    }

    const sub = await getOrCreateSubmission(input.examId, input.studentId);
    const { data: rawRow } = await sb.from('submissions').select('proctor_logs').eq('id', sub.id).maybeSingle();
    const realLogs = sanitizeProctorLogs(rawRow?.proctor_logs);
    const liveRtc = extractLiveRtcEntries(rawRow?.proctor_logs, Date.now());
    const warnings = extractWarningEntries(rawRow?.proctor_logs);
    let updatedItem: ProctorWarning | null = null;
    const nextWarnings = warnings.map((w) => {
      if (String(w.id) === input.warningId) {
        const next = { ...w, acknowledged_at: w.acknowledged_at || ackAt };
        updatedItem = mapWarningRecord(next);
        return next;
      }
      return w;
    });
    if (updatedItem) {
      await sb
        .from('submissions')
        .update({ proctor_logs: [...realLogs, ...liveRtc, ...nextWarnings] })
        .eq('id', sub.id);
    }
    return updatedItem;
  }

  const db = getSqlite();
  db.prepare(
    `UPDATE proctor_warnings SET acknowledged_at = COALESCE(acknowledged_at, ?)
     WHERE id = ? AND exam_id = ? AND student_id = ?`,
  ).run(ackAt, input.warningId, input.examId, input.studentId);

  const row = db
    .prepare(
      `SELECT id, exam_id, student_id, teacher_id, teacher_name, message, severity, sent_at, acknowledged_at
       FROM proctor_warnings WHERE id = ?`,
    )
    .get(input.warningId) as Record<string, unknown> | undefined;
  return row ? mapWarningRecord(row) : null;
}

// --- Serverless WebRTC Signaling Relay ---

export interface StoredWebRtcSignal {
  id: string;
  ts: number;
  examId: string;
  studentId: string;
  fromUserId: string;
  targetUserId: string | null;
  signalType: 'webrtc:signal' | 'webrtc:student_ready';
  payload: Record<string, unknown>;
}

let webrtcTableFallbackUntil = 0;

function isWebRtcTableMissing(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    Boolean(err.message?.includes('webrtc_signals'))
  );
}

export async function pushWebRtcSignal(input: {
  examId: string;
  studentId: string;
  fromUserId: string;
  targetUserId: string | null;
  signalType: 'webrtc:signal' | 'webrtc:student_ready';
  payload: Record<string, unknown>;
}): Promise<{ id: string; ts: number }> {
  const id = crypto.randomUUID();
  const nowMs = Date.now();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (Date.now() > webrtcTableFallbackUntil) {
      const cutoffIso = new Date(nowMs - 90_000).toISOString();
      const { error } = await sb.from('webrtc_signals').insert({
        id,
        exam_id: input.examId,
        student_id: input.studentId,
        from_user_id: input.fromUserId,
        target_user_id: input.targetUserId,
        signal_type: input.signalType,
        payload: { ...input.payload, ts: nowMs },
      });
      if (!error) {
        // Best-effort prune of expired signals
        void sb.from('webrtc_signals').delete().lt('created_at', cutoffIso);
        return { id, ts: nowMs };
      }
      if (!isWebRtcTableMissing(error)) {
        throw new Error(error.message);
      }
      webrtcTableFallbackUntil = Date.now() + 300_000;
    }

    // Zero-migration fallback inside submissions.proctor_logs (stripped before returning Submission objects)
    const sub = await getOrCreateSubmission(input.examId, input.studentId);
    const { data: rawRow } = await sb
      .from('submissions')
      .select('proctor_logs')
      .eq('id', sub.id)
      .maybeSingle();
    const realLogs = sanitizeProctorLogs(rawRow?.proctor_logs);
    const liveRtc = extractLiveRtcEntries(rawRow?.proctor_logs, nowMs);
    const entry = {
      type: '__rtc_signal',
      id,
      ts: nowMs,
      fromUserId: input.fromUserId,
      targetUserId: input.targetUserId,
      studentId: input.studentId,
      signalType: input.signalType,
      payload: input.payload,
    };
    const nextMerged = [...realLogs, ...liveRtc.slice(-30), entry];
    const { error: updErr } = await sb
      .from('submissions')
      .update({ proctor_logs: nextMerged })
      .eq('id', sub.id);
    if (updErr) throw new Error(updErr.message);
    return { id, ts: nowMs };
  }

  const db = getSqlite();
  db.prepare(`DELETE FROM webrtc_signals WHERE created_ms < ?`).run(nowMs - 90_000);
  db.prepare(
    `INSERT INTO webrtc_signals (id, exam_id, student_id, from_user_id, target_user_id, signal_type, payload, created_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.examId,
    input.studentId,
    input.fromUserId,
    input.targetUserId,
    input.signalType,
    JSON.stringify(input.payload),
    nowMs,
  );
  return { id, ts: nowMs };
}

export async function pollWebRtcSignals(input: {
  examId: string;
  receiverUserId: string;
  receiverRole: UserRole;
  studentId?: string;
  sinceMs: number;
}): Promise<StoredWebRtcSignal[]> {
  const nowMs = Date.now();
  const minTs = Math.max(input.sinceMs, nowMs - 90_000);

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (Date.now() > webrtcTableFallbackUntil) {
      let q = sb
        .from('webrtc_signals')
        .select('id, exam_id, student_id, from_user_id, target_user_id, signal_type, payload, created_at')
        .eq('exam_id', input.examId)
        .gte('created_at', new Date(minTs).toISOString())
        .order('created_at', { ascending: true });
      if (input.studentId) {
        q = q.eq('student_id', input.studentId);
      }
      const { data, error } = await q;
      if (!error) {
        const out: StoredWebRtcSignal[] = [];
        for (const row of data || []) {
          const payloadObj = parseJsonSafe<Record<string, unknown>>(row.payload, {});
          const ts = typeof payloadObj.ts === 'number' ? payloadObj.ts : Date.parse(String(row.created_at));
          if (ts <= input.sinceMs) continue;
          const sigType = String(row.signal_type) as 'webrtc:signal' | 'webrtc:student_ready';
          const targetId = row.target_user_id ? String(row.target_user_id) : null;
          const isForMe =
            targetId === input.receiverUserId ||
            (sigType === 'webrtc:student_ready' && (input.receiverRole === 'teacher' || input.receiverRole === 'admin'));
          if (!isForMe) continue;
          out.push({
            id: String(row.id),
            ts,
            examId: String(row.exam_id),
            studentId: String(row.student_id),
            fromUserId: String(row.from_user_id),
            targetUserId: targetId,
            signalType: sigType,
            payload: payloadObj,
          });
        }
        return out;
      }
      if (!isWebRtcTableMissing(error)) {
        throw new Error(error.message);
      }
      webrtcTableFallbackUntil = Date.now() + 300_000;
    }

    let q = sb
      .from('submissions')
      .select('student_id, proctor_logs')
      .eq('exam_id', input.examId);
    if (input.studentId) {
      q = q.eq('student_id', input.studentId);
    }
    const { data, error } = await q;
    if (error) throw new Error(error.message);

    const out: StoredWebRtcSignal[] = [];
    for (const row of data || []) {
      const rtcList = extractLiveRtcEntries(row.proctor_logs, nowMs);
      for (const entry of rtcList) {
        const ts = typeof entry.ts === 'number' ? entry.ts : 0;
        if (ts <= input.sinceMs) continue;
        const sigType = String(entry.signalType) as 'webrtc:signal' | 'webrtc:student_ready';
        const targetId = entry.targetUserId ? String(entry.targetUserId) : null;
        const isForMe =
          targetId === input.receiverUserId ||
          (sigType === 'webrtc:student_ready' && (input.receiverRole === 'teacher' || input.receiverRole === 'admin'));
        if (!isForMe) continue;
        out.push({
          id: String(entry.id || `${ts}_${Math.random()}`),
          ts,
          examId: input.examId,
          studentId: String(row.student_id),
          fromUserId: String(entry.fromUserId || ''),
          targetUserId: targetId,
          signalType: sigType,
          payload: (entry.payload as Record<string, unknown>) || {},
        });
      }
    }
    out.sort((a, b) => a.ts - b.ts);
    return out;
  }

  const db = getSqlite();
  const rows = (input.studentId
    ? db
        .prepare(
          `SELECT id, exam_id, student_id, from_user_id, target_user_id, signal_type, payload, created_ms
           FROM webrtc_signals WHERE exam_id = ? AND student_id = ? AND created_ms > ? ORDER BY created_ms ASC`,
        )
        .all(input.examId, input.studentId, minTs)
    : db
        .prepare(
          `SELECT id, exam_id, student_id, from_user_id, target_user_id, signal_type, payload, created_ms
           FROM webrtc_signals WHERE exam_id = ? AND created_ms > ? ORDER BY created_ms ASC`,
        )
        .all(input.examId, minTs)) as Array<Record<string, unknown>>;

  const out: StoredWebRtcSignal[] = [];
  for (const row of rows) {
    const sigType = String(row.signal_type) as 'webrtc:signal' | 'webrtc:student_ready';
    const targetId = row.target_user_id ? String(row.target_user_id) : null;
    const isForMe =
      targetId === input.receiverUserId ||
      (sigType === 'webrtc:student_ready' && (input.receiverRole === 'teacher' || input.receiverRole === 'admin'));
    if (!isForMe) continue;
    out.push({
      id: String(row.id),
      ts: Number(row.created_ms),
      examId: String(row.exam_id),
      studentId: String(row.student_id),
      fromUserId: String(row.from_user_id),
      targetUserId: targetId,
      signalType: sigType,
      payload: parseJsonSafe<Record<string, unknown>>(row.payload, {}),
    });
  }
  return out;
}
