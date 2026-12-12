import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { hashPassword, verifyPassword, generateSessionToken } from './auth.ts';
import { deleteFolderTree } from './storage.ts';
import {
  computeFlexibleAttemptDeadlines,
  resolveExamSchedule,
  resolveStudentExamWindow,
} from '../lib/examTiming.ts';
import type {
  AcademicStatus,
  AdminStats,
  BatchPromotionLog,
  BulkImportResultItem,
  BulkImportUserRowInput,
  ClassSubjectMapping,
  ClientPlatform,
  CutoffPolicy,
  DoubtMessage,
  DoubtMessageType,
  Exam,
  ExamDeletePreview,
  ExamGroup,
  ExamMode,
  ExamQuestionSet,
  ExamStatus,
  ExamStudentAssignment,
  Institution,
  InstitutionBranding,
  InstitutionClass,
  InstitutionDetails,
  InstitutionRegistryPayload,
  InstitutionSubject,
  InstitutionWithCounts,
  ProctorLogEvent,
  ProctorMode,
  ProctorRecordingChunk,
  ProctorWarning,
  ProctorWarningSeverity,
  QPQuestionPart,
  QPStructureMode,
  ScheduleMode,
  StudentGroup,
  Submission,
  SubmissionStatus,
  TeacherClassAssignment,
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

export function getSupabaseAdmin(): SupabaseClient {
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

export function getSqlite(): BetterSqlite3.Database {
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

    CREATE TABLE IF NOT EXISTS institution_classes (
      id TEXT PRIMARY KEY,
      institution_id TEXT NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      display_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(institution_id, name)
    );

    CREATE TABLE IF NOT EXISTS institution_subjects (
      id TEXT PRIMARY KEY,
      institution_id TEXT NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      code TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(institution_id, name)
    );

    CREATE TABLE IF NOT EXISTS class_subject_mappings (
      id TEXT PRIMARY KEY,
      institution_id TEXT NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
      class_id TEXT NOT NULL REFERENCES institution_classes(id) ON DELETE CASCADE,
      subject_id TEXT NOT NULL REFERENCES institution_subjects(id) ON DELETE CASCADE,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(class_id, subject_id)
    );

    CREATE TABLE IF NOT EXISTS batch_promotion_logs (
      id TEXT PRIMARY KEY,
      institution_id TEXT NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
      promoted_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      source_class TEXT NOT NULL,
      source_batch_year INTEGER,
      target_class TEXT NOT NULL,
      target_batch_year INTEGER,
      graduated_to_alumni INTEGER DEFAULT 0,
      promoted_count INTEGER NOT NULL DEFAULT 0,
      held_back_count INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      institution_id TEXT REFERENCES institutions(id) ON DELETE SET NULL,
      role TEXT CHECK (role IN ('admin', 'institution_admin', 'teacher', 'student')) NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      candidate_or_staff_id TEXT UNIQUE,
      class_id TEXT REFERENCES institution_classes(id) ON DELETE SET NULL,
      class_name TEXT,
      subjects TEXT DEFAULT '[]',
      batch_year INTEGER,
      academic_status TEXT CHECK (academic_status IN ('active', 'alumni', 'suspended')) DEFAULT 'active',
      active_session_token TEXT,
      session_updated_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS teacher_class_assignments (
      id TEXT PRIMARY KEY,
      institution_id TEXT REFERENCES institutions(id) ON DELETE CASCADE,
      teacher_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      class_id TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      class_record_id TEXT REFERENCES institution_classes(id) ON DELETE SET NULL,
      subject_record_id TEXT REFERENCES institution_subjects(id) ON DELETE SET NULL,
      batch_year INTEGER,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(teacher_id, class_id, subject_id)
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
      status TEXT CHECK (status IN ('draft', 'published')) DEFAULT 'published',
      schedule_mode TEXT CHECK (schedule_mode IN ('fixed', 'flexible')) DEFAULT 'fixed',
      available_from TEXT,
      available_until TEXT,
      duration_minutes INTEGER,
      cutoff_policy TEXT CHECK (cutoff_policy IN ('hard_cutoff', 'full_duration')) DEFAULT 'hard_cutoff',
      require_entire_screen INTEGER DEFAULT 1,
      allow_mobile_exams INTEGER DEFAULT 1,
      record_proctoring INTEGER DEFAULT 0,
      exam_mode TEXT CHECK (exam_mode IN ('paper', 'cbt')) DEFAULT 'paper',
      disable_copy_paste INTEGER DEFAULT 1,
      qp_drive_file_id TEXT,
      qp_structure TEXT DEFAULT '[]',
      qp_structure_mode TEXT DEFAULT 'shared',
      class_id TEXT REFERENCES institution_classes(id) ON DELETE SET NULL,
      subject_id TEXT REFERENCES institution_subjects(id) ON DELETE SET NULL,
      class_name TEXT,
      subject_name TEXT,
      created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      examiner_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      multi_examiner_enabled INTEGER DEFAULT 0,
      assigned_student_ids TEXT DEFAULT '[]',
      results_returned INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS exam_question_sets (
      id TEXT PRIMARY KEY,
      exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
      set_label TEXT NOT NULL,
      drive_file_id TEXT,
      file_url TEXT,
      qp_structure_json TEXT DEFAULT '[]',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS exam_groups (
      id TEXT PRIMARY KEY,
      exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
      group_name TEXT NOT NULL,
      examiner_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      examiner_ids TEXT DEFAULT '[]',
      results_returned INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS exam_student_assignments (
      id TEXT PRIMARY KEY,
      exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
      student_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      question_set_id TEXT REFERENCES exam_question_sets(id) ON DELETE SET NULL,
      cbt_drawn_question_ids TEXT,
      group_id TEXT REFERENCES exam_groups(id) ON DELETE SET NULL,
      result_returned INTEGER DEFAULT 0,
      late_submission_allowed INTEGER DEFAULT 0,
      late_submission_deadline TEXT,
      late_override_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      late_override_reason TEXT,
      is_late_submission INTEGER DEFAULT 0,
      attempt_started_at TEXT,
      personal_end_time TEXT,
      personal_submission_deadline TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(exam_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS cbt_sections (
      id TEXT PRIMARY KEY,
      exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
      section_title TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      questions_to_pick INTEGER NOT NULL DEFAULT 1,
      marks_per_question REAL NOT NULL DEFAULT 1,
      negative_marks REAL NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cbt_questions (
      id TEXT PRIMARY KEY,
      section_id TEXT REFERENCES cbt_sections(id) ON DELETE SET NULL,
      exam_id TEXT REFERENCES exams(id) ON DELETE SET NULL,
      institution_id TEXT REFERENCES institutions(id) ON DELETE CASCADE,
      class_name TEXT,
      subject_name TEXT,
      question_type TEXT CHECK (
        question_type IN ('mcq_single', 'mcq_multi', 'true_false', 'match', 'fill_blank', 'short_answer', 'long_answer')
      ) NOT NULL,
      prompt_html TEXT NOT NULL,
      options_json TEXT DEFAULT '[]',
      media_url TEXT,
      media_file_id TEXT,
      media_type TEXT CHECK (media_type IN ('image', 'video') OR media_type IS NULL),
      shuffle_options INTEGER DEFAULT 1,
      is_in_bank INTEGER DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cbt_question_keys (
      question_id TEXT PRIMARY KEY REFERENCES cbt_questions(id) ON DELETE CASCADE,
      correct_answer_json TEXT NOT NULL DEFAULT '{}',
      grading_mode TEXT CHECK (grading_mode IN ('exact', 'partial')) DEFAULT 'exact',
      rubric_html TEXT,
      model_answer_html TEXT
    );

    CREATE TABLE IF NOT EXISTS cbt_responses (
      id TEXT PRIMARY KEY,
      exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
      student_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      question_id TEXT REFERENCES cbt_questions(id) ON DELETE CASCADE,
      response_json TEXT DEFAULT '{}',
      answer_html TEXT,
      audio_file_id TEXT,
      audio_file_url TEXT,
      audio_file_name TEXT,
      audio_duration_sec REAL,
      screen_rec_file_id TEXT,
      screen_rec_file_url TEXT,
      screen_rec_file_name TEXT,
      screen_rec_duration_sec REAL,
      marked_for_review INTEGER DEFAULT 0,
      auto_marks_awarded REAL,
      manual_marks_awarded REAL,
      teacher_remarks TEXT,
      needs_manual_review INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(exam_id, student_id, question_id)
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
      client_platform TEXT,
      proctor_mode TEXT,
      answer_sheet_file_id TEXT,
      checked_sheet_file_id TEXT,
      question_marks TEXT DEFAULT '{}',
      question_remarks TEXT DEFAULT '{}',
      evaluator_name TEXT,
      checked_at TEXT,
      total_marks REAL,
      is_checked INTEGER DEFAULT 0,
      result_returned INTEGER DEFAULT 0,
      is_late_submission INTEGER DEFAULT 0,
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

    CREATE TABLE IF NOT EXISTS proctor_recordings (
      id TEXT PRIMARY KEY,
      institution_id TEXT REFERENCES institutions(id) ON DELETE CASCADE,
      exam_id TEXT REFERENCES exams(id) ON DELETE CASCADE,
      student_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      drive_file_id TEXT NOT NULL,
      file_url TEXT,
      start_offset_sec REAL DEFAULT 0,
      duration_sec REAL DEFAULT 0,
      file_size_bytes INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(exam_id, student_id, chunk_index)
    );

    CREATE INDEX IF NOT EXISTS idx_inst_classes_inst ON institution_classes(institution_id, display_order);
    CREATE INDEX IF NOT EXISTS idx_inst_subjects_inst ON institution_subjects(institution_id, name);
    CREATE INDEX IF NOT EXISTS idx_csm_inst_class ON class_subject_mappings(institution_id, class_id);
    CREATE INDEX IF NOT EXISTS idx_bpl_inst_date ON batch_promotion_logs(institution_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_profiles_inst_role ON profiles(institution_id, role);
    CREATE INDEX IF NOT EXISTS idx_profiles_inst_class_status ON profiles(institution_id, class_name, academic_status);
    CREATE INDEX IF NOT EXISTS idx_profiles_active_session ON profiles(active_session_token);
    CREATE INDEX IF NOT EXISTS idx_tca_teacher ON teacher_class_assignments(teacher_id);
    CREATE INDEX IF NOT EXISTS idx_tca_class ON teacher_class_assignments(class_id);
    CREATE INDEX IF NOT EXISTS idx_tca_inst ON teacher_class_assignments(institution_id);
    CREATE INDEX IF NOT EXISTS idx_exams_inst_date ON exams(institution_id, exam_date DESC, start_time DESC);
    CREATE INDEX IF NOT EXISTS idx_exams_examiner ON exams(examiner_id);
    CREATE INDEX IF NOT EXISTS idx_eqs_exam ON exam_question_sets(exam_id);
    CREATE INDEX IF NOT EXISTS idx_eg_exam ON exam_groups(exam_id);
    CREATE INDEX IF NOT EXISTS idx_esa_exam ON exam_student_assignments(exam_id);
    CREATE INDEX IF NOT EXISTS idx_esa_student ON exam_student_assignments(student_id);
    CREATE INDEX IF NOT EXISTS idx_cbt_sections_exam ON cbt_sections(exam_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_cbt_questions_section ON cbt_questions(section_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_cbt_questions_bank ON cbt_questions(institution_id, is_in_bank, subject_name, class_name);
    CREATE INDEX IF NOT EXISTS idx_cbt_responses_exam_student ON cbt_responses(exam_id, student_id);
    CREATE INDEX IF NOT EXISTS idx_cbt_responses_review ON cbt_responses(exam_id, needs_manual_review);
    CREATE INDEX IF NOT EXISTS idx_submissions_exam_status ON submissions(exam_id, status);
    CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(student_id);
    CREATE INDEX IF NOT EXISTS idx_doubts_exam_student_time ON doubts(exam_id, student_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_webrtc_signals_exam_time ON webrtc_signals(exam_id, created_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_proctor_warnings_exam_student ON proctor_warnings(exam_id, student_id, sent_at DESC);
    CREATE INDEX IF NOT EXISTS idx_proctor_recordings_exam_student ON proctor_recordings(exam_id, student_id, chunk_index ASC);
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

  // Migrate existing SQLite profiles table if role CHECK didn't allow 'institution_admin'
  const profMaster = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'profiles'`)
    .get() as { sql?: string } | undefined;
  if (profMaster?.sql && !profMaster.sql.includes("'institution_admin'")) {
    const existingProfCols = new Set(
      (db.prepare(`PRAGMA table_info(profiles)`).all() as Array<{ name: string }>).map((c) => c.name),
    );
    const hasSessionUpd = existingProfCols.has('session_updated_at');
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE profiles_new (
        id TEXT PRIMARY KEY,
        institution_id TEXT REFERENCES institutions(id) ON DELETE SET NULL,
        role TEXT CHECK (role IN ('admin', 'institution_admin', 'teacher', 'student')) NOT NULL,
        full_name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        candidate_or_staff_id TEXT UNIQUE,
        class_id TEXT REFERENCES institution_classes(id) ON DELETE SET NULL,
        class_name TEXT,
        subjects TEXT DEFAULT '[]',
        batch_year INTEGER,
        academic_status TEXT CHECK (academic_status IN ('active', 'alumni', 'suspended')) DEFAULT 'active',
        active_session_token TEXT,
        session_updated_at TEXT DEFAULT (datetime('now')),
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO profiles_new (
        id, institution_id, role, full_name, email, password_hash, candidate_or_staff_id,
        class_name, subjects, batch_year, academic_status, active_session_token, session_updated_at, created_at
      )
      SELECT id, institution_id, role, full_name, email, password_hash, candidate_or_staff_id,
             class_name, subjects, batch_year, 'active', active_session_token,
             ${hasSessionUpd ? 'session_updated_at' : 'created_at'}, created_at
      FROM profiles;
      DROP TABLE profiles;
      ALTER TABLE profiles_new RENAME TO profiles;
      CREATE INDEX IF NOT EXISTS idx_profiles_inst_role ON profiles(institution_id, role);
      CREATE INDEX IF NOT EXISTS idx_profiles_inst_class_status ON profiles(institution_id, class_name, academic_status);
      CREATE INDEX IF NOT EXISTS idx_profiles_active_session ON profiles(active_session_token);
      PRAGMA foreign_keys = ON;
    `);
  } else {
    const profCols = new Set(
      (db.prepare(`PRAGMA table_info(profiles)`).all() as Array<{ name: string }>).map((c) => c.name),
    );
    const profMigrations: Array<[string, string]> = [
      ['session_updated_at', 'TEXT'],
      ['class_id', 'TEXT'],
      ['academic_status', "TEXT DEFAULT 'active'"],
    ];
    for (const [col, def] of profMigrations) {
      if (!profCols.has(col)) {
        db.exec(`ALTER TABLE profiles ADD COLUMN ${col} ${def}`);
      }
    }
  }

  const tcaCols = new Set(
    (db.prepare(`PRAGMA table_info(teacher_class_assignments)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!tcaCols.has('class_record_id')) {
    db.exec(`ALTER TABLE teacher_class_assignments ADD COLUMN class_record_id TEXT`);
  }
  if (!tcaCols.has('subject_record_id')) {
    db.exec(`ALTER TABLE teacher_class_assignments ADD COLUMN subject_record_id TEXT`);
  }

  const examCols = new Set(
    (db.prepare(`PRAGMA table_info(exams)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const examMigrations: Array<[string, string]> = [
    ['qp_structure_mode', "TEXT DEFAULT 'shared'"],
    ['class_name', 'TEXT'],
    ['subject_name', 'TEXT'],
    ['class_id', 'TEXT'],
    ['subject_id', 'TEXT'],
    ['created_by', 'TEXT'],
    ['multi_examiner_enabled', 'INTEGER DEFAULT 0'],
    ['exam_mode', "TEXT DEFAULT 'paper'"],
    ['disable_copy_paste', 'INTEGER DEFAULT 1'],
    ['status', "TEXT DEFAULT 'published'"],
    ['schedule_mode', "TEXT DEFAULT 'fixed'"],
    ['available_from', 'TEXT'],
    ['available_until', 'TEXT'],
    ['duration_minutes', 'INTEGER'],
    ['cutoff_policy', "TEXT DEFAULT 'hard_cutoff'"],
    ['require_entire_screen', 'INTEGER DEFAULT 1'],
    ['allow_mobile_exams', 'INTEGER DEFAULT 1'],
    ['record_proctoring', 'INTEGER DEFAULT 0'],
  ];
  for (const [col, def] of examMigrations) {
    if (!examCols.has(col)) {
      db.exec(`ALTER TABLE exams ADD COLUMN ${col} ${def}`);
    }
  }

  const esaCols = new Set(
    (db.prepare(`PRAGMA table_info(exam_student_assignments)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const esaMigrations: Array<[string, string]> = [
    ['cbt_drawn_question_ids', 'TEXT'],
    ['attempt_started_at', 'TEXT'],
    ['personal_end_time', 'TEXT'],
    ['personal_submission_deadline', 'TEXT'],
  ];
  for (const [col, def] of esaMigrations) {
    if (!esaCols.has(col)) {
      db.exec(`ALTER TABLE exam_student_assignments ADD COLUMN ${col} ${def}`);
    }
  }

  const keyCols = new Set(
    (db.prepare(`PRAGMA table_info(cbt_question_keys)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!keyCols.has('model_answer_html')) {
    db.exec(`ALTER TABLE cbt_question_keys ADD COLUMN model_answer_html TEXT`);
  }

  const cbtRespCols = new Set(
    (db.prepare(`PRAGMA table_info(cbt_responses)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const cbtRespMigrations: Array<[string, string]> = [
    ['audio_file_name', 'TEXT'],
    ['audio_duration_sec', 'REAL'],
    ['screen_rec_file_name', 'TEXT'],
    ['screen_rec_duration_sec', 'REAL'],
    ['marked_for_review', 'INTEGER DEFAULT 0'],
  ];
  for (const [col, def] of cbtRespMigrations) {
    if (!cbtRespCols.has(col)) {
      db.exec(`ALTER TABLE cbt_responses ADD COLUMN ${col} ${def}`);
    }
  }

  const subCols = new Set(
    (db.prepare(`PRAGMA table_info(submissions)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const subMigrations: Array<[string, string]> = [
    ['question_remarks', "TEXT DEFAULT '{}'"],
    ['evaluator_name', 'TEXT'],
    ['checked_at', 'TEXT'],
    ['result_returned', 'INTEGER DEFAULT 0'],
    ['is_late_submission', 'INTEGER DEFAULT 0'],
    ['client_platform', 'TEXT'],
    ['proctor_mode', 'TEXT'],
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

export function sanitizeAssetUrl(val: unknown): string | null {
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

export function parseJsonSafe<T>(val: unknown, fallback: T): T {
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
    class_id: row.class_id ? String(row.class_id) : null,
    class_name: row.class_name ? String(row.class_name) : null,
    subjects: parseJsonSafe<string[]>(row.subjects, []),
    batch_year: typeof row.batch_year === 'number' ? row.batch_year : null,
    academic_status:
      row.academic_status === 'alumni' || row.academic_status === 'suspended'
        ? (row.academic_status as AcademicStatus)
        : 'active',
    created_at: String(row.created_at),
  };
}

const SUPABASE_INSTITUTION_COLS =
  'id, name, logo_file_id, logo_url, favicon_url, primary_color, secondary_color, accent_color, tagline, branding_updated_at, details, created_at';
const SUPABASE_INSTITUTION_FALLBACK_COLS = 'id, name, logo_file_id, details, created_at';

const SUPABASE_PROFILE_COLS =
  'id, institution_id, role, full_name, candidate_or_staff_id, class_id, class_name, subjects, batch_year, academic_status, created_at';
const SUPABASE_PROFILE_FALLBACK_COLS =
  'id, institution_id, role, full_name, candidate_or_staff_id, class_name, subjects, batch_year, created_at';
const SUPABASE_PROFILE_WITH_INST_COLS = `${SUPABASE_PROFILE_COLS}, institution:institutions(${SUPABASE_INSTITUTION_COLS})`;
const SUPABASE_PROFILE_WITH_INST_FALLBACK_COLS = `${SUPABASE_PROFILE_FALLBACK_COLS}, institution:institutions(${SUPABASE_INSTITUTION_FALLBACK_COLS})`;

export function isMissingColumnError(msg: string | undefined): boolean {
  const lower = (msg || '').toLowerCase();
  return lower.includes('does not exist') || lower.includes('schema cache');
}

export function isMissingRelationError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const msg = (err.message || '').toLowerCase();
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

function cleanClassAssignmentsList(
  raw: TeacherClassAssignment[] | undefined | null,
  fallbackClass?: string | null,
  fallbackSubjects?: string[],
  fallbackBatchYear?: number | null,
): TeacherClassAssignment[] {
  const seen = new Set<string>();
  const cleaned: TeacherClassAssignment[] = [];
  for (const item of raw || []) {
    const classId = (item.class_id || '').trim();
    const subjectId = (item.subject_id || '').trim();
    if (!classId || !subjectId) continue;
    const key = `${classId.toLowerCase()}::${subjectId.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push({
      id: item.id,
      class_id: classId,
      subject_id: subjectId,
      batch_year: item.batch_year ? Number(item.batch_year) : fallbackBatchYear ?? null,
    });
  }
  if (cleaned.length === 0 && fallbackClass?.trim() && Array.isArray(fallbackSubjects) && fallbackSubjects.length > 0) {
    for (const sub of fallbackSubjects) {
      const subjectId = sub.trim();
      if (!subjectId) continue;
      const key = `${fallbackClass.trim().toLowerCase()}::${subjectId.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cleaned.push({
        class_id: fallbackClass.trim(),
        subject_id: subjectId,
        batch_year: fallbackBatchYear ?? null,
      });
    }
  }
  return cleaned;
}

function deriveProfileLegacyClassFields(assignments: TeacherClassAssignment[], batchYear?: number | null): {
  class_name: string | null;
  subjects: string[];
  batch_year: number | null;
} {
  const classes = Array.from(new Set(assignments.map((a) => a.class_id.trim()).filter(Boolean)));
  const subjects = Array.from(new Set(assignments.map((a) => a.subject_id.trim()).filter(Boolean)));
  const years = assignments.map((a) => a.batch_year).filter((y): y is number => typeof y === 'number');
  return {
    class_name: classes.length > 0 ? classes.join(', ') : null,
    subjects,
    batch_year: years[0] ?? batchYear ?? null,
  };
}

async function fetchTeacherClassAssignments(teacherIds: string[]): Promise<Map<string, TeacherClassAssignment[]>> {
  const map = new Map<string, TeacherClassAssignment[]>();
  const uniq = Array.from(new Set(teacherIds.filter(Boolean)));
  if (uniq.length === 0) return map;

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data, error } = await sb
      .from('teacher_class_assignments')
      .select('id, institution_id, teacher_id, class_id, subject_id, batch_year, created_at')
      .in('teacher_id', uniq)
      .order('created_at', { ascending: true });
    if (error) {
      if (isMissingRelationError(error)) return map;
      throw new Error(error.message);
    }
    for (const row of data || []) {
      const tid = String(row.teacher_id);
      const list = map.get(tid) || [];
      list.push({
        id: String(row.id),
        institution_id: row.institution_id ? String(row.institution_id) : null,
        teacher_id: tid,
        class_id: String(row.class_id),
        subject_id: String(row.subject_id),
        batch_year: typeof row.batch_year === 'number' ? row.batch_year : null,
        created_at: row.created_at ? String(row.created_at) : undefined,
      });
      map.set(tid, list);
    }
    return map;
  }

  const db = getSqlite();
  const placeholders = uniq.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT id, institution_id, teacher_id, class_id, subject_id, batch_year, created_at
       FROM teacher_class_assignments
       WHERE teacher_id IN (${placeholders})
       ORDER BY created_at ASC`,
    )
    .all(...uniq) as Array<Record<string, unknown>>;

  for (const row of rows) {
    const tid = String(row.teacher_id);
    const list = map.get(tid) || [];
    list.push({
      id: String(row.id),
      institution_id: row.institution_id ? String(row.institution_id) : null,
      teacher_id: tid,
      class_id: String(row.class_id),
      subject_id: String(row.subject_id),
      batch_year: typeof row.batch_year === 'number' ? row.batch_year : null,
      created_at: row.created_at ? String(row.created_at) : undefined,
    });
    map.set(tid, list);
  }
  return map;
}

async function syncTeacherClassAssignments(
  teacherId: string,
  institutionId: string | null,
  assignments: TeacherClassAssignment[],
): Promise<TeacherClassAssignment[]> {
  const cleaned = cleanClassAssignmentsList(assignments);

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { error: delErr } = await sb.from('teacher_class_assignments').delete().eq('teacher_id', teacherId);
    if (delErr) {
      if (isMissingRelationError(delErr)) return cleaned;
      throw new Error(delErr.message);
    }
    if (cleaned.length === 0) return [];
    const { data, error } = await sb
      .from('teacher_class_assignments')
      .insert(
        cleaned.map((a) => ({
          institution_id: institutionId,
          teacher_id: teacherId,
          class_id: a.class_id,
          subject_id: a.subject_id,
          batch_year: a.batch_year,
        })),
      )
      .select('id, institution_id, teacher_id, class_id, subject_id, batch_year, created_at');
    if (error) throw new Error(error.message);
    return (data || []).map((row) => ({
      id: String(row.id),
      institution_id: row.institution_id ? String(row.institution_id) : null,
      teacher_id: String(row.teacher_id),
      class_id: String(row.class_id),
      subject_id: String(row.subject_id),
      batch_year: typeof row.batch_year === 'number' ? row.batch_year : null,
      created_at: row.created_at ? String(row.created_at) : undefined,
    }));
  }

  const db = getSqlite();
  db.prepare(`DELETE FROM teacher_class_assignments WHERE teacher_id = ?`).run(teacherId);
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO teacher_class_assignments (id, institution_id, teacher_id, class_id, subject_id, batch_year, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const inserted: TeacherClassAssignment[] = [];
  for (const a of cleaned) {
    const id = crypto.randomUUID();
    stmt.run(id, institutionId, teacherId, a.class_id, a.subject_id, a.batch_year, now);
    inserted.push({
      id,
      institution_id: institutionId,
      teacher_id: teacherId,
      class_id: a.class_id,
      subject_id: a.subject_id,
      batch_year: a.batch_year,
      created_at: now,
    });
  }
  return inserted;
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
    class_id: row.class_id ? String(row.class_id) : null,
    class_name: row.class_name ? String(row.class_name) : null,
    subjects: Array.isArray(row.subjects) ? (row.subjects as string[]) : [],
    batch_year: typeof row.batch_year === 'number' ? row.batch_year : null,
    academic_status:
      row.academic_status === 'alumni' || row.academic_status === 'suspended'
        ? (row.academic_status as AcademicStatus)
        : 'active',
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

  if (first.error && isMissingColumnError(first.error.message)) {
    const {
      class_id: _cid,
      academic_status: _as,
      session_updated_at: _sua,
      ...safePayload
    } = payload;
    const retry = await sb
      .from('profiles')
      .upsert(safePayload, { onConflict: 'id' })
      .select(SUPABASE_PROFILE_FALLBACK_COLS)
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
    status: row.status === 'draft' ? 'draft' : 'published',
    schedule_mode: row.schedule_mode === 'flexible' ? 'flexible' : 'fixed',
    available_from: row.available_from ? String(row.available_from) : null,
    available_until: row.available_until ? String(row.available_until) : null,
    duration_minutes:
      row.duration_minutes !== null && row.duration_minutes !== undefined
        ? Number(row.duration_minutes)
        : null,
    cutoff_policy: row.cutoff_policy === 'full_duration' ? 'full_duration' : 'hard_cutoff',
    require_entire_screen:
      row.require_entire_screen === undefined || row.require_entire_screen === null
        ? true
        : Boolean(row.require_entire_screen),
    allow_mobile_exams:
      row.allow_mobile_exams === undefined || row.allow_mobile_exams === null
        ? true
        : Boolean(row.allow_mobile_exams),
    record_proctoring: Boolean(row.record_proctoring),
    exam_mode: row.exam_mode === 'cbt' ? 'cbt' : 'paper',
    disable_copy_paste: row.disable_copy_paste === undefined || row.disable_copy_paste === null ? true : Boolean(row.disable_copy_paste),
    qp_drive_file_id: row.qp_drive_file_id ? String(row.qp_drive_file_id) : null,
    qp_structure: parseJsonSafe<QPQuestionPart[]>(row.qp_structure, []),
    qp_structure_mode: row.qp_structure_mode === 'per_set' ? 'per_set' : 'shared',
    class_id: row.class_id ? String(row.class_id) : null,
    subject_id: row.subject_id ? String(row.subject_id) : null,
    class_name: row.class_name ? String(row.class_name) : null,
    subject_name: row.subject_name ? String(row.subject_name) : null,
    created_by: row.created_by ? String(row.created_by) : row.examiner_id ? String(row.examiner_id) : null,
    examiner_id: row.examiner_id ? String(row.examiner_id) : null,
    examiner_name: row.examiner_name ? String(row.examiner_name) : undefined,
    multi_examiner_enabled: Boolean(row.multi_examiner_enabled),
    assigned_student_ids: parseJsonSafe<string[]>(row.assigned_student_ids, []),
    results_returned: Boolean(row.results_returned),
    created_at: String(row.created_at),
  };
}

function mapSupabaseExam(row: Record<string, unknown>): Exam {
  return {
    id: String(row.id),
    exam_code: String(row.exam_code),
    institution_id: row.institution_id ? String(row.institution_id) : null,
    exam_name: String(row.exam_name),
    exam_date: String(row.exam_date),
    start_time: String(row.start_time),
    end_time: String(row.end_time),
    submission_window_mins: Number(row.submission_window_mins ?? 5),
    status: row.status === 'draft' ? 'draft' : 'published',
    schedule_mode: row.schedule_mode === 'flexible' ? 'flexible' : 'fixed',
    available_from: row.available_from ? String(row.available_from) : null,
    available_until: row.available_until ? String(row.available_until) : null,
    duration_minutes:
      row.duration_minutes !== null && row.duration_minutes !== undefined
        ? Number(row.duration_minutes)
        : null,
    cutoff_policy: row.cutoff_policy === 'full_duration' ? 'full_duration' : 'hard_cutoff',
    require_entire_screen:
      row.require_entire_screen === undefined || row.require_entire_screen === null
        ? true
        : Boolean(row.require_entire_screen),
    allow_mobile_exams:
      row.allow_mobile_exams === undefined || row.allow_mobile_exams === null
        ? true
        : Boolean(row.allow_mobile_exams),
    record_proctoring: Boolean(row.record_proctoring),
    exam_mode: row.exam_mode === 'cbt' ? 'cbt' : 'paper',
    disable_copy_paste: row.disable_copy_paste === undefined || row.disable_copy_paste === null ? true : Boolean(row.disable_copy_paste),
    qp_drive_file_id: row.qp_drive_file_id ? String(row.qp_drive_file_id) : null,
    qp_structure: parseJsonSafe<QPQuestionPart[]>(row.qp_structure, []),
    qp_structure_mode: row.qp_structure_mode === 'per_set' ? 'per_set' : 'shared',
    class_id: row.class_id ? String(row.class_id) : null,
    subject_id: row.subject_id ? String(row.subject_id) : null,
    class_name: row.class_name ? String(row.class_name) : null,
    subject_name: row.subject_name ? String(row.subject_name) : null,
    created_by: row.created_by ? String(row.created_by) : row.examiner_id ? String(row.examiner_id) : null,
    examiner_id: row.examiner_id ? String(row.examiner_id) : null,
    multi_examiner_enabled: Boolean(row.multi_examiner_enabled),
    assigned_student_ids: Array.isArray(row.assigned_student_ids) ? (row.assigned_student_ids as string[]) : [],
    results_returned: Boolean(row.results_returned),
    created_at: String(row.created_at || new Date().toISOString()),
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

export function mapSupabaseSubmission(row: Record<string, unknown>): Submission {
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
    client_platform: (row.client_platform as ClientPlatform) || null,
    proctor_mode: (row.proctor_mode as ProctorMode) || null,
    answer_sheet_file_id: row.answer_sheet_file_id ? String(row.answer_sheet_file_id) : null,
    checked_sheet_file_id: row.checked_sheet_file_id ? String(row.checked_sheet_file_id) : null,
    question_marks: questionMarks,
    question_remarks: questionRemarks,
    evaluator_name: evaluatorName,
    checked_at: checkedAt,
    total_marks: row.total_marks !== null && row.total_marks !== undefined ? Number(row.total_marks) : null,
    is_checked: Boolean(row.is_checked),
    result_returned: Boolean(row.result_returned),
    is_late_submission: Boolean(row.is_late_submission),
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
    client_platform: (row.client_platform as ClientPlatform) || null,
    proctor_mode: (row.proctor_mode as ProctorMode) || null,
    answer_sheet_file_id: row.answer_sheet_file_id ? String(row.answer_sheet_file_id) : null,
    checked_sheet_file_id: row.checked_sheet_file_id ? String(row.checked_sheet_file_id) : null,
    question_marks: questionMarks,
    question_remarks: questionRemarks,
    evaluator_name: row.evaluator_name ? String(row.evaluator_name) : evaluatorName,
    checked_at: row.checked_at ? String(row.checked_at) : checkedAt,
    total_marks: row.total_marks !== null && row.total_marks !== undefined ? Number(row.total_marks) : null,
    is_checked: Boolean(row.is_checked),
    result_returned: Boolean(row.result_returned),
    is_late_submission: Boolean(row.is_late_submission),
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

      let existingAdminRes = await sb
        .from('profiles')
        .select(SUPABASE_PROFILE_COLS)
        .eq('id', authUser.id)
        .maybeSingle();

      if (existingAdminRes.error && isMissingColumnError(existingAdminRes.error.message)) {
        existingAdminRes = await sb
          .from('profiles')
          .select(SUPABASE_PROFILE_FALLBACK_COLS)
          .eq('id', authUser.id)
          .maybeSingle();
      }
      const existingAdmin = existingAdminRes.data;
      const fetchErr = existingAdminRes.error;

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

    const mappedUser = mapSupabaseProfile(profile, signInData.user.email || lookupEmail);
    if (mappedUser.role === 'teacher') {
      const assignMap = await fetchTeacherClassAssignments([mappedUser.id]);
      mappedUser.class_assignments = assignMap.get(mappedUser.id) || [];
    }

    return {
      user: mappedUser,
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
      .prepare(`SELECT id, institution_id, role, full_name, email, candidate_or_staff_id, class_id, class_name, subjects, batch_year, academic_status, created_at FROM profiles WHERE lower(email) = ?`)
      .get(envAdminEmail) as Record<string, unknown> | undefined;

    if (!row) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO profiles (id, institution_id, role, full_name, email, password_hash, candidate_or_staff_id, active_session_token, session_updated_at, created_at)
        VALUES (?, NULL, 'admin', 'Platform Administrator', ?, ?, 'ADMIN-001', ?, ?, ?)
      `).run(id, envAdminEmail, hashPassword(envAdminPass), sessionToken, sessionUpdatedAt, now);
      row = db
        .prepare(`SELECT id, institution_id, role, full_name, email, candidate_or_staff_id, class_id, class_name, subjects, batch_year, academic_status, created_at FROM profiles WHERE id = ?`)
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
              p.role, p.full_name, p.email, p.password_hash, p.candidate_or_staff_id, p.class_id, p.class_name, p.subjects, p.batch_year, p.academic_status, p.created_at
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

  const mappedUser = mapSqliteProfile(row);
  if (mappedUser.role === 'teacher') {
    const assignMap = await fetchTeacherClassAssignments([mappedUser.id]);
    mappedUser.class_assignments = assignMap.get(mappedUser.id) || [];
  }

  return { user: mappedUser, sessionToken, sessionUpdatedAt, supabaseSession: null };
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
    const mapped = mapSupabaseProfile(data);
    if (mapped.role === 'teacher') {
      const assignMap = await fetchTeacherClassAssignments([mapped.id]);
      mapped.class_assignments = assignMap.get(mapped.id) || [];
    }
    return mapped;
  }

  const db = getSqlite();
  const row = db
    .prepare(
      `SELECT p.id, p.institution_id,
              i.name AS institution_name, i.logo_file_id AS inst_logo_file_id, i.logo_url AS inst_logo_url,
              i.favicon_url AS inst_favicon_url, i.primary_color AS inst_primary_color,
              i.secondary_color AS inst_secondary_color, i.accent_color AS inst_accent_color,
              i.tagline AS inst_tagline, i.branding_updated_at AS inst_branding_updated_at, i.details AS inst_details,
              p.role, p.full_name, p.email, p.candidate_or_staff_id, p.class_id, p.class_name, p.subjects, p.batch_year, p.academic_status, p.active_session_token, p.created_at
       FROM profiles p
       LEFT JOIN institutions i ON i.id = p.institution_id
       WHERE p.id = ?`,
    )
    .get(userId) as Record<string, unknown> | undefined;

  if (!row || row.active_session_token !== sessionToken) {
    return null;
  }
  const mapped = mapSqliteProfile(row);
  if (mapped.role === 'teacher') {
    const assignMap = await fetchTeacherClassAssignments([mapped.id]);
    mapped.class_assignments = assignMap.get(mapped.id) || [];
  }
  return mapped;
}

export async function clearSessionToken(userId: string): Promise<void> {
  if (isSupabaseConfigured()) {
    await getSupabaseAdmin().from('profiles').update({ active_session_token: null }).eq('id', userId);
    return;
  }
  getSqlite().prepare(`UPDATE profiles SET active_session_token = NULL WHERE id = ?`).run(userId);
}

// --- Admin Stats ---

export async function getAdminStats(institutionId?: string | null): Promise<AdminStats> {
  const nowMs = Date.now();
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let instQ = sb.from('institutions').select('id', { count: 'exact', head: true });
    let teacherQ = sb.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'teacher');
    let studentQ = sb.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'student');
    let examsQ = sb
      .from('exams')
      .select('status, schedule_mode, start_time, end_time, available_from, available_until, duration_minutes, submission_window_mins, exam_mode');

    if (institutionId) {
      instQ = instQ.eq('id', institutionId);
      teacherQ = teacherQ.eq('institution_id', institutionId);
      studentQ = studentQ.eq('institution_id', institutionId);
      examsQ = examsQ.eq('institution_id', institutionId);
    }

    const [instRes, teacherRes, studentRes, examsRes] = await Promise.all([
      instQ,
      teacherQ,
      studentQ.eq('academic_status', 'active'),
      examsQ,
    ]);

    let studentCount = studentRes.count ?? 0;
    if (studentRes.error && isMissingColumnError(studentRes.error.message)) {
      let fbStu = sb.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'student');
      if (institutionId) fbStu = fbStu.eq('institution_id', institutionId);
      studentCount = (await fbStu).count ?? 0;
    }

    let rawExams: Array<Record<string, unknown>>;
    if (examsRes.error && isMissingColumnError(examsRes.error.message)) {
      let fbEx = sb.from('exams').select('start_time, end_time, submission_window_mins');
      if (institutionId) fbEx = fbEx.eq('institution_id', institutionId);
      rawExams = ((await fbEx).data || []) as Array<Record<string, unknown>>;
    } else {
      rawExams = (examsRes.data || []) as Array<Record<string, unknown>>;
    }

    const publishedExams = rawExams.filter((e) => e.status !== 'draft');
    let ongoingExams = 0;
    let completedExams = 0;
    for (const ex of publishedExams) {
      const sched = resolveExamSchedule({
        start_time: String(ex.start_time),
        end_time: String(ex.end_time),
        submission_window_mins: Number(ex.submission_window_mins ?? 5),
        schedule_mode: ex.schedule_mode === 'flexible' ? 'flexible' : 'fixed',
        available_from: ex.available_from ? String(ex.available_from) : null,
        available_until: ex.available_until ? String(ex.available_until) : null,
        duration_minutes: ex.duration_minutes ? Number(ex.duration_minutes) : null,
        exam_mode: ex.exam_mode === 'cbt' ? 'cbt' : 'paper',
      });
      const closeMs = sched.isFlexible
        ? sched.windowEndMs
        : sched.windowEndMs + sched.submissionWindowMins * 60_000;
      if (nowMs >= sched.windowStartMs && nowMs <= closeMs) ongoingExams += 1;
      else if (nowMs > closeMs) completedExams += 1;
    }

    return {
      totalInstitutions: instRes.count ?? 0,
      activeTeachers: teacherRes.count ?? 0,
      activeStudents: studentCount,
      totalExams: publishedExams.length,
      ongoingExams,
      completedExams,
    };
  }

  const db = getSqlite();
  const inst = institutionId
    ? (db.prepare(`SELECT COUNT(*) AS c FROM institutions WHERE id = ?`).get(institutionId) as { c: number }).c
    : (db.prepare(`SELECT COUNT(*) AS c FROM institutions`).get() as { c: number }).c;
  const teachers = institutionId
    ? (db.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE role = 'teacher' AND institution_id = ?`).get(institutionId) as { c: number }).c
    : (db.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE role = 'teacher'`).get() as { c: number }).c;
  const students = institutionId
    ? (db.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE role = 'student' AND COALESCE(academic_status, 'active') = 'active' AND institution_id = ?`).get(institutionId) as { c: number }).c
    : (db.prepare(`SELECT COUNT(*) AS c FROM profiles WHERE role = 'student' AND COALESCE(academic_status, 'active') = 'active'`).get() as { c: number }).c;
  const exams = (institutionId
    ? db.prepare(
        `SELECT COALESCE(status, 'published') AS status, COALESCE(schedule_mode, 'fixed') AS schedule_mode,
                start_time, end_time, available_from, available_until, duration_minutes, submission_window_mins, exam_mode
         FROM exams WHERE institution_id = ?`,
      ).all(institutionId)
    : db.prepare(
        `SELECT COALESCE(status, 'published') AS status, COALESCE(schedule_mode, 'fixed') AS schedule_mode,
                start_time, end_time, available_from, available_until, duration_minutes, submission_window_mins, exam_mode
         FROM exams`,
      ).all()) as Array<Record<string, unknown>>;

  const publishedExams = exams.filter((e) => e.status !== 'draft');
  let ongoingExams = 0;
  let completedExams = 0;
  for (const ex of publishedExams) {
    const sched = resolveExamSchedule({
      start_time: String(ex.start_time),
      end_time: String(ex.end_time),
      submission_window_mins: Number(ex.submission_window_mins ?? 5),
      schedule_mode: ex.schedule_mode === 'flexible' ? 'flexible' : 'fixed',
      available_from: ex.available_from ? String(ex.available_from) : null,
      available_until: ex.available_until ? String(ex.available_until) : null,
      duration_minutes: ex.duration_minutes ? Number(ex.duration_minutes) : null,
      exam_mode: ex.exam_mode === 'cbt' ? 'cbt' : 'paper',
    });
    const closeMs = sched.isFlexible
      ? sched.windowEndMs
      : sched.windowEndMs + sched.submissionWindowMins * 60_000;
    if (nowMs >= sched.windowStartMs && nowMs <= closeMs) ongoingExams += 1;
    else if (nowMs > closeMs) completedExams += 1;
  }

  return {
    totalInstitutions: inst,
    activeTeachers: teachers,
    activeStudents: students,
    totalExams: publishedExams.length,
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

export async function listInstitutionsWithCounts(institutionId?: string | null): Promise<InstitutionWithCounts[]> {
  const allInstitutions = await listInstitutions();
  const institutions = institutionId
    ? allInstitutions.filter((inst) => inst.id === institutionId)
    : allInstitutions;
  const nowMs = Date.now();
  const teacherCounts = new Map<string, number>();
  const studentCounts = new Map<string, number>();
  const totalExamCounts = new Map<string, number>();
  const activeExamCounts = new Map<string, number>();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let profQ = sb.from('profiles').select('institution_id, role').in('role', ['teacher', 'student']);
    let examsQ = sb
      .from('exams')
      .select('institution_id, status, schedule_mode, start_time, end_time, available_from, available_until, duration_minutes, submission_window_mins, exam_mode');
    if (institutionId) {
      profQ = profQ.eq('institution_id', institutionId);
      examsQ = examsQ.eq('institution_id', institutionId);
    }
    const [profRes, examsRes] = await Promise.all([profQ, examsQ]);
    for (const p of profRes.data || []) {
      const iid = p.institution_id ? String(p.institution_id) : '';
      if (!iid) continue;
      if (p.role === 'teacher') teacherCounts.set(iid, (teacherCounts.get(iid) || 0) + 1);
      if (p.role === 'student') studentCounts.set(iid, (studentCounts.get(iid) || 0) + 1);
    }
    let rawExams: Array<Record<string, unknown>>;
    if (examsRes.error && isMissingColumnError(examsRes.error.message)) {
      let fbEx = sb.from('exams').select('institution_id, start_time, end_time, submission_window_mins');
      if (institutionId) fbEx = fbEx.eq('institution_id', institutionId);
      rawExams = ((await fbEx).data || []) as Array<Record<string, unknown>>;
    } else {
      rawExams = (examsRes.data || []) as Array<Record<string, unknown>>;
    }
    for (const ex of rawExams) {
      const iid = ex.institution_id ? String(ex.institution_id) : '';
      if (!iid || ex.status === 'draft') continue;
      totalExamCounts.set(iid, (totalExamCounts.get(iid) || 0) + 1);
      const sched = resolveExamSchedule({
        start_time: String(ex.start_time),
        end_time: String(ex.end_time),
        submission_window_mins: Number(ex.submission_window_mins ?? 5),
        schedule_mode: ex.schedule_mode === 'flexible' ? 'flexible' : 'fixed',
        available_from: ex.available_from ? String(ex.available_from) : null,
        available_until: ex.available_until ? String(ex.available_until) : null,
        duration_minutes: ex.duration_minutes ? Number(ex.duration_minutes) : null,
        exam_mode: ex.exam_mode === 'cbt' ? 'cbt' : 'paper',
      });
      const closeMs = sched.isFlexible ? sched.windowEndMs : sched.windowEndMs + sched.submissionWindowMins * 60_000;
      if (nowMs >= sched.windowStartMs && nowMs <= closeMs) {
        activeExamCounts.set(iid, (activeExamCounts.get(iid) || 0) + 1);
      }
    }
  } else {
    const db = getSqlite();
    const profRows = (institutionId
      ? db.prepare(`SELECT institution_id, role FROM profiles WHERE role IN ('teacher', 'student') AND institution_id = ?`).all(institutionId)
      : db.prepare(`SELECT institution_id, role FROM profiles WHERE role IN ('teacher', 'student')`).all()) as Array<{ institution_id: string | null; role: string }>;
    for (const p of profRows) {
      if (!p.institution_id) continue;
      if (p.role === 'teacher') teacherCounts.set(p.institution_id, (teacherCounts.get(p.institution_id) || 0) + 1);
      if (p.role === 'student') studentCounts.set(p.institution_id, (studentCounts.get(p.institution_id) || 0) + 1);
    }
    const examRows = (institutionId
      ? db.prepare(
          `SELECT institution_id, COALESCE(status, 'published') AS status, COALESCE(schedule_mode, 'fixed') AS schedule_mode,
                  start_time, end_time, available_from, available_until, duration_minutes, submission_window_mins, exam_mode
           FROM exams WHERE institution_id = ?`,
        ).all(institutionId)
      : db.prepare(
          `SELECT institution_id, COALESCE(status, 'published') AS status, COALESCE(schedule_mode, 'fixed') AS schedule_mode,
                  start_time, end_time, available_from, available_until, duration_minutes, submission_window_mins, exam_mode
           FROM exams`,
        ).all()) as Array<Record<string, unknown>>;
    for (const ex of examRows) {
      const iid = ex.institution_id ? String(ex.institution_id) : '';
      if (!iid || ex.status === 'draft') continue;
      totalExamCounts.set(iid, (totalExamCounts.get(iid) || 0) + 1);
      const sched = resolveExamSchedule({
        start_time: String(ex.start_time),
        end_time: String(ex.end_time),
        submission_window_mins: Number(ex.submission_window_mins ?? 5),
        schedule_mode: ex.schedule_mode === 'flexible' ? 'flexible' : 'fixed',
        available_from: ex.available_from ? String(ex.available_from) : null,
        available_until: ex.available_until ? String(ex.available_until) : null,
        duration_minutes: ex.duration_minutes ? Number(ex.duration_minutes) : null,
        exam_mode: ex.exam_mode === 'cbt' ? 'cbt' : 'paper',
      });
      const closeMs = sched.isFlexible ? sched.windowEndMs : sched.windowEndMs + sched.submissionWindowMins * 60_000;
      if (nowMs >= sched.windowStartMs && nowMs <= closeMs) {
        activeExamCounts.set(iid, (activeExamCounts.get(iid) || 0) + 1);
      }
    }
  }

  return institutions.map((inst) => ({
    ...inst,
    teacher_count: teacherCounts.get(inst.id) || 0,
    student_count: studentCounts.get(inst.id) || 0,
    active_exam_count: activeExamCounts.get(inst.id) || 0,
    total_exam_count: totalExamCounts.get(inst.id) || 0,
  }));
}

export async function deleteInstitutionWithCascade(institutionId: string): Promise<{
  deletedUsers: number;
  deletedExams: number;
}> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const [{ data: instUsers }, { data: instExams }] = await Promise.all([
      sb.from('profiles').select('id, role').eq('institution_id', institutionId).neq('role', 'admin'),
      sb.from('exams').select('id, exam_code').eq('institution_id', institutionId),
    ]);

    const userIds = (instUsers || []).map((u) => String(u.id));
    const examList = (instExams || []).map((e) => ({ id: String(e.id), code: String(e.exam_code) }));

    // Delete Google Drive folders for all institution exams + branding best-effort
    await Promise.all([
      deleteFolderTree(`institutions/${institutionId}`).catch(() => ({ deletedCount: 0 })),
      deleteFolderTree(`branding/${institutionId}`).catch(() => ({ deletedCount: 0 })),
      ...examList.map((e) => deleteFolderTree(`exams/${e.code}`).catch(() => ({ deletedCount: 0 }))),
    ]);

    // Delete exams first so cascaded records clean up cleanly
    await sb.from('exams').delete().eq('institution_id', institutionId);
    await sb.from('student_groups').delete().eq('institution_id', institutionId);
    await sb.from('cbt_questions').delete().eq('institution_id', institutionId);

    // Delete Auth users (which cascades profiles)
    for (const uid of userIds) {
      await sb.auth.admin.deleteUser(uid).catch(() => {});
      await sb.from('profiles').delete().eq('id', uid);
    }

    const { error: delInstErr } = await sb.from('institutions').delete().eq('id', institutionId);
    if (delInstErr) throw new Error(delInstErr.message);

    return { deletedUsers: userIds.length, deletedExams: examList.length };
  }

  const db = getSqlite();
  const instUsers = db
    .prepare(`SELECT id FROM profiles WHERE institution_id = ? AND role <> 'admin'`)
    .all(institutionId) as Array<{ id: string }>;
  const instExams = db
    .prepare(`SELECT id, exam_code FROM exams WHERE institution_id = ?`)
    .all(institutionId) as Array<{ id: string; exam_code: string }>;

  await Promise.all([
    deleteFolderTree(`institutions/${institutionId}`).catch(() => ({ deletedCount: 0 })),
    deleteFolderTree(`branding/${institutionId}`).catch(() => ({ deletedCount: 0 })),
    ...instExams.map((e) => deleteFolderTree(`exams/${e.exam_code}`).catch(() => ({ deletedCount: 0 }))),
  ]);

  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM exams WHERE institution_id = ?`).run(institutionId);
    db.prepare(`DELETE FROM student_groups WHERE institution_id = ?`).run(institutionId);
    db.prepare(`DELETE FROM cbt_questions WHERE institution_id = ?`).run(institutionId);
    db.prepare(`DELETE FROM profiles WHERE institution_id = ? AND role <> 'admin'`).run(institutionId);
    db.prepare(`DELETE FROM institutions WHERE id = ?`).run(institutionId);
  });
  tx();

  return { deletedUsers: instUsers.length, deletedExams: instExams.length };
}

// --- Users ---

export async function listUsers(filters?: {
  institution_id?: string;
  role?: UserRole;
  class_name?: string;
  academic_status?: AcademicStatus;
  limit?: number;
  offset?: number;
}): Promise<UserProfile[]> {
  const limit = Math.min(filters?.limit ?? 100, 500);
  const offset = filters?.offset ?? 0;

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const runQuery = (cols: string, includeStatusFilter: boolean) => {
      let q = sb
        .from('profiles')
        .select(cols)
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

      if (filters?.institution_id) q = q.eq('institution_id', filters.institution_id);
      if (filters?.role) q = q.eq('role', filters.role);
      if (filters?.class_name && filters.role !== 'teacher') q = q.eq('class_name', filters.class_name);
      if (includeStatusFilter && filters?.academic_status) q = q.eq('academic_status', filters.academic_status);
      return q;
    };

    let res: { data: unknown[] | null; error: { message: string } | null } = await runQuery(SUPABASE_PROFILE_COLS, true);
    if (res.error && isMissingColumnError(res.error.message)) {
      res = await runQuery(SUPABASE_PROFILE_FALLBACK_COLS, false);
    }
    if (res.error) throw new Error(res.error.message);

    // Enrich emails from Supabase Auth
    const emailMap = new Map<string, string>();
    const { data: authUsers } = await sb.auth.admin.listUsers({ page: 1, perPage: 1000 });
    for (const u of authUsers?.users || []) {
      if (u.email) emailMap.set(u.id, u.email);
    }

    const mapped = (res.data || []).map((r) => {
      const rec = r as Record<string, unknown>;
      return mapSupabaseProfile(rec, emailMap.get(String(rec.id)));
    });

    const teacherIds = mapped.filter((u) => u.role === 'teacher').map((u) => u.id);
    if (teacherIds.length > 0) {
      const assignMap = await fetchTeacherClassAssignments(teacherIds);
      for (const u of mapped) {
        if (u.role === 'teacher') {
          u.class_assignments = assignMap.get(u.id) || cleanClassAssignmentsList(undefined, u.class_name, u.subjects, u.batch_year);
        }
      }
    }

    if (filters?.class_name && filters.role === 'teacher') {
      const targetClass = filters.class_name.trim().toLowerCase();
      return mapped.filter(
        (u) =>
          (u.class_name || '').toLowerCase() === targetClass ||
          (u.class_assignments || []).some((a) => a.class_id.toLowerCase() === targetClass),
      );
    }

    return mapped;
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
  if (filters?.class_name && filters.role !== 'teacher') {
    clauses.push('p.class_name = ?');
    params.push(filters.class_name);
  }
  if (filters?.academic_status) {
    clauses.push("COALESCE(p.academic_status, 'active') = ?");
    params.push(filters.academic_status);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(limit, offset);

  const rows = db
    .prepare(
      `SELECT p.id, p.institution_id, i.name AS institution_name, p.role, p.full_name, p.email, p.candidate_or_staff_id, p.class_id, p.class_name, p.subjects, p.batch_year, p.academic_status, p.created_at
       FROM profiles p
       LEFT JOIN institutions i ON i.id = p.institution_id
       ${whereSql}
       ORDER BY p.created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params) as Array<Record<string, unknown>>;

  const mapped = rows.map(mapSqliteProfile);
  const teacherIds = mapped.filter((u) => u.role === 'teacher').map((u) => u.id);
  if (teacherIds.length > 0) {
    const assignMap = await fetchTeacherClassAssignments(teacherIds);
    for (const u of mapped) {
      if (u.role === 'teacher') {
        u.class_assignments = assignMap.get(u.id) || cleanClassAssignmentsList(undefined, u.class_name, u.subjects, u.batch_year);
      }
    }
  }

  if (filters?.class_name && filters.role === 'teacher') {
    const targetClass = filters.class_name.trim().toLowerCase();
    return mapped.filter(
      (u) =>
        (u.class_name || '').toLowerCase() === targetClass ||
        (u.class_assignments || []).some((a) => a.class_id.toLowerCase() === targetClass),
    );
  }

  return mapped;
}

export async function createUserAccount(input: {
  role: 'institution_admin' | 'teacher' | 'student';
  full_name: string;
  email: string;
  password: string;
  institution_id: string;
  candidate_or_staff_id: string;
  class_id?: string | null;
  class_name?: string | null;
  subjects?: string[];
  batch_year?: number | null;
  academic_status?: AcademicStatus;
  class_assignments?: TeacherClassAssignment[];
}): Promise<UserProfile> {
  const email = input.email.trim().toLowerCase();
  const assignments =
    input.role === 'teacher'
      ? cleanClassAssignmentsList(input.class_assignments, input.class_name, input.subjects, input.batch_year)
      : [];
  const legacyFromAssign =
    input.role === 'teacher' && assignments.length > 0
      ? deriveProfileLegacyClassFields(assignments, input.batch_year)
      : {
          class_name: input.class_name?.trim() || null,
          subjects: input.subjects ?? [],
          batch_year: input.batch_year ?? null,
        };
  const academicStatus: AcademicStatus = input.academic_status || 'active';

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
        class_id: input.role === 'student' ? input.class_id || null : null,
        class_name: input.role === 'institution_admin' ? null : legacyFromAssign.class_name,
        subjects: input.role === 'institution_admin' ? [] : legacyFromAssign.subjects,
        batch_year: input.role === 'institution_admin' ? null : legacyFromAssign.batch_year,
        academic_status: academicStatus,
      },
      email,
    );
    const createdUser = mapSupabaseProfile(prof, email);
    if (input.role === 'teacher') {
      createdUser.class_assignments = await syncTeacherClassAssignments(createdUser.id, input.institution_id, assignments);
    }
    return createdUser;
  }

  const db = getSqlite();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const passwordHash = hashPassword(input.password);

  db.prepare(`
    INSERT INTO profiles (id, institution_id, role, full_name, email, password_hash, candidate_or_staff_id, class_id, class_name, subjects, batch_year, academic_status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.institution_id,
    input.role,
    input.full_name.trim(),
    email,
    passwordHash,
    input.candidate_or_staff_id.trim(),
    input.role === 'student' ? input.class_id || null : null,
    input.role === 'institution_admin' ? null : legacyFromAssign.class_name,
    JSON.stringify(input.role === 'institution_admin' ? [] : legacyFromAssign.subjects),
    input.role === 'institution_admin' ? null : legacyFromAssign.batch_year,
    academicStatus,
    now,
  );

  const row = db
    .prepare(
      `SELECT p.id, p.institution_id, i.name AS institution_name, p.role, p.full_name, p.email, p.candidate_or_staff_id, p.class_id, p.class_name, p.subjects, p.batch_year, p.academic_status, p.created_at
       FROM profiles p
       LEFT JOIN institutions i ON i.id = p.institution_id
       WHERE p.id = ?`,
    )
    .get(id) as Record<string, unknown>;

  const createdUser = mapSqliteProfile(row);
  if (input.role === 'teacher') {
    createdUser.class_assignments = await syncTeacherClassAssignments(createdUser.id, input.institution_id, assignments);
  }
  return createdUser;
}

export async function updateUserAccount(
  userId: string,
  updates: {
    full_name?: string;
    email?: string;
    role?: 'institution_admin' | 'teacher' | 'student';
    candidate_or_staff_id?: string | null;
    institution_id?: string | null;
    class_id?: string | null;
    class_name?: string | null;
    subjects?: string[];
    batch_year?: number | null;
    academic_status?: AcademicStatus;
    class_assignments?: TeacherClassAssignment[];
    password?: string;
  },
  institutionScopeId?: string | null,
): Promise<UserProfile> {
  const hasAssignmentsUpdate = Array.isArray(updates.class_assignments);
  const cleanedAssignments = hasAssignmentsUpdate ? cleanClassAssignmentsList(updates.class_assignments) : [];
  const nextEmail = updates.email !== undefined ? updates.email.trim().toLowerCase() : undefined;

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data: curProf } = await sb
      .from('profiles')
      .select('role, institution_id')
      .eq('id', userId)
      .maybeSingle();
    if (!curProf) throw new Error('User not found');
    if (institutionScopeId) {
      if (String(curProf.institution_id || '') !== institutionScopeId) {
        throw new Error('Forbidden: user belongs to a different institution');
      }
      if (curProf.role === 'admin' || curProf.role === 'institution_admin' || updates.role === 'institution_admin') {
        throw new Error('Forbidden: insufficient privileges to modify admin roles');
      }
    }
    const effectiveRole = (updates.role || curProf?.role || 'student') as UserRole;
    if (curProf?.role === 'admin' && updates.role) {
      throw new Error('Cannot downgrade admin role');
    }

    const authPatch: { password?: string; email?: string; email_confirm?: boolean } = {};
    if (updates.password && updates.password.trim().length >= 6) {
      authPatch.password = updates.password.trim();
    }
    if (nextEmail) {
      authPatch.email = nextEmail;
      authPatch.email_confirm = true;
    }
    if (Object.keys(authPatch).length > 0) {
      const { error: authErr } = await sb.auth.admin.updateUserById(userId, authPatch);
      if (authErr) throw new Error(authErr.message);
    }

    const patch: Record<string, unknown> = {};
    if (updates.full_name !== undefined) patch.full_name = updates.full_name.trim();
    if (nextEmail) patch.email = nextEmail;
    if (updates.role && curProf?.role !== 'admin') patch.role = updates.role;
    if (updates.candidate_or_staff_id !== undefined) {
      patch.candidate_or_staff_id = updates.candidate_or_staff_id?.trim() || null;
    }
    if (updates.institution_id !== undefined && !institutionScopeId) patch.institution_id = updates.institution_id;
    if (updates.academic_status !== undefined) patch.academic_status = updates.academic_status;
    if (updates.class_id !== undefined) patch.class_id = updates.class_id;

    if (effectiveRole === 'teacher' && hasAssignmentsUpdate) {
      const legacy = deriveProfileLegacyClassFields(cleanedAssignments, updates.batch_year);
      patch.class_name = legacy.class_name;
      patch.subjects = legacy.subjects;
      patch.batch_year = legacy.batch_year;
    } else {
      if (updates.class_name !== undefined) patch.class_name = updates.class_name?.trim() || null;
      if (updates.subjects !== undefined) patch.subjects = updates.subjects;
      if (updates.batch_year !== undefined) patch.batch_year = updates.batch_year;
    }

    let res = await sb
      .from('profiles')
      .update(patch)
      .eq('id', userId)
      .select(SUPABASE_PROFILE_COLS)
      .single();
    if (res.error && isMissingColumnError(res.error.message)) {
      const { email: _ignored, class_id: _cid, academic_status: _as, ...restPatch } = patch;
      res = await sb
        .from('profiles')
        .update(restPatch)
        .eq('id', userId)
        .select(SUPABASE_PROFILE_FALLBACK_COLS)
        .single();
    }
    if (res.error || !res.data) throw new Error(res.error?.message || 'Failed to update user');
    const updatedUser = mapSupabaseProfile(res.data, nextEmail);
    if (updatedUser.role === 'teacher') {
      if (hasAssignmentsUpdate) {
        updatedUser.class_assignments = await syncTeacherClassAssignments(
          updatedUser.id,
          updatedUser.institution_id,
          cleanedAssignments,
        );
      } else {
        const assignMap = await fetchTeacherClassAssignments([updatedUser.id]);
        updatedUser.class_assignments = assignMap.get(updatedUser.id) || [];
      }
    } else {
      await sb.from('teacher_class_assignments').delete().eq('teacher_id', updatedUser.id);
    }
    return updatedUser;
  }

  const db = getSqlite();
  const curRow = db.prepare(`SELECT role, institution_id FROM profiles WHERE id = ?`).get(userId) as { role?: string; institution_id?: string | null } | undefined;
  if (!curRow) throw new Error('User not found');
  if (institutionScopeId) {
    if (String(curRow.institution_id || '') !== institutionScopeId) {
      throw new Error('Forbidden: user belongs to a different institution');
    }
    if (curRow.role === 'admin' || curRow.role === 'institution_admin' || updates.role === 'institution_admin') {
      throw new Error('Forbidden: insufficient privileges to modify admin roles');
    }
  }
  if (curRow.role === 'admin' && updates.role) {
    throw new Error('Cannot downgrade admin role');
  }
  const effectiveRole = (updates.role || curRow.role || 'student') as UserRole;

  const sets: string[] = [];
  const params: Array<string | number | null> = [];

  if (updates.full_name !== undefined) {
    sets.push('full_name = ?');
    params.push(updates.full_name.trim());
  }
  if (nextEmail) {
    sets.push('email = ?');
    params.push(nextEmail);
  }
  if (updates.role && curRow.role !== 'admin') {
    sets.push('role = ?');
    params.push(updates.role);
  }
  if (updates.candidate_or_staff_id !== undefined) {
    sets.push('candidate_or_staff_id = ?');
    params.push(updates.candidate_or_staff_id?.trim() || null);
  }
  if (updates.institution_id !== undefined && !institutionScopeId) {
    sets.push('institution_id = ?');
    params.push(updates.institution_id);
  }
  if (updates.academic_status !== undefined) {
    sets.push('academic_status = ?');
    params.push(updates.academic_status);
  }
  if (updates.class_id !== undefined) {
    sets.push('class_id = ?');
    params.push(updates.class_id);
  }
  if (effectiveRole === 'teacher' && hasAssignmentsUpdate) {
    const legacy = deriveProfileLegacyClassFields(cleanedAssignments, updates.batch_year);
    sets.push('class_name = ?');
    params.push(legacy.class_name);
    sets.push('subjects = ?');
    params.push(JSON.stringify(legacy.subjects));
    sets.push('batch_year = ?');
    params.push(legacy.batch_year);
  } else {
    if (updates.class_name !== undefined) {
      sets.push('class_name = ?');
      params.push(updates.class_name?.trim() || null);
    }
    if (updates.subjects !== undefined) {
      sets.push('subjects = ?');
      params.push(JSON.stringify(updates.subjects));
    }
    if (updates.batch_year !== undefined) {
      sets.push('batch_year = ?');
      params.push(updates.batch_year);
    }
  }
  if (updates.password && updates.password.trim().length >= 6) {
    sets.push('password_hash = ?');
    params.push(hashPassword(updates.password.trim()));
  }

  if (sets.length > 0) {
    params.push(userId);
    db.prepare(`UPDATE profiles SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  const row = db
    .prepare(
      `SELECT p.id, p.institution_id, i.name AS institution_name, p.role, p.full_name, p.email, p.candidate_or_staff_id, p.class_id, p.class_name, p.subjects, p.batch_year, p.academic_status, p.created_at
       FROM profiles p
       LEFT JOIN institutions i ON i.id = p.institution_id
       WHERE p.id = ?`,
    )
    .get(userId) as Record<string, unknown>;

  const updatedUser = mapSqliteProfile(row);
  if (updatedUser.role === 'teacher') {
    if (hasAssignmentsUpdate) {
      updatedUser.class_assignments = await syncTeacherClassAssignments(
        updatedUser.id,
        updatedUser.institution_id,
        cleanedAssignments,
      );
    } else {
      const assignMap = await fetchTeacherClassAssignments([updatedUser.id]);
      updatedUser.class_assignments = assignMap.get(updatedUser.id) || [];
    }
  } else {
    db.prepare(`DELETE FROM teacher_class_assignments WHERE teacher_id = ?`).run(updatedUser.id);
  }
  return updatedUser;
}

export async function deleteUsersBulk(
  userIds: string[],
  institutionScopeId?: string | null,
): Promise<{ deletedCount: number }> {
  const uniq = Array.from(new Set(userIds.filter(Boolean)));
  if (uniq.length === 0) return { deletedCount: 0 };

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let q = sb
      .from('profiles')
      .select('id, role')
      .in('id', uniq)
      .neq('role', 'admin');
    if (institutionScopeId) {
      q = q.eq('institution_id', institutionScopeId).neq('role', 'institution_admin');
    }
    const { data: targets } = await q;
    const deletable = (targets || []).map((t) => String(t.id));
    for (const uid of deletable) {
      await sb.auth.admin.deleteUser(uid).catch(() => {});
      await sb.from('profiles').delete().eq('id', uid);
    }
    return { deletedCount: deletable.length };
  }

  const db = getSqlite();
  const placeholders = uniq.map(() => '?').join(',');
  if (institutionScopeId) {
    const info = db
      .prepare(`DELETE FROM profiles WHERE id IN (${placeholders}) AND institution_id = ? AND role NOT IN ('admin', 'institution_admin')`)
      .run(...uniq, institutionScopeId);
    return { deletedCount: info.changes || 0 };
  }
  const info = db
    .prepare(`DELETE FROM profiles WHERE id IN (${placeholders}) AND role <> 'admin'`)
    .run(...uniq);
  return { deletedCount: info.changes || 0 };
}

export async function bulkReassignUsers(input: {
  userIds: string[];
  class_id?: string | null;
  class_name?: string | null;
  batch_year?: number | null;
  academic_status?: AcademicStatus;
  institutionScopeId?: string | null;
}): Promise<{ updatedCount: number }> {
  const uniq = Array.from(new Set(input.userIds.filter(Boolean)));
  if (uniq.length === 0) return { updatedCount: 0 };

  const patch: Record<string, unknown> = {};
  if (input.class_id !== undefined) {
    patch.class_id = input.class_id;
  }
  if (input.class_name !== undefined && input.class_name !== null && input.class_name.trim()) {
    patch.class_name = input.class_name.trim();
  }
  if (input.batch_year !== undefined && input.batch_year !== null && Number.isFinite(Number(input.batch_year))) {
    patch.batch_year = Number(input.batch_year);
  }
  if (input.academic_status !== undefined) {
    patch.academic_status = input.academic_status;
  }
  if (Object.keys(patch).length === 0) return { updatedCount: 0 };

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let q = sb
      .from('profiles')
      .update(patch)
      .in('id', uniq)
      .neq('role', 'admin');
    if (input.institutionScopeId) {
      q = q.eq('institution_id', input.institutionScopeId).neq('role', 'institution_admin');
    }
    const { data, error } = await q.select('id');
    if (error) throw new Error(error.message);
    return { updatedCount: (data || []).length };
  }

  const db = getSqlite();
  const sets: string[] = [];
  const params: Array<string | number | null> = [];
  if (input.class_id !== undefined) {
    sets.push('class_id = ?');
    params.push(input.class_id);
  }
  if (typeof patch.class_name === 'string') {
    sets.push('class_name = ?');
    params.push(patch.class_name);
  }
  if (typeof patch.batch_year === 'number') {
    sets.push('batch_year = ?');
    params.push(patch.batch_year);
  }
  if (typeof patch.academic_status === 'string') {
    sets.push('academic_status = ?');
    params.push(patch.academic_status);
  }
  const placeholders = uniq.map(() => '?').join(',');
  params.push(...uniq);
  if (input.institutionScopeId) {
    params.push(input.institutionScopeId);
    const info = db
      .prepare(`UPDATE profiles SET ${sets.join(', ')} WHERE id IN (${placeholders}) AND institution_id = ? AND role NOT IN ('admin', 'institution_admin')`)
      .run(...params);
    return { updatedCount: info.changes || 0 };
  }
  const info = db
    .prepare(`UPDATE profiles SET ${sets.join(', ')} WHERE id IN (${placeholders}) AND role <> 'admin'`)
    .run(...params);
  return { updatedCount: info.changes || 0 };
}

export async function bulkCreateUsers(input: {
  institutionId: string;
  rows: BulkImportUserRowInput[];
  defaultPassword?: string;
}): Promise<{ results: BulkImportResultItem[]; createdCount: number; failedCount: number }> {
  const results: BulkImportResultItem[] = [];
  let createdCount = 0;
  let failedCount = 0;

  for (const row of input.rows) {
    try {
      const created = await createUserAccount({
        role: row.role,
        full_name: row.full_name,
        email: row.email,
        password: (row.password && row.password.length >= 6 ? row.password : input.defaultPassword) || 'Exam@1234',
        institution_id: input.institutionId,
        candidate_or_staff_id: row.candidate_or_staff_id,
        class_name: row.class_name || null,
        subjects: row.subjects || [],
        batch_year: row.batch_year ?? null,
        class_assignments: row.class_assignments,
      });
      createdCount += 1;
      results.push({
        row_number: row.row_number,
        email: row.email,
        full_name: row.full_name,
        status: 'created',
        user: created,
      });
    } catch (err) {
      failedCount += 1;
      results.push({
        row_number: row.row_number,
        email: row.email,
        full_name: row.full_name,
        status: 'failed',
        error: err instanceof Error ? err.message : 'Failed to create user',
      });
    }
  }

  return { results, createdCount, failedCount };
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

// --- Exams, Question Paper Sets, Multi-Examiner Groups & Student Assignments ---

const SUPABASE_EXAM_COLS =
  'id, exam_code, institution_id, exam_name, exam_date, start_time, end_time, submission_window_mins, status, schedule_mode, available_from, available_until, duration_minutes, cutoff_policy, require_entire_screen, allow_mobile_exams, record_proctoring, exam_mode, disable_copy_paste, qp_drive_file_id, qp_structure, qp_structure_mode, class_id, subject_id, class_name, subject_name, created_by, examiner_id, multi_examiner_enabled, assigned_student_ids, results_returned, created_at';
const SUPABASE_EXAM_FALLBACK_COLS =
  'id, exam_code, institution_id, exam_name, exam_date, start_time, end_time, submission_window_mins, qp_drive_file_id, qp_structure, examiner_id, assigned_student_ids, results_returned, created_at';

export function fisherYatesShuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function balancedShuffleAssignSets(
  studentIds: string[],
  sets: Array<{ id: string }>,
  existingSetByStudent?: Map<string, string | null>,
  preserveExisting = false,
): Map<string, string | null> {
  const result = new Map<string, string | null>();
  if (sets.length === 0) {
    for (const sid of studentIds) result.set(sid, null);
    return result;
  }
  if (sets.length === 1) {
    for (const sid of studentIds) result.set(sid, sets[0].id);
    return result;
  }

  const validSetIds = new Set(sets.map((s) => s.id));
  const counts = new Map<string, number>();
  for (const s of sets) counts.set(s.id, 0);

  const remainingStudents: string[] = [];
  for (const sid of studentIds) {
    const prev = existingSetByStudent?.get(sid) || null;
    if (preserveExisting && prev && validSetIds.has(prev)) {
      result.set(sid, prev);
      counts.set(prev, (counts.get(prev) || 0) + 1);
    } else {
      remainingStudents.push(sid);
    }
  }

  const shuffledStudents = fisherYatesShuffle(remainingStudents);
  const shuffledSets = fisherYatesShuffle(sets);
  for (const sid of shuffledStudents) {
    // Pick set with minimum count so distribution stays evenly balanced (diff <= 1)
    let chosen = shuffledSets[0];
    let minCount = counts.get(chosen.id) ?? 0;
    for (const candidate of shuffledSets) {
      const c = counts.get(candidate.id) ?? 0;
      if (c < minCount) {
        minCount = c;
        chosen = candidate;
      }
    }
    result.set(sid, chosen.id);
    counts.set(chosen.id, minCount + 1);
  }

  return result;
}

interface RawStudentAssignmentRow {
  id: string;
  exam_id: string;
  student_id: string;
  question_set_id: string | null;
  cbt_drawn_question_ids: string[] | null;
  group_id: string | null;
  result_returned: boolean;
  late_submission_allowed: boolean;
  late_submission_deadline: string | null;
  late_override_by: string | null;
  late_override_reason: string | null;
  is_late_submission: boolean;
  attempt_started_at: string | null;
  personal_end_time: string | null;
  personal_submission_deadline: string | null;
}

async function fetchExamRelatedData(examIds: string[]): Promise<{
  setsByExam: Map<string, ExamQuestionSet[]>;
  groupsByExam: Map<string, ExamGroup[]>;
  assignmentsByExam: Map<string, Map<string, RawStudentAssignmentRow>>;
  cbtSummaryByExam: Map<string, { totalMarks: number; questionCount: number }>;
  profileNames: Map<string, string>;
}> {
  const setsByExam = new Map<string, ExamQuestionSet[]>();
  const groupsByExam = new Map<string, ExamGroup[]>();
  const assignmentsByExam = new Map<string, Map<string, RawStudentAssignmentRow>>();
  const cbtSummaryByExam = new Map<string, { totalMarks: number; questionCount: number }>();
  const profileNames = new Map<string, string>();

  const uniqIds = Array.from(new Set(examIds.filter(Boolean)));
  if (uniqIds.length === 0) {
    return { setsByExam, groupsByExam, assignmentsByExam, cbtSummaryByExam, profileNames };
  }

  const nameLookupIds = new Set<string>();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const [setsRes, groupsRes, esaResRaw, cbtSecRes] = await Promise.all([
      sb
        .from('exam_question_sets')
        .select('id, exam_id, set_label, drive_file_id, file_url, qp_structure_json, created_at')
        .in('exam_id', uniqIds)
        .order('created_at', { ascending: true }),
      sb
        .from('exam_groups')
        .select('id, exam_id, group_name, examiner_id, examiner_ids, results_returned, created_at')
        .in('exam_id', uniqIds)
        .order('created_at', { ascending: true }),
      sb
        .from('exam_student_assignments')
        .select(
          'id, exam_id, student_id, question_set_id, cbt_drawn_question_ids, group_id, result_returned, late_submission_allowed, late_submission_deadline, late_override_by, late_override_reason, is_late_submission, attempt_started_at, personal_end_time, personal_submission_deadline',
        )
        .in('exam_id', uniqIds),
      sb
        .from('cbt_sections')
        .select('exam_id, questions_to_pick, marks_per_question')
        .in('exam_id', uniqIds),
    ]);

    let esaRes = esaResRaw;
    if (esaRes.error && isMissingColumnError(esaRes.error.message)) {
      esaRes = await sb
        .from('exam_student_assignments')
        .select(
          'id, exam_id, student_id, question_set_id, group_id, result_returned, late_submission_allowed, late_submission_deadline, late_override_by, late_override_reason, is_late_submission',
        )
        .in('exam_id', uniqIds) as typeof esaResRaw;
    }

    if (!cbtSecRes.error) {
      for (const s of cbtSecRes.data || []) {
        const eid = String(s.exam_id);
        const pick = Math.max(0, Number(s.questions_to_pick || 0));
        const marks = Math.max(0, Number(s.marks_per_question || 0));
        const cur = cbtSummaryByExam.get(eid) || { totalMarks: 0, questionCount: 0 };
        cur.questionCount += pick;
        cur.totalMarks = Math.round((cur.totalMarks + pick * marks) * 100) / 100;
        cbtSummaryByExam.set(eid, cur);
      }
    } else if (!isMissingRelationError(cbtSecRes.error)) {
      throw new Error(cbtSecRes.error.message);
    }

    if (!setsRes.error) {
      for (const r of setsRes.data || []) {
        const eid = String(r.exam_id);
        const list = setsByExam.get(eid) || [];
        list.push({
          id: String(r.id),
          exam_id: eid,
          set_label: String(r.set_label),
          drive_file_id: r.drive_file_id ? String(r.drive_file_id) : null,
          file_url: r.file_url ? String(r.file_url) : null,
          qp_structure: parseJsonSafe<QPQuestionPart[]>(r.qp_structure_json, []),
          created_at: r.created_at ? String(r.created_at) : undefined,
        });
        setsByExam.set(eid, list);
      }
    } else if (!isMissingRelationError(setsRes.error)) {
      throw new Error(setsRes.error.message);
    }

    if (!groupsRes.error) {
      for (const r of groupsRes.data || []) {
        const eid = String(r.exam_id);
        const primary = r.examiner_id ? String(r.examiner_id) : null;
        const arr = Array.isArray(r.examiner_ids) ? (r.examiner_ids as string[]).map(String) : [];
        const examinerIds = Array.from(new Set([...(primary ? [primary] : []), ...arr]));
        for (const uid of examinerIds) nameLookupIds.add(uid);
        const list = groupsByExam.get(eid) || [];
        list.push({
          id: String(r.id),
          exam_id: eid,
          group_name: String(r.group_name),
          examiner_id: primary || examinerIds[0] || null,
          examiner_ids: examinerIds,
          student_ids: [],
          results_returned: Boolean(r.results_returned),
          created_at: r.created_at ? String(r.created_at) : undefined,
        });
        groupsByExam.set(eid, list);
      }
    } else if (!isMissingRelationError(groupsRes.error)) {
      throw new Error(groupsRes.error.message);
    }

    if (!esaRes.error) {
      for (const r of esaRes.data || []) {
        const rowAny = r as Record<string, unknown>;
        const eid = String(rowAny.exam_id);
        const sid = String(rowAny.student_id);
        const overrideBy = rowAny.late_override_by ? String(rowAny.late_override_by) : null;
        if (overrideBy) nameLookupIds.add(overrideBy);
        let map = assignmentsByExam.get(eid);
        if (!map) {
          map = new Map<string, RawStudentAssignmentRow>();
          assignmentsByExam.set(eid, map);
        }
        map.set(sid, {
          id: String(rowAny.id),
          exam_id: eid,
          student_id: sid,
          question_set_id: rowAny.question_set_id ? String(rowAny.question_set_id) : null,
          cbt_drawn_question_ids: Array.isArray(rowAny.cbt_drawn_question_ids)
            ? (rowAny.cbt_drawn_question_ids as string[]).map(String)
            : null,
          group_id: rowAny.group_id ? String(rowAny.group_id) : null,
          result_returned: Boolean(rowAny.result_returned),
          late_submission_allowed: Boolean(rowAny.late_submission_allowed),
          late_submission_deadline: rowAny.late_submission_deadline ? String(rowAny.late_submission_deadline) : null,
          late_override_by: overrideBy,
          late_override_reason: rowAny.late_override_reason ? String(rowAny.late_override_reason) : null,
          is_late_submission: Boolean(rowAny.is_late_submission),
          attempt_started_at: rowAny.attempt_started_at ? String(rowAny.attempt_started_at) : null,
          personal_end_time: rowAny.personal_end_time ? String(rowAny.personal_end_time) : null,
          personal_submission_deadline: rowAny.personal_submission_deadline
            ? String(rowAny.personal_submission_deadline)
            : null,
        });
      }
    } else if (!isMissingRelationError(esaRes.error)) {
      throw new Error(esaRes.error.message);
    }

    if (nameLookupIds.size > 0) {
      const { data: profs } = await sb
        .from('profiles')
        .select('id, full_name')
        .in('id', Array.from(nameLookupIds));
      for (const p of profs || []) {
        profileNames.set(String(p.id), String(p.full_name));
      }
    }
  } else {
    const db = getSqlite();
    const placeholders = uniqIds.map(() => '?').join(',');

    const secRows = db
      .prepare(
        `SELECT exam_id, questions_to_pick, marks_per_question FROM cbt_sections WHERE exam_id IN (${placeholders})`,
      )
      .all(...uniqIds) as Array<Record<string, unknown>>;
    for (const s of secRows) {
      const eid = String(s.exam_id);
      const pick = Math.max(0, Number(s.questions_to_pick || 0));
      const marks = Math.max(0, Number(s.marks_per_question || 0));
      const cur = cbtSummaryByExam.get(eid) || { totalMarks: 0, questionCount: 0 };
      cur.questionCount += pick;
      cur.totalMarks = Math.round((cur.totalMarks + pick * marks) * 100) / 100;
      cbtSummaryByExam.set(eid, cur);
    }

    const setRows = db
      .prepare(
        `SELECT id, exam_id, set_label, drive_file_id, file_url, qp_structure_json, created_at
         FROM exam_question_sets WHERE exam_id IN (${placeholders}) ORDER BY created_at ASC`,
      )
      .all(...uniqIds) as Array<Record<string, unknown>>;
    for (const r of setRows) {
      const eid = String(r.exam_id);
      const list = setsByExam.get(eid) || [];
      list.push({
        id: String(r.id),
        exam_id: eid,
        set_label: String(r.set_label),
        drive_file_id: r.drive_file_id ? String(r.drive_file_id) : null,
        file_url: r.file_url ? String(r.file_url) : null,
        qp_structure: parseJsonSafe<QPQuestionPart[]>(r.qp_structure_json, []),
        created_at: r.created_at ? String(r.created_at) : undefined,
      });
      setsByExam.set(eid, list);
    }

    const groupRows = db
      .prepare(
        `SELECT id, exam_id, group_name, examiner_id, examiner_ids, results_returned, created_at
         FROM exam_groups WHERE exam_id IN (${placeholders}) ORDER BY created_at ASC`,
      )
      .all(...uniqIds) as Array<Record<string, unknown>>;
    for (const r of groupRows) {
      const eid = String(r.exam_id);
      const primary = r.examiner_id ? String(r.examiner_id) : null;
      const arr = parseJsonSafe<string[]>(r.examiner_ids, []);
      const examinerIds = Array.from(new Set([...(primary ? [primary] : []), ...arr]));
      for (const uid of examinerIds) nameLookupIds.add(uid);
      const list = groupsByExam.get(eid) || [];
      list.push({
        id: String(r.id),
        exam_id: eid,
        group_name: String(r.group_name),
        examiner_id: primary || examinerIds[0] || null,
        examiner_ids: examinerIds,
        student_ids: [],
        results_returned: Boolean(r.results_returned),
        created_at: r.created_at ? String(r.created_at) : undefined,
      });
      groupsByExam.set(eid, list);
    }

    const esaRows = db
      .prepare(
        `SELECT id, exam_id, student_id, question_set_id, cbt_drawn_question_ids, group_id, result_returned, late_submission_allowed,
                late_submission_deadline, late_override_by, late_override_reason, is_late_submission,
                attempt_started_at, personal_end_time, personal_submission_deadline
         FROM exam_student_assignments WHERE exam_id IN (${placeholders})`,
      )
      .all(...uniqIds) as Array<Record<string, unknown>>;
    for (const r of esaRows) {
      const eid = String(r.exam_id);
      const sid = String(r.student_id);
      const overrideBy = r.late_override_by ? String(r.late_override_by) : null;
      if (overrideBy) nameLookupIds.add(overrideBy);
      let map = assignmentsByExam.get(eid);
      if (!map) {
        map = new Map<string, RawStudentAssignmentRow>();
        assignmentsByExam.set(eid, map);
      }
      const parsedDrawn = r.cbt_drawn_question_ids ? parseJsonSafe<string[] | null>(r.cbt_drawn_question_ids, null) : null;
      map.set(sid, {
        id: String(r.id),
        exam_id: eid,
        student_id: sid,
        question_set_id: r.question_set_id ? String(r.question_set_id) : null,
        cbt_drawn_question_ids: parsedDrawn,
        group_id: r.group_id ? String(r.group_id) : null,
        result_returned: Boolean(r.result_returned),
        late_submission_allowed: Boolean(r.late_submission_allowed),
        late_submission_deadline: r.late_submission_deadline ? String(r.late_submission_deadline) : null,
        late_override_by: overrideBy,
        late_override_reason: r.late_override_reason ? String(r.late_override_reason) : null,
        is_late_submission: Boolean(r.is_late_submission),
        attempt_started_at: r.attempt_started_at ? String(r.attempt_started_at) : null,
        personal_end_time: r.personal_end_time ? String(r.personal_end_time) : null,
        personal_submission_deadline: r.personal_submission_deadline
          ? String(r.personal_submission_deadline)
          : null,
      });
    }

    if (nameLookupIds.size > 0) {
      const idsArr = Array.from(nameLookupIds);
      const profRows = db
        .prepare(`SELECT id, full_name FROM profiles WHERE id IN (${idsArr.map(() => '?').join(',')})`)
        .all(...idsArr) as Array<{ id: string; full_name: string }>;
      for (const p of profRows) {
        profileNames.set(String(p.id), String(p.full_name));
      }
    }
  }

  return { setsByExam, groupsByExam, assignmentsByExam, cbtSummaryByExam, profileNames };
}

async function hydrateExams(
  exams: Exam[],
  options?: { requester?: UserProfile },
): Promise<Exam[]> {
  if (exams.length === 0) return [];
  const { setsByExam, groupsByExam, assignmentsByExam, cbtSummaryByExam, profileNames } = await fetchExamRelatedData(
    exams.map((e) => e.id),
  );

  // Also load examiner names for Supabase where join wasn't fetched
  if (isSupabaseConfigured()) {
    const examinerIds = Array.from(new Set(exams.map((e) => e.examiner_id).filter((x): x is string => Boolean(x))));
    const missingNames = examinerIds.filter((id) => !profileNames.has(id));
    if (missingNames.length > 0) {
      const { data: profs } = await getSupabaseAdmin()
        .from('profiles')
        .select('id, full_name')
        .in('id', missingNames);
      for (const p of profs || []) {
        profileNames.set(String(p.id), String(p.full_name));
      }
    }
  }

  const requester = options?.requester;
  const nowMs = Date.now();

  return exams.map((exam) => {
    const rawSets = setsByExam.get(exam.id) || [];
    const rawGroups = groupsByExam.get(exam.id) || [];
    const studentAssignMap = assignmentsByExam.get(exam.id) || new Map<string, RawStudentAssignmentRow>();
    const cbtSummary = cbtSummaryByExam.get(exam.id);

    // Populate assigned counts on sets & student_ids/examiner_names on groups
    const setCounts = new Map<string, number>();
    const groupStudents = new Map<string, string[]>();
    for (const row of studentAssignMap.values()) {
      if (row.question_set_id) {
        setCounts.set(row.question_set_id, (setCounts.get(row.question_set_id) || 0) + 1);
      }
      if (row.group_id) {
        const list = groupStudents.get(row.group_id) || [];
        list.push(row.student_id);
        groupStudents.set(row.group_id, list);
      }
    }

    const hydratedSets: ExamQuestionSet[] = rawSets.map((s) => ({
      ...s,
      assigned_count: setCounts.get(s.id) || 0,
    }));

    const hydratedGroups: ExamGroup[] = rawGroups.map((g) => ({
      ...g,
      examiner_names: g.examiner_ids.map((id) => profileNames.get(id) || 'Teacher'),
      student_ids: groupStudents.get(g.id) || [],
    }));

    const examinerName = exam.examiner_name || (exam.examiner_id ? profileNames.get(exam.examiner_id) : undefined);

    // Student-safe projection: never expose other sets or groups
    if (requester?.role === 'student') {
      const ownAssign = studentAssignMap.get(requester.id);
      const assignedSet = ownAssign?.question_set_id
        ? hydratedSets.find((s) => s.id === ownAssign.question_set_id) || null
        : hydratedSets.length === 1
          ? hydratedSets[0]
          : null;
      const assignedGroup = ownAssign?.group_id
        ? hydratedGroups.find((g) => g.id === ownAssign.group_id) || null
        : null;

      const win = resolveStudentExamWindow(exam, ownAssign ?? null, null, nowMs);
      const canAccessQp = win.canAccessQp;
      const resolvedQpFileId = canAccessQp ? (assignedSet?.drive_file_id ?? exam.qp_drive_file_id) : null;
      const resolvedQpStruct =
        exam.qp_structure_mode === 'per_set' && assignedSet && assignedSet.qp_structure.length > 0
          ? assignedSet.qp_structure
          : exam.qp_structure;

      const studentAssignment: ExamStudentAssignment = {
        id: ownAssign?.id,
        exam_id: exam.id,
        student_id: requester.id,
        question_set_id: assignedSet?.id ?? ownAssign?.question_set_id ?? null,
        set_label: assignedSet?.set_label ?? null,
        qp_drive_file_id: resolvedQpFileId,
        qp_structure: resolvedQpStruct,
        cbt_drawn_question_ids: ownAssign?.cbt_drawn_question_ids ?? null,
        group_id: assignedGroup?.id ?? ownAssign?.group_id ?? null,
        group_name: assignedGroup?.group_name ?? null,
        result_returned: Boolean(exam.results_returned || ownAssign?.result_returned || assignedGroup?.results_returned),
        late_submission_allowed: Boolean(ownAssign?.late_submission_allowed),
        late_submission_deadline: ownAssign?.late_submission_deadline ?? null,
        late_override_by: ownAssign?.late_override_by ?? null,
        late_override_by_name: ownAssign?.late_override_by ? profileNames.get(ownAssign.late_override_by) || null : null,
        late_override_reason: ownAssign?.late_override_reason ?? null,
        is_late_submission: Boolean(ownAssign?.is_late_submission),
        attempt_started_at: ownAssign?.attempt_started_at ?? null,
        personal_end_time: ownAssign?.personal_end_time ?? null,
        personal_submission_deadline: ownAssign?.personal_submission_deadline ?? null,
      };

      return {
        ...exam,
        examiner_name: examinerName,
        qp_drive_file_id: resolvedQpFileId,
        qp_structure: resolvedQpStruct,
        results_returned: Boolean(exam.results_returned || studentAssignment.result_returned),
        student_assignment: studentAssignment,
        cbt_total_marks: exam.exam_mode === 'cbt' ? cbtSummary?.totalMarks ?? 0 : undefined,
        cbt_question_count: exam.exam_mode === 'cbt' ? cbtSummary?.questionCount ?? 0 : undefined,
      };
    }

    const isCreator =
      requester?.role === 'admin' ||
      (requester ? exam.created_by === requester.id || exam.examiner_id === requester.id : false);
    const myGroups = requester
      ? hydratedGroups.filter((g) => g.examiner_id === requester.id || g.examiner_ids.includes(requester.id))
      : [];

    const setLabelById = new Map(hydratedSets.map((s) => [s.id, s.set_label]));
    const hydratedStudentAssignments: ExamStudentAssignment[] = Array.from(studentAssignMap.values()).map((a) => ({
      id: a.id,
      exam_id: exam.id,
      student_id: a.student_id,
      question_set_id: a.question_set_id,
      set_label: a.question_set_id ? setLabelById.get(a.question_set_id) ?? null : null,
      cbt_drawn_question_ids: a.cbt_drawn_question_ids,
      group_id: a.group_id,
      result_returned: Boolean(a.result_returned),
      late_submission_allowed: Boolean(a.late_submission_allowed),
      late_submission_deadline: a.late_submission_deadline,
      late_override_by: a.late_override_by,
      late_override_by_name: a.late_override_by ? profileNames.get(a.late_override_by) || null : null,
      late_override_reason: a.late_override_reason,
      is_late_submission: Boolean(a.is_late_submission),
      attempt_started_at: a.attempt_started_at,
      personal_end_time: a.personal_end_time,
      personal_submission_deadline: a.personal_submission_deadline,
    }));

    return {
      ...exam,
      examiner_name: examinerName,
      question_sets: hydratedSets,
      groups: hydratedGroups,
      student_assignments: hydratedStudentAssignments,
      is_exam_creator: isCreator,
      my_group_ids: myGroups.map((g) => g.id),
      my_group_names: myGroups.map((g) => g.group_name),
      cbt_total_marks: exam.exam_mode === 'cbt' ? cbtSummary?.totalMarks ?? 0 : undefined,
      cbt_question_count: exam.exam_mode === 'cbt' ? cbtSummary?.questionCount ?? 0 : undefined,
    };
  });
}

export async function listExams(filters?: {
  institution_id?: string | null;
  examiner_id?: string;
  student_id?: string;
  requester?: UserProfile;
  limit?: number;
  offset?: number;
}): Promise<Exam[]> {
  const limit = Math.min(filters?.limit ?? 50, 200);
  const offset = filters?.offset ?? 0;

  let baseExams: Exam[] = [];

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let q = sb
      .from('exams')
      .select(SUPABASE_EXAM_COLS)
      .order('exam_date', { ascending: false })
      .order('start_time', { ascending: false })
      .range(offset, offset + limit - 1);

    if (filters?.institution_id) q = q.eq('institution_id', filters.institution_id);
    if (filters?.examiner_id) q = q.eq('examiner_id', filters.examiner_id);
    if (filters?.student_id) q = q.contains('assigned_student_ids', [filters.student_id]);

    let res: { data: unknown[] | null; error: { message: string } | null } = await q;
    if (res.error && isMissingColumnError(res.error.message)) {
      let fq = sb
        .from('exams')
        .select(SUPABASE_EXAM_FALLBACK_COLS)
        .order('exam_date', { ascending: false })
        .order('start_time', { ascending: false })
        .range(offset, offset + limit - 1);
      if (filters?.institution_id) fq = fq.eq('institution_id', filters.institution_id);
      if (filters?.examiner_id) fq = fq.eq('examiner_id', filters.examiner_id);
      if (filters?.student_id) fq = fq.contains('assigned_student_ids', [filters.student_id]);
      res = await fq;
    }
    if (res.error) throw new Error(res.error.message);
    baseExams = (res.data || []).map((r) => mapSupabaseExam(r as unknown as Record<string, unknown>));
  } else {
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
        `SELECT e.id, e.exam_code, e.institution_id, i.name AS institution_name, e.exam_name, e.exam_date, e.start_time, e.end_time,
                e.submission_window_mins, e.status, e.schedule_mode, e.available_from, e.available_until, e.duration_minutes, e.cutoff_policy,
                e.require_entire_screen, e.allow_mobile_exams, e.record_proctoring, e.exam_mode, e.disable_copy_paste, e.qp_drive_file_id, e.qp_structure, e.qp_structure_mode, e.class_id, e.subject_id, e.class_name, e.subject_name,
                e.created_by, e.examiner_id, p.full_name AS examiner_name, e.multi_examiner_enabled, e.assigned_student_ids,
                e.results_returned, e.created_at
         FROM exams e
         LEFT JOIN institutions i ON i.id = e.institution_id
         LEFT JOIN profiles p ON p.id = e.examiner_id
         ${whereSql}
         ORDER BY e.exam_date DESC, e.start_time DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;

    baseExams = rows.map(mapSqliteExam);
    if (filters?.student_id) {
      baseExams = baseExams.filter((ex) => ex.assigned_student_ids.includes(filters.student_id!));
    }
  }

  if (filters?.requester?.role === 'institution_admin' && filters.requester.institution_id) {
    baseExams = baseExams.filter((ex) => ex.institution_id === filters.requester!.institution_id);
  }

  if (filters?.requester?.role === 'student') {
    baseExams = baseExams.filter((ex) => ex.status !== 'draft');
  }

  const hydrated = await hydrateExams(baseExams, { requester: filters?.requester });
  if (filters?.requester?.role === 'teacher') {
    const uid = filters.requester.id;
    return hydrated.filter((ex) => {
      if (ex.created_by === uid || ex.examiner_id === uid) return true;
      if (ex.multi_examiner_enabled && (ex.my_group_ids?.length || 0) > 0) return true;
      if (!ex.multi_examiner_enabled && !ex.examiner_id && !ex.created_by) return true;
      return false;
    });
  }
  return hydrated;
}

export async function getExamById(examId: string, requester?: UserProfile): Promise<Exam | null> {
  let base: Exam | null = null;
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let res = await sb.from('exams').select(SUPABASE_EXAM_COLS).eq('id', examId).maybeSingle();
    if (res.error && isMissingColumnError(res.error.message)) {
      res = await sb.from('exams').select(SUPABASE_EXAM_FALLBACK_COLS).eq('id', examId).maybeSingle();
    }
    base = res.data ? mapSupabaseExam(res.data as unknown as Record<string, unknown>) : null;
  } else {
    const row = getSqlite()
      .prepare(
        `SELECT e.id, e.exam_code, e.institution_id, i.name AS institution_name, e.exam_name, e.exam_date, e.start_time, e.end_time,
                e.submission_window_mins, e.status, e.schedule_mode, e.available_from, e.available_until, e.duration_minutes, e.cutoff_policy,
                e.require_entire_screen, e.allow_mobile_exams, e.record_proctoring, e.exam_mode, e.disable_copy_paste, e.qp_drive_file_id, e.qp_structure, e.qp_structure_mode, e.class_id, e.subject_id, e.class_name, e.subject_name,
                e.created_by, e.examiner_id, p.full_name AS examiner_name, e.multi_examiner_enabled, e.assigned_student_ids,
                e.results_returned, e.created_at
         FROM exams e
         LEFT JOIN institutions i ON i.id = e.institution_id
         LEFT JOIN profiles p ON p.id = e.examiner_id
         WHERE e.id = ?`,
      )
      .get(examId) as Record<string, unknown> | undefined;
    base = row ? mapSqliteExam(row) : null;
  }

  if (!base) return null;
  if (requester?.role === 'student' && base.status === 'draft') return null;
  if (requester?.role === 'institution_admin' && requester.institution_id && base.institution_id !== requester.institution_id) {
    return null;
  }
  const [hydrated] = await hydrateExams([base], { requester });
  return hydrated ?? base;
}

export async function getTeacherExamAccess(
  examId: string,
  user: UserProfile,
): Promise<{
  exam: Exam | null;
  allowed: boolean;
  isCreatorOrAdmin: boolean;
  myGroups: ExamGroup[];
  myGroupStudentIds: Set<string> | null;
}> {
  const exam = await getExamById(examId, user);
  if (!exam) {
    return { exam: null, allowed: false, isCreatorOrAdmin: false, myGroups: [], myGroupStudentIds: null };
  }
  if (user.role === 'admin') {
    return { exam, allowed: true, isCreatorOrAdmin: true, myGroups: exam.groups || [], myGroupStudentIds: null };
  }
  if (user.role === 'institution_admin') {
    const sameOrg = Boolean(user.institution_id && exam.institution_id === user.institution_id);
    return {
      exam,
      allowed: sameOrg,
      isCreatorOrAdmin: sameOrg,
      myGroups: sameOrg ? exam.groups || [] : [],
      myGroupStudentIds: null,
    };
  }
  if (user.role !== 'teacher') {
    return { exam, allowed: false, isCreatorOrAdmin: false, myGroups: [], myGroupStudentIds: null };
  }
  if (exam.institution_id && user.institution_id && exam.institution_id !== user.institution_id) {
    return { exam, allowed: false, isCreatorOrAdmin: false, myGroups: [], myGroupStudentIds: null };
  }

  const isCreator = exam.created_by === user.id || exam.examiner_id === user.id;
  const myGroups = (exam.groups || []).filter(
    (g) => g.examiner_id === user.id || g.examiner_ids.includes(user.id),
  );

  if (!exam.multi_examiner_enabled) {
    const allowed = isCreator || !exam.examiner_id;
    return { exam, allowed, isCreatorOrAdmin: isCreator, myGroups: [], myGroupStudentIds: null };
  }

  if (isCreator) {
    return { exam, allowed: true, isCreatorOrAdmin: true, myGroups, myGroupStudentIds: null };
  }

  if (myGroups.length === 0) {
    return { exam, allowed: false, isCreatorOrAdmin: false, myGroups: [], myGroupStudentIds: new Set() };
  }

  return {
    exam,
    allowed: true,
    isCreatorOrAdmin: false,
    myGroups,
    myGroupStudentIds: new Set(myGroups.flatMap((g) => g.student_ids)),
  };
}

export async function isStudentAllowedDriveFile(fileId: string, studentId: string): Promise<boolean> {
  const nowMs = Date.now();
  const extractOptionImageIds = (raw: unknown): string[] => {
    const arr = parseJsonSafe<unknown[]>(raw, []);
    if (!Array.isArray(arr)) return [];
    const ids: string[] = [];
    for (const item of arr) {
      if (item && typeof item === 'object') {
        const fid = (item as Record<string, unknown>).image_file_id;
        if (typeof fid === 'string' && fid.trim()) ids.push(fid.trim());
      }
    }
    return ids;
  };

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();

    // Never allow students to access composite proctor recordings of themselves or others
    const { data: recRows, error: recErr } = await sb
      .from('proctor_recordings')
      .select('id')
      .eq('drive_file_id', fileId)
      .limit(1);
    if (!recErr && recRows && recRows.length > 0) {
      return false;
    }

    // Check CBT question media files & option images: only accessible if drawn for this student after exam start
    const [{ data: cbtMediaRows, error: cbtMediaErr }, { data: optMediaRows }] = await Promise.all([
      sb.from('cbt_questions').select('id, exam_id').eq('media_file_id', fileId),
      sb
        .from('cbt_questions')
        .select('id, exam_id, options_json')
        .filter('options_json::text', 'ilike', `%${fileId}%`),
    ]);

    const matchedCbtQs = [
      ...(!cbtMediaErr && cbtMediaRows ? cbtMediaRows : []),
      ...(optMediaRows || []).filter((q) => extractOptionImageIds(q.options_json).includes(fileId)),
    ];

    if (matchedCbtQs.length > 0) {
      for (const q of matchedCbtQs) {
        if (!q.exam_id) continue;
        const ex = await getExamById(String(q.exam_id));
        if (!ex || ex.status === 'draft' || !ex.assigned_student_ids.includes(studentId)) continue;
        const esa = await getStudentExamAssignment(String(q.exam_id), studentId);
        const sched = resolveExamSchedule(ex);
        if (nowMs < sched.windowStartMs) continue;
        const drawn = esa?.cbt_drawn_question_ids || [];
        if (drawn.includes(String(q.id))) return true;
      }
      return false;
    }

    // Check CBT student response recordings: only owning student may access
    const { data: cbtRespMedia, error: cbtRespErr } = await sb
      .from('cbt_responses')
      .select('student_id')
      .or(`audio_file_id.eq.${fileId},screen_rec_file_id.eq.${fileId}`);
    if (!cbtRespErr && cbtRespMedia && cbtRespMedia.length > 0) {
      return cbtRespMedia.some((r) => String(r.student_id) === studentId);
    }

    // Check if fileId is a QP in exam_question_sets
    const { data: setRows } = await sb
      .from('exam_question_sets')
      .select('id, exam_id')
      .eq('drive_file_id', fileId);

    const { data: legacyExamRows } = await sb
      .from('exams')
      .select('id, start_time, end_time, assigned_student_ids, qp_drive_file_id')
      .eq('qp_drive_file_id', fileId);

    const isQpFile = (setRows && setRows.length > 0) || (legacyExamRows && legacyExamRows.length > 0);
    if (!isQpFile) {
      return true; // Answer sheets, checked sheets, doubt attachments
    }

    if (setRows && setRows.length > 0) {
      for (const s of setRows) {
        const esa = await getStudentExamAssignment(String(s.exam_id), studentId);
        if (esa?.question_set_id === s.id) {
          const ex = await getExamById(String(s.exam_id));
          if (ex && ex.status !== 'draft') {
            const win = resolveStudentExamWindow(ex, esa, null, nowMs);
            if (win.canAccessQp) return true;
          }
        }
      }
      return false;
    }

    for (const ex of legacyExamRows || []) {
      const assigned = Array.isArray(ex.assigned_student_ids) ? (ex.assigned_student_ids as string[]) : [];
      if (assigned.includes(studentId)) {
        const { data: setsOnExam } = await sb.from('exam_question_sets').select('id').eq('exam_id', ex.id);
        const esa = await getStudentExamAssignment(String(ex.id), studentId);
        if (setsOnExam && setsOnExam.length > 0) {
          const matchingSet = setRows?.find((sr) => sr.id === esa?.question_set_id);
          if (!matchingSet) continue;
        }
        const fullEx = await getExamById(String(ex.id));
        if (fullEx && fullEx.status !== 'draft') {
          const win = resolveStudentExamWindow(fullEx, esa, null, nowMs);
          if (win.canAccessQp) return true;
        }
      }
    }
    return false;
  }

  const db = getSqlite();

  const recRow = db
    .prepare(`SELECT id FROM proctor_recordings WHERE drive_file_id = ? LIMIT 1`)
    .get(fileId) as { id: string } | undefined;
  if (recRow) return false;

  const cbtMediaRows = db
    .prepare(`SELECT id, exam_id, media_file_id, options_json FROM cbt_questions WHERE media_file_id = ? OR options_json LIKE ?`)
    .all(fileId, `%${fileId}%`) as Array<{ id: string; exam_id: string | null; media_file_id: string | null; options_json: string }>;
  const matchedCbtQs = cbtMediaRows.filter(
    (q) => q.media_file_id === fileId || extractOptionImageIds(q.options_json).includes(fileId),
  );
  if (matchedCbtQs.length > 0) {
    for (const q of matchedCbtQs) {
      if (!q.exam_id) continue;
      const ex = await getExamById(q.exam_id);
      if (!ex || ex.status === 'draft' || !ex.assigned_student_ids.includes(studentId)) continue;
      const sched = resolveExamSchedule(ex);
      if (nowMs < sched.windowStartMs) continue;
      const esa = db
        .prepare(`SELECT cbt_drawn_question_ids FROM exam_student_assignments WHERE exam_id = ? AND student_id = ?`)
        .get(q.exam_id, studentId) as { cbt_drawn_question_ids?: string | null } | undefined;
      const drawn = parseJsonSafe<string[]>(esa?.cbt_drawn_question_ids, []);
      if (drawn.includes(q.id)) return true;
    }
    return false;
  }

  const cbtRespMedia = db
    .prepare(`SELECT student_id FROM cbt_responses WHERE audio_file_id = ? OR screen_rec_file_id = ?`)
    .all(fileId, fileId) as Array<{ student_id: string }>;
  if (cbtRespMedia.length > 0) {
    return cbtRespMedia.some((r) => r.student_id === studentId);
  }

  const setRows = db
    .prepare(`SELECT id, exam_id FROM exam_question_sets WHERE drive_file_id = ?`)
    .all(fileId) as Array<{ id: string; exam_id: string }>;
  const legacyExamRows = db
    .prepare(`SELECT id, start_time, end_time, assigned_student_ids FROM exams WHERE qp_drive_file_id = ?`)
    .all(fileId) as Array<{ id: string; start_time: string; end_time: string; assigned_student_ids: string }>;

  if (setRows.length === 0 && legacyExamRows.length === 0) {
    return true;
  }

  if (setRows.length > 0) {
    for (const s of setRows) {
      const esa = await getStudentExamAssignment(s.exam_id, studentId);
      if (esa?.question_set_id === s.id) {
        const ex = await getExamById(s.exam_id);
        if (ex && ex.status !== 'draft') {
          const win = resolveStudentExamWindow(ex, esa, null, nowMs);
          if (win.canAccessQp) return true;
        }
      }
    }
    return false;
  }

  for (const ex of legacyExamRows) {
    const assigned = parseJsonSafe<string[]>(ex.assigned_student_ids, []);
    if (assigned.includes(studentId)) {
      const fullEx = await getExamById(ex.id);
      const esa = await getStudentExamAssignment(ex.id, studentId);
      if (fullEx && fullEx.status !== 'draft') {
        const win = resolveStudentExamWindow(fullEx, esa, null, nowMs);
        if (win.canAccessQp) return true;
      }
    }
  }
  return false;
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
  status?: ExamStatus;
  schedule_mode?: ScheduleMode;
  available_from?: string | null;
  available_until?: string | null;
  duration_minutes?: number | null;
  cutoff_policy?: CutoffPolicy;
  require_entire_screen?: boolean;
  allow_mobile_exams?: boolean;
  record_proctoring?: boolean;
  exam_mode?: ExamMode;
  disable_copy_paste?: boolean;
  qp_drive_file_id: string | null;
  qp_structure: QPQuestionPart[];
  qp_structure_mode?: QPStructureMode;
  class_id?: string | null;
  subject_id?: string | null;
  class_name?: string | null;
  subject_name?: string | null;
  created_by?: string | null;
  examiner_id: string;
  multi_examiner_enabled?: boolean;
  assigned_student_ids: string[];
  question_sets?: Array<{
    id?: string;
    set_label: string;
    drive_file_id: string | null;
    file_url?: string | null;
    qp_structure?: QPQuestionPart[];
  }>;
  groups?: Array<{
    id?: string;
    group_name: string;
    examiner_ids: string[];
    student_ids: string[];
  }>;
}): Promise<Exam> {
  const uniqueStudents = Array.from(new Set((input.assigned_student_ids || []).filter(Boolean)));
  const examMode: ExamMode = input.exam_mode === 'cbt' ? 'cbt' : 'paper';
  const examStatus: ExamStatus = input.status === 'draft' ? 'draft' : 'published';
  const scheduleMode: ScheduleMode = input.schedule_mode === 'flexible' ? 'flexible' : 'fixed';
  const availableFrom = scheduleMode === 'flexible' ? (input.available_from || input.start_time) : null;
  const availableUntil = scheduleMode === 'flexible' ? (input.available_until || input.end_time) : null;
  const durationMinutes =
    input.duration_minutes && Number(input.duration_minutes) > 0
      ? Math.round(Number(input.duration_minutes))
      : Math.max(5, Math.round(Math.max(60_000, Date.parse(input.end_time) - Date.parse(input.start_time)) / 60_000));
  const cutoffPolicy: CutoffPolicy = input.cutoff_policy === 'full_duration' ? 'full_duration' : 'hard_cutoff';
  const requireEntireScreen =
    input.require_entire_screen !== undefined ? Boolean(input.require_entire_screen) : true;
  const allowMobileExams =
    input.allow_mobile_exams !== undefined ? Boolean(input.allow_mobile_exams) : true;
  const recordProctoring =
    input.record_proctoring !== undefined
      ? Boolean(input.record_proctoring)
      : scheduleMode === 'flexible';
  const disableCopyPaste = input.disable_copy_paste !== undefined ? Boolean(input.disable_copy_paste) : true;
  const qpMode: QPStructureMode = input.qp_structure_mode === 'per_set' ? 'per_set' : 'shared';
  const multiExaminer = Boolean(input.multi_examiner_enabled);

  // Normalize sets (fallback to single set if qp_drive_file_id provided)
  const rawSets =
    examMode === 'cbt'
      ? []
      : Array.isArray(input.question_sets)
        ? input.question_sets.filter((s) => s.set_label?.trim() || s.drive_file_id)
        : [];
  const normalizedSets =
    examMode === 'cbt'
      ? []
      : rawSets.length > 0
        ? rawSets.map((s, idx) => ({
            id: s.id && !s.id.startsWith('tmp_') ? s.id : crypto.randomUUID(),
            set_label: (s.set_label || `Set ${String.fromCharCode(65 + idx)}`).trim(),
            drive_file_id: s.drive_file_id || null,
            file_url: s.file_url || (s.drive_file_id ? `/api/files/${encodeURIComponent(s.drive_file_id)}/raw` : null),
            qp_structure: Array.isArray(s.qp_structure) && s.qp_structure.length > 0 ? s.qp_structure : input.qp_structure,
          }))
        : input.qp_drive_file_id
          ? [
              {
                id: crypto.randomUUID(),
                set_label: 'Set A',
                drive_file_id: input.qp_drive_file_id,
                file_url: `/api/files/${encodeURIComponent(input.qp_drive_file_id)}/raw`,
                qp_structure: input.qp_structure,
              },
            ]
          : [];

  const primaryDriveFileId = examMode === 'cbt' ? null : (normalizedSets[0]?.drive_file_id ?? input.qp_drive_file_id ?? null);

  // Enforce mutually exclusive student-to-group assignment
  const rawGroups = multiExaminer && Array.isArray(input.groups) ? input.groups : [];
  const claimedStudents = new Set<string>();
  const normalizedGroups = rawGroups
    .filter((g) => g.group_name?.trim())
    .map((g) => {
      const examinerIds = Array.from(new Set((g.examiner_ids || []).filter(Boolean)));
      const cleanStudentIds: string[] = [];
      for (const sid of g.student_ids || []) {
        if (!uniqueStudents.includes(sid)) continue;
        if (claimedStudents.has(sid)) {
          throw new Error('A student cannot be assigned to multiple examiner groups in the same exam');
        }
        claimedStudents.add(sid);
        cleanStudentIds.push(sid);
      }
      return {
        id: g.id && !g.id.startsWith('tmp_') ? g.id : crypto.randomUUID(),
        group_name: g.group_name.trim(),
        examiner_id: examinerIds[0] || input.examiner_id,
        examiner_ids: examinerIds.length > 0 ? examinerIds : [input.examiner_id],
        student_ids: cleanStudentIds,
      };
    });

  let examId = input.id;
  let existingExam: Exam | null = null;
  if (examId) {
    existingExam = await getExamById(examId);
  }

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const basePayload = {
      exam_code: input.exam_code.trim(),
      institution_id: input.institution_id,
      exam_name: input.exam_name.trim(),
      exam_date: input.exam_date,
      start_time: input.start_time,
      end_time: input.end_time,
      submission_window_mins: input.submission_window_mins,
      qp_drive_file_id: primaryDriveFileId,
      qp_structure: input.qp_structure,
      examiner_id: input.examiner_id,
      assigned_student_ids: uniqueStudents,
    };
    const extendedPayload = {
      ...basePayload,
      status: examStatus,
      schedule_mode: scheduleMode,
      available_from: availableFrom,
      available_until: availableUntil,
      duration_minutes: durationMinutes,
      cutoff_policy: cutoffPolicy,
      require_entire_screen: requireEntireScreen,
      allow_mobile_exams: allowMobileExams,
      record_proctoring: recordProctoring,
      exam_mode: examMode,
      disable_copy_paste: disableCopyPaste,
      qp_structure_mode: qpMode,
      class_id: input.class_id || null,
      subject_id: input.subject_id || null,
      class_name: input.class_name?.trim() || null,
      subject_name: input.subject_name?.trim() || null,
      created_by: existingExam?.created_by || input.created_by || input.examiner_id,
      multi_examiner_enabled: multiExaminer,
    };

    if (examId) {
      let res = await sb.from('exams').update(extendedPayload).eq('id', examId).select('id').single();
      if (res.error && isMissingColumnError(res.error.message)) {
        const { allow_mobile_exams: _ame, class_id: _cid, subject_id: _sid, ...midPayload } = extendedPayload;
        res = await sb.from('exams').update(midPayload).eq('id', examId).select('id').single();
        if (res.error && isMissingColumnError(res.error.message)) {
          res = await sb.from('exams').update(basePayload).eq('id', examId).select('id').single();
        }
      }
      if (res.error || !res.data) throw new Error(res.error?.message || 'Failed to update exam');
    } else {
      let res = await sb.from('exams').insert(extendedPayload).select('id').single();
      if (res.error && isMissingColumnError(res.error.message)) {
        const { allow_mobile_exams: _ame, class_id: _cid, subject_id: _sid, ...midPayload } = extendedPayload;
        res = await sb.from('exams').insert(midPayload).select('id').single();
        if (res.error && isMissingColumnError(res.error.message)) {
          res = await sb.from('exams').insert(basePayload).select('id').single();
        }
      }
      if (res.error || !res.data) throw new Error(res.error?.message || 'Failed to create exam');
      examId = String(res.data.id);
    }

    // Sync sets, groups & student assignments
    const { assignmentsByExam } = await fetchExamRelatedData([examId]);
    const existingAssigns = assignmentsByExam.get(examId) || new Map<string, RawStudentAssignmentRow>();

    // Delete removed sets & upsert current sets
    const setIds = normalizedSets.map((s) => s.id);
    const { error: existingSetsErr } = await sb.from('exam_question_sets').select('id').eq('exam_id', examId);
    if (!existingSetsErr) {
      if (setIds.length === 0) {
        await sb.from('exam_question_sets').delete().eq('exam_id', examId);
      } else {
        const { data: oldSets } = await sb.from('exam_question_sets').select('id').eq('exam_id', examId);
        const toDelete = (oldSets || []).map((s) => String(s.id)).filter((id) => !setIds.includes(id));
        if (toDelete.length > 0) {
          await sb.from('exam_question_sets').delete().in('id', toDelete);
        }
        await sb.from('exam_question_sets').upsert(
          normalizedSets.map((s) => ({
            id: s.id,
            exam_id: examId!,
            set_label: s.set_label,
            drive_file_id: s.drive_file_id,
            file_url: s.file_url,
            qp_structure_json: s.qp_structure,
          })),
          { onConflict: 'id' },
        );
      }

      // Sync exam_groups
      if (!multiExaminer) {
        await sb.from('exam_groups').delete().eq('exam_id', examId);
      } else {
        const grpIds = normalizedGroups.map((g) => g.id);
        const { data: oldGrps } = await sb.from('exam_groups').select('id').eq('exam_id', examId);
        const delGrps = (oldGrps || []).map((g) => String(g.id)).filter((id) => !grpIds.includes(id));
        if (delGrps.length > 0) {
          await sb.from('exam_groups').delete().in('id', delGrps);
        }
        if (normalizedGroups.length > 0) {
          await sb.from('exam_groups').upsert(
            normalizedGroups.map((g) => ({
              id: g.id,
              exam_id: examId!,
              group_name: g.group_name,
              examiner_id: g.examiner_id,
              examiner_ids: g.examiner_ids,
            })),
            { onConflict: 'id' },
          );
        }
      }

      // Preserve already locked sets if exam started or sets weren't replaced; assign newly added students evenly
      const prevSetMap = new Map<string, string | null>();
      for (const [sid, row] of existingAssigns.entries()) {
        prevSetMap.set(sid, row.question_set_id);
      }
      const examStarted = existingExam ? Date.now() >= Date.parse(existingExam.start_time) : false;
      const setMap = balancedShuffleAssignSets(uniqueStudents, normalizedSets, prevSetMap, Boolean(existingExam && (examStarted || prevSetMap.size > 0)));

      const studentToGroup = new Map<string, string | null>();
      for (const g of normalizedGroups) {
        for (const sid of g.student_ids) studentToGroup.set(sid, g.id);
      }

      // Remove unassigned students
      const toRemove = Array.from(existingAssigns.keys()).filter((sid) => !uniqueStudents.includes(sid));
      if (toRemove.length > 0) {
        await sb.from('exam_student_assignments').delete().eq('exam_id', examId).in('student_id', toRemove);
      }

      if (uniqueStudents.length > 0) {
        const nowIso = new Date().toISOString();
        const upsertRows = uniqueStudents.map((sid) => {
          const prev = existingAssigns.get(sid);
          return {
            exam_id: examId!,
            student_id: sid,
            question_set_id: setMap.get(sid) ?? null,
            cbt_drawn_question_ids: prev?.cbt_drawn_question_ids ?? null,
            group_id: multiExaminer ? (studentToGroup.get(sid) ?? null) : null,
            result_returned: prev?.result_returned ?? false,
            late_submission_allowed: prev?.late_submission_allowed ?? false,
            late_submission_deadline: prev?.late_submission_deadline ?? null,
            late_override_by: prev?.late_override_by ?? null,
            late_override_reason: prev?.late_override_reason ?? null,
            is_late_submission: prev?.is_late_submission ?? false,
            attempt_started_at: prev?.attempt_started_at ?? null,
            personal_end_time: prev?.personal_end_time ?? null,
            personal_submission_deadline: prev?.personal_submission_deadline ?? null,
            updated_at: nowIso,
          };
        });
        const upRes = await sb.from('exam_student_assignments').upsert(upsertRows, { onConflict: 'exam_id,student_id' });
        if (upRes.error && isMissingColumnError(upRes.error.message)) {
          await sb.from('exam_student_assignments').upsert(
            upsertRows.map(({ cbt_drawn_question_ids: _ignored, attempt_started_at: _a, personal_end_time: _b, personal_submission_deadline: _c, ...rest }) => rest),
            { onConflict: 'exam_id,student_id' },
          );
        }
      }
    }

    return (await getExamById(examId))!;
  }

  const db = getSqlite();
  const now = new Date().toISOString();
  if (examId) {
    db.prepare(`
      UPDATE exams
      SET exam_code = ?, institution_id = ?, exam_name = ?, exam_date = ?, start_time = ?, end_time = ?,
          submission_window_mins = ?, status = ?, schedule_mode = ?, available_from = ?, available_until = ?,
          duration_minutes = ?, cutoff_policy = ?, require_entire_screen = ?, allow_mobile_exams = ?, record_proctoring = ?,
          exam_mode = ?, disable_copy_paste = ?, qp_drive_file_id = ?, qp_structure = ?, qp_structure_mode = ?,
          class_id = ?, subject_id = ?, class_name = ?, subject_name = ?, examiner_id = ?, multi_examiner_enabled = ?, assigned_student_ids = ?
      WHERE id = ?
    `).run(
      input.exam_code.trim(),
      input.institution_id,
      input.exam_name.trim(),
      input.exam_date,
      input.start_time,
      input.end_time,
      input.submission_window_mins,
      examStatus,
      scheduleMode,
      availableFrom,
      availableUntil,
      durationMinutes,
      cutoffPolicy,
      requireEntireScreen ? 1 : 0,
      allowMobileExams ? 1 : 0,
      recordProctoring ? 1 : 0,
      examMode,
      disableCopyPaste ? 1 : 0,
      primaryDriveFileId,
      JSON.stringify(input.qp_structure),
      qpMode,
      input.class_id || null,
      input.subject_id || null,
      input.class_name?.trim() || null,
      input.subject_name?.trim() || null,
      input.examiner_id,
      multiExaminer ? 1 : 0,
      JSON.stringify(uniqueStudents),
      examId,
    );
  } else {
    examId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO exams (
        id, exam_code, institution_id, exam_name, exam_date, start_time, end_time,
        submission_window_mins, status, schedule_mode, available_from, available_until,
        duration_minutes, cutoff_policy, require_entire_screen, allow_mobile_exams, record_proctoring,
        exam_mode, disable_copy_paste, qp_drive_file_id, qp_structure, qp_structure_mode,
        class_id, subject_id, class_name, subject_name, created_by, examiner_id, multi_examiner_enabled,
        assigned_student_ids, results_returned, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(
      examId,
      input.exam_code.trim(),
      input.institution_id,
      input.exam_name.trim(),
      input.exam_date,
      input.start_time,
      input.end_time,
      input.submission_window_mins,
      examStatus,
      scheduleMode,
      availableFrom,
      availableUntil,
      durationMinutes,
      cutoffPolicy,
      requireEntireScreen ? 1 : 0,
      allowMobileExams ? 1 : 0,
      recordProctoring ? 1 : 0,
      examMode,
      disableCopyPaste ? 1 : 0,
      primaryDriveFileId,
      JSON.stringify(input.qp_structure),
      qpMode,
      input.class_id || null,
      input.subject_id || null,
      input.class_name?.trim() || null,
      input.subject_name?.trim() || null,
      input.created_by || input.examiner_id,
      input.examiner_id,
      multiExaminer ? 1 : 0,
      JSON.stringify(uniqueStudents),
      now,
    );
  }

  // Sync SQLite sets, groups, and student assignments atomically
  const existingEsa = db
    .prepare(`SELECT student_id, question_set_id, cbt_drawn_question_ids, group_id, result_returned, late_submission_allowed, late_submission_deadline, late_override_by, late_override_reason, is_late_submission, attempt_started_at, personal_end_time, personal_submission_deadline FROM exam_student_assignments WHERE exam_id = ?`)
    .all(examId) as Array<Record<string, unknown>>;
  const prevEsaMap = new Map<string, Record<string, unknown>>();
  const prevSetMap = new Map<string, string | null>();
  for (const r of existingEsa) {
    const sid = String(r.student_id);
    prevEsaMap.set(sid, r);
    prevSetMap.set(sid, r.question_set_id ? String(r.question_set_id) : null);
  }

  const prevGrpReturned = new Map<string, number>();
  const oldGrps = db.prepare(`SELECT id, results_returned FROM exam_groups WHERE exam_id = ?`).all(examId) as Array<{ id: string; results_returned: number }>;
  for (const g of oldGrps) prevGrpReturned.set(g.id, g.results_returned);

  db.prepare(`DELETE FROM exam_student_assignments WHERE exam_id = ?`).run(examId);
  db.prepare(`DELETE FROM exam_question_sets WHERE exam_id = ?`).run(examId);
  db.prepare(`DELETE FROM exam_groups WHERE exam_id = ?`).run(examId);

  const insSet = db.prepare(`
    INSERT INTO exam_question_sets (id, exam_id, set_label, drive_file_id, file_url, qp_structure_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const s of normalizedSets) {
    insSet.run(s.id, examId, s.set_label, s.drive_file_id, s.file_url, JSON.stringify(s.qp_structure), now);
  }

  const studentToGroup = new Map<string, string | null>();
  if (multiExaminer) {
    const insGrp = db.prepare(`
      INSERT INTO exam_groups (id, exam_id, group_name, examiner_id, examiner_ids, results_returned, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const g of normalizedGroups) {
      insGrp.run(
        g.id,
        examId,
        g.group_name,
        g.examiner_id,
        JSON.stringify(g.examiner_ids),
        prevGrpReturned.get(g.id) ?? 0,
        now,
      );
      for (const sid of g.student_ids) studentToGroup.set(sid, g.id);
    }
  }

  const examStarted = existingExam ? Date.now() >= resolveExamSchedule(existingExam).windowStartMs : false;
  const setMap = balancedShuffleAssignSets(
    uniqueStudents,
    normalizedSets,
    prevSetMap,
    Boolean(existingExam && (examStarted || prevSetMap.size > 0)),
  );

  const insEsa = db.prepare(`
    INSERT INTO exam_student_assignments (
      id, exam_id, student_id, question_set_id, cbt_drawn_question_ids, group_id, result_returned,
      late_submission_allowed, late_submission_deadline, late_override_by,
      late_override_reason, is_late_submission, attempt_started_at, personal_end_time, personal_submission_deadline,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const sid of uniqueStudents) {
    const prev = prevEsaMap.get(sid);
    insEsa.run(
      crypto.randomUUID(),
      examId,
      sid,
      setMap.get(sid) ?? null,
      prev?.cbt_drawn_question_ids ? String(prev.cbt_drawn_question_ids) : null,
      multiExaminer ? (studentToGroup.get(sid) ?? null) : null,
      prev ? Number(prev.result_returned || 0) : 0,
      prev ? Number(prev.late_submission_allowed || 0) : 0,
      prev?.late_submission_deadline ? String(prev.late_submission_deadline) : null,
      prev?.late_override_by ? String(prev.late_override_by) : null,
      prev?.late_override_reason ? String(prev.late_override_reason) : null,
      prev ? Number(prev.is_late_submission || 0) : 0,
      prev?.attempt_started_at ? String(prev.attempt_started_at) : null,
      prev?.personal_end_time ? String(prev.personal_end_time) : null,
      prev?.personal_submission_deadline ? String(prev.personal_submission_deadline) : null,
      now,
      now,
    );
  }

  return (await getExamById(examId))!;
}

export async function reshuffleExamQuestionSets(examId: string): Promise<Exam> {
  const exam = await getExamById(examId);
  if (!exam) throw new Error('Exam not found');
  if (Date.now() >= resolveExamSchedule(exam).windowStartMs) {
    throw new Error('Cannot reshuffle question paper sets once the exam has started');
  }
  const sets = exam.question_sets || [];
  if (sets.length < 2) {
    throw new Error('At least two question paper sets are required to reshuffle');
  }

  const setMap = balancedShuffleAssignSets(exam.assigned_student_ids, sets, undefined, false);
  const nowIso = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data: existingRows } = await sb
      .from('exam_student_assignments')
      .select('student_id, group_id, result_returned, late_submission_allowed, late_submission_deadline, late_override_by, late_override_reason, is_late_submission')
      .eq('exam_id', examId);
    const prevByStudent = new Map((existingRows || []).map((r) => [String(r.student_id), r]));

    await sb.from('exam_student_assignments').upsert(
      exam.assigned_student_ids.map((sid) => {
        const prev = prevByStudent.get(sid);
        return {
          exam_id: examId,
          student_id: sid,
          question_set_id: setMap.get(sid) ?? null,
          group_id: prev?.group_id ?? null,
          result_returned: prev?.result_returned ?? false,
          late_submission_allowed: prev?.late_submission_allowed ?? false,
          late_submission_deadline: prev?.late_submission_deadline ?? null,
          late_override_by: prev?.late_override_by ?? null,
          late_override_reason: prev?.late_override_reason ?? null,
          is_late_submission: prev?.is_late_submission ?? false,
          updated_at: nowIso,
        };
      }),
      { onConflict: 'exam_id,student_id' },
    );
    return (await getExamById(examId))!;
  }

  const db = getSqlite();
  for (const sid of exam.assigned_student_ids) {
    const qSetId = setMap.get(sid) ?? null;
    const existing = db
      .prepare(`SELECT id FROM exam_student_assignments WHERE exam_id = ? AND student_id = ?`)
      .get(examId, sid) as { id: string } | undefined;
    if (existing) {
      db.prepare(`UPDATE exam_student_assignments SET question_set_id = ?, updated_at = ? WHERE id = ?`).run(
        qSetId,
        nowIso,
        existing.id,
      );
    } else {
      db.prepare(
        `INSERT INTO exam_student_assignments (id, exam_id, student_id, question_set_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(crypto.randomUUID(), examId, sid, qSetId, nowIso, nowIso);
    }
  }
  return (await getExamById(examId))!;
}

export async function markExamResultsReturned(examId: string): Promise<Exam> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { error } = await sb.from('exams').update({ results_returned: true }).eq('id', examId);
    if (error) throw new Error(error.message);
    await sb.from('exam_groups').update({ results_returned: true }).eq('exam_id', examId);
    await sb.from('exam_student_assignments').update({ result_returned: true }).eq('exam_id', examId);
    await sb.from('submissions').update({ result_returned: true }).eq('exam_id', examId);
    return (await getExamById(examId))!;
  }

  const db = getSqlite();
  db.prepare(`UPDATE exams SET results_returned = 1 WHERE id = ?`).run(examId);
  db.prepare(`UPDATE exam_groups SET results_returned = 1 WHERE exam_id = ?`).run(examId);
  db.prepare(`UPDATE exam_student_assignments SET result_returned = 1 WHERE exam_id = ?`).run(examId);
  db.prepare(`UPDATE submissions SET result_returned = 1 WHERE exam_id = ?`).run(examId);
  return (await getExamById(examId))!;
}

export async function markExamGroupResultsReturned(
  examId: string,
  groupIds: string[],
): Promise<{ exam: Exam; returnedStudentIds: string[] }> {
  const exam = await getExamById(examId);
  if (!exam) throw new Error('Exam not found');
  const targetGroups = (exam.groups || []).filter((g) => groupIds.includes(g.id));
  const studentIds = Array.from(new Set(targetGroups.flatMap((g) => g.student_ids)));

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (groupIds.length > 0) {
      await sb.from('exam_groups').update({ results_returned: true }).eq('exam_id', examId).in('id', groupIds);
      await sb.from('exam_student_assignments').update({ result_returned: true }).eq('exam_id', examId).in('group_id', groupIds);
    }
    if (studentIds.length > 0) {
      await sb.from('submissions').update({ result_returned: true }).eq('exam_id', examId).in('student_id', studentIds);
    }
    const updatedExam = (await getExamById(examId))!;
    return { exam: updatedExam, returnedStudentIds: studentIds };
  }

  const db = getSqlite();
  if (groupIds.length > 0) {
    const gp = groupIds.map(() => '?').join(',');
    db.prepare(`UPDATE exam_groups SET results_returned = 1 WHERE exam_id = ? AND id IN (${gp})`).run(examId, ...groupIds);
    db.prepare(`UPDATE exam_student_assignments SET result_returned = 1 WHERE exam_id = ? AND group_id IN (${gp})`).run(examId, ...groupIds);
  }
  if (studentIds.length > 0) {
    const sp = studentIds.map(() => '?').join(',');
    db.prepare(`UPDATE submissions SET result_returned = 1 WHERE exam_id = ? AND student_id IN (${sp})`).run(examId, ...studentIds);
  }

  return { exam: (await getExamById(examId))!, returnedStudentIds: studentIds };
}

export async function setLateSubmissionOverride(input: {
  examId: string;
  studentId: string;
  teacherId: string;
  allowed: boolean;
  deadline: string | null;
  reason: string | null;
}): Promise<ExamStudentAssignment> {
  const nowIso = new Date().toISOString();
  const cleanReason = input.reason?.trim() ? input.reason.trim() : null;
  const deadlineIso = input.allowed ? (input.deadline ? new Date(input.deadline).toISOString() : null) : null;

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data: existing } = await sb
      .from('exam_student_assignments')
      .select('id, question_set_id, group_id, result_returned, is_late_submission')
      .eq('exam_id', input.examId)
      .eq('student_id', input.studentId)
      .maybeSingle();

    const payload = {
      exam_id: input.examId,
      student_id: input.studentId,
      question_set_id: existing?.question_set_id ?? null,
      group_id: existing?.group_id ?? null,
      result_returned: existing?.result_returned ?? false,
      late_submission_allowed: input.allowed,
      late_submission_deadline: deadlineIso,
      late_override_by: input.allowed ? input.teacherId : null,
      late_override_reason: input.allowed ? cleanReason : null,
      is_late_submission: existing?.is_late_submission ?? false,
      updated_at: nowIso,
    };

    const { data, error } = await sb
      .from('exam_student_assignments')
      .upsert(payload, { onConflict: 'exam_id,student_id' })
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to update late submission override');

    const { data: teacherProf } = await sb.from('profiles').select('full_name').eq('id', input.teacherId).maybeSingle();
    return {
      id: String(data.id),
      exam_id: String(data.exam_id),
      student_id: String(data.student_id),
      question_set_id: data.question_set_id ? String(data.question_set_id) : null,
      group_id: data.group_id ? String(data.group_id) : null,
      result_returned: Boolean(data.result_returned),
      late_submission_allowed: Boolean(data.late_submission_allowed),
      late_submission_deadline: data.late_submission_deadline ? String(data.late_submission_deadline) : null,
      late_override_by: data.late_override_by ? String(data.late_override_by) : null,
      late_override_by_name: teacherProf?.full_name ? String(teacherProf.full_name) : null,
      late_override_reason: data.late_override_reason ? String(data.late_override_reason) : null,
      is_late_submission: Boolean(data.is_late_submission),
    };
  }

  const db = getSqlite();
  const existing = db
    .prepare(`SELECT id, question_set_id, group_id, result_returned, is_late_submission FROM exam_student_assignments WHERE exam_id = ? AND student_id = ?`)
    .get(input.examId, input.studentId) as Record<string, unknown> | undefined;

  if (existing) {
    db.prepare(
      `UPDATE exam_student_assignments
       SET late_submission_allowed = ?, late_submission_deadline = ?, late_override_by = ?, late_override_reason = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      input.allowed ? 1 : 0,
      deadlineIso,
      input.allowed ? input.teacherId : null,
      input.allowed ? cleanReason : null,
      nowIso,
      String(existing.id),
    );
  } else {
    db.prepare(
      `INSERT INTO exam_student_assignments (
        id, exam_id, student_id, late_submission_allowed, late_submission_deadline,
        late_override_by, late_override_reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      crypto.randomUUID(),
      input.examId,
      input.studentId,
      input.allowed ? 1 : 0,
      deadlineIso,
      input.allowed ? input.teacherId : null,
      input.allowed ? cleanReason : null,
      nowIso,
      nowIso,
    );
  }

  const row = db
    .prepare(`SELECT * FROM exam_student_assignments WHERE exam_id = ? AND student_id = ?`)
    .get(input.examId, input.studentId) as Record<string, unknown>;
  const teacherProf = db.prepare(`SELECT full_name FROM profiles WHERE id = ?`).get(input.teacherId) as { full_name?: string } | undefined;

  return {
    id: String(row.id),
    exam_id: String(row.exam_id),
    student_id: String(row.student_id),
    question_set_id: row.question_set_id ? String(row.question_set_id) : null,
    group_id: row.group_id ? String(row.group_id) : null,
    result_returned: Boolean(row.result_returned),
    late_submission_allowed: Boolean(row.late_submission_allowed),
    late_submission_deadline: row.late_submission_deadline ? String(row.late_submission_deadline) : null,
    late_override_by: row.late_override_by ? String(row.late_override_by) : null,
    late_override_by_name: teacherProf?.full_name || null,
    late_override_reason: row.late_override_reason ? String(row.late_override_reason) : null,
    is_late_submission: Boolean(row.is_late_submission),
  };
}

export async function getStudentExamAssignment(examId: string, studentId: string): Promise<ExamStudentAssignment | null> {
  const { setsByExam, groupsByExam, assignmentsByExam, profileNames } = await fetchExamRelatedData([examId]);
  const assign = assignmentsByExam.get(examId)?.get(studentId);
  if (!assign) return null;
  const setObj = (setsByExam.get(examId) || []).find((s) => s.id === assign.question_set_id);
  const grpObj = (groupsByExam.get(examId) || []).find((g) => g.id === assign.group_id);
  return {
    ...assign,
    set_label: setObj?.set_label ?? null,
    group_name: grpObj?.group_name ?? null,
    late_override_by_name: assign.late_override_by ? profileNames.get(assign.late_override_by) || null : null,
  };
}

// --- Submissions & Proctoring ---

const SUPABASE_SUBMISSION_COLS =
  'id, exam_id, student_id, status, started_at, submitted_at, exited_at, tab_switch_count, proctor_logs, client_platform, proctor_mode, answer_sheet_file_id, checked_sheet_file_id, question_marks, question_remarks, total_marks, is_checked, result_returned, is_late_submission';
const SUPABASE_SUBMISSION_FALLBACK_COLS =
  'id, exam_id, student_id, status, started_at, submitted_at, exited_at, tab_switch_count, proctor_logs, answer_sheet_file_id, checked_sheet_file_id, question_marks, total_marks, is_checked';

function enrichSubmissionWithAssignment(
  sub: Submission,
  esa: RawStudentAssignmentRow | undefined,
  setsById: Map<string, ExamQuestionSet>,
  groupsById: Map<string, ExamGroup>,
  profileNames: Map<string, string>,
  examResultsReturned: boolean,
  recChunkCount = 0,
): Submission {
  const setObj = esa?.question_set_id ? setsById.get(esa.question_set_id) : undefined;
  const grpObj = esa?.group_id ? groupsById.get(esa.group_id) : undefined;
  return {
    ...sub,
    question_set_id: esa?.question_set_id ?? null,
    set_label: setObj?.set_label ?? null,
    group_id: esa?.group_id ?? null,
    group_name: grpObj?.group_name ?? null,
    result_returned: Boolean(examResultsReturned || sub.result_returned || esa?.result_returned || grpObj?.results_returned),
    late_submission_allowed: Boolean(esa?.late_submission_allowed),
    late_submission_deadline: esa?.late_submission_deadline ?? null,
    late_override_by: esa?.late_override_by ?? null,
    late_override_by_name: esa?.late_override_by ? profileNames.get(esa.late_override_by) || null : null,
    late_override_reason: esa?.late_override_reason ?? null,
    is_late_submission: Boolean(sub.is_late_submission || esa?.is_late_submission),
    attempt_started_at: esa?.attempt_started_at ?? null,
    personal_end_time: esa?.personal_end_time ?? null,
    personal_submission_deadline: esa?.personal_submission_deadline ?? null,
    recording_chunk_count: recChunkCount,
  };
}

export async function startStudentExamAttempt(
  exam: Exam,
  studentId: string,
): Promise<{ assignment: ExamStudentAssignment; submission: Submission; exam: Exam }> {
  const nowMs = Date.now();
  const sched = resolveExamSchedule(exam);
  if (nowMs < sched.windowStartMs) {
    throw new Error('Exam availability window has not opened yet');
  }

  let existingEsa = await getStudentExamAssignment(exam.id, studentId);
  const sub = await getOrCreateSubmission(exam.id, studentId);
  if (sub.status === 'submitted') {
    throw new Error('This examination has already been submitted');
  }

  const win = resolveStudentExamWindow(exam, existingEsa, sub, nowMs);
  if (!win.canEnterRoom) {
    throw new Error('The examination window has closed');
  }

  const nowIso = new Date(nowMs).toISOString();

  // For flexible window exams, lock attempt_started_at & personal deadlines once on first start
  if (sched.isFlexible && !existingEsa?.attempt_started_at) {
    const deadlines = computeFlexibleAttemptDeadlines(exam, nowMs);
    if (isSupabaseConfigured()) {
      const sb = getSupabaseAdmin();
      if (existingEsa?.id) {
        const upd = await sb
          .from('exam_student_assignments')
          .update({
            attempt_started_at: deadlines.attemptStartedAtIso,
            personal_end_time: deadlines.personalEndTimeIso,
            personal_submission_deadline: deadlines.personalSubmissionDeadlineIso,
            updated_at: nowIso,
          })
          .eq('id', existingEsa.id)
          .is('attempt_started_at', null);
        if (upd.error && isMissingColumnError(upd.error.message)) {
          // Graceful no-op if schema hasn't migrated columns yet
        }
      } else {
        await sb.from('exam_student_assignments').insert({
          exam_id: exam.id,
          student_id: studentId,
          attempt_started_at: deadlines.attemptStartedAtIso,
          personal_end_time: deadlines.personalEndTimeIso,
          personal_submission_deadline: deadlines.personalSubmissionDeadlineIso,
          created_at: nowIso,
          updated_at: nowIso,
        });
      }
    } else {
      const db = getSqlite();
      if (existingEsa?.id) {
        db.prepare(
          `UPDATE exam_student_assignments
           SET attempt_started_at = COALESCE(attempt_started_at, ?),
               personal_end_time = COALESCE(personal_end_time, ?),
               personal_submission_deadline = COALESCE(personal_submission_deadline, ?),
               updated_at = ?
           WHERE id = ?`,
        ).run(
          deadlines.attemptStartedAtIso,
          deadlines.personalEndTimeIso,
          deadlines.personalSubmissionDeadlineIso,
          nowIso,
          existingEsa.id,
        );
      } else {
        db.prepare(
          `INSERT INTO exam_student_assignments (
             id, exam_id, student_id, attempt_started_at, personal_end_time, personal_submission_deadline, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          crypto.randomUUID(),
          exam.id,
          studentId,
          deadlines.attemptStartedAtIso,
          deadlines.personalEndTimeIso,
          deadlines.personalSubmissionDeadlineIso,
          nowIso,
          nowIso,
        );
      }
    }
    existingEsa = await getStudentExamAssignment(exam.id, studentId);
  }

  const updatedSub = await appendProctorEvents(
    exam.id,
    studentId,
    [{ type: 'started_paper', timestamp: nowIso, detail: sched.isFlexible ? 'Flexible attempt started' : 'Started paper' }],
    'in_progress',
  );

  return {
    assignment: existingEsa || {
      exam_id: exam.id,
      student_id: studentId,
      question_set_id: null,
      result_returned: false,
      late_submission_allowed: false,
      late_submission_deadline: null,
      late_override_by: null,
      late_override_reason: null,
      is_late_submission: false,
    },
    submission: updatedSub,
    exam,
  };
}

export async function saveProctorRecordingChunk(input: {
  institutionId: string | null;
  examId: string;
  studentId: string;
  chunkIndex: number;
  driveFileId: string;
  fileUrl: string | null;
  startOffsetSec: number;
  durationSec: number;
  fileSizeBytes: number;
}): Promise<ProctorRecordingChunk> {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data, error } = await sb
      .from('proctor_recordings')
      .upsert(
        {
          id,
          institution_id: input.institutionId,
          exam_id: input.examId,
          student_id: input.studentId,
          chunk_index: input.chunkIndex,
          drive_file_id: input.driveFileId,
          file_url: input.fileUrl,
          start_offset_sec: input.startOffsetSec,
          duration_sec: input.durationSec,
          file_size_bytes: input.fileSizeBytes,
        },
        { onConflict: 'exam_id,student_id,chunk_index' },
      )
      .select('id, institution_id, exam_id, student_id, chunk_index, drive_file_id, file_url, start_offset_sec, duration_sec, file_size_bytes, created_at')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to record proctoring chunk');
    return {
      id: String(data.id),
      institution_id: data.institution_id ? String(data.institution_id) : null,
      exam_id: String(data.exam_id),
      student_id: String(data.student_id),
      chunk_index: Number(data.chunk_index),
      drive_file_id: String(data.drive_file_id),
      file_url: data.file_url ? String(data.file_url) : null,
      start_offset_sec: Number(data.start_offset_sec || 0),
      duration_sec: Number(data.duration_sec || 0),
      file_size_bytes: Number(data.file_size_bytes || 0),
      created_at: String(data.created_at || createdAt),
    };
  }

  const db = getSqlite();
  db.prepare(
    `INSERT INTO proctor_recordings (
       id, institution_id, exam_id, student_id, chunk_index, drive_file_id, file_url, start_offset_sec, duration_sec, file_size_bytes, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(exam_id, student_id, chunk_index) DO UPDATE SET
       drive_file_id = excluded.drive_file_id,
       file_url = excluded.file_url,
       start_offset_sec = excluded.start_offset_sec,
       duration_sec = excluded.duration_sec,
       file_size_bytes = excluded.file_size_bytes`,
  ).run(
    id,
    input.institutionId,
    input.examId,
    input.studentId,
    input.chunkIndex,
    input.driveFileId,
    input.fileUrl,
    input.startOffsetSec,
    input.durationSec,
    input.fileSizeBytes,
    createdAt,
  );

  return {
    id,
    institution_id: input.institutionId,
    exam_id: input.examId,
    student_id: input.studentId,
    chunk_index: input.chunkIndex,
    drive_file_id: input.driveFileId,
    file_url: input.fileUrl,
    start_offset_sec: input.startOffsetSec,
    duration_sec: input.durationSec,
    file_size_bytes: input.fileSizeBytes,
    created_at: createdAt,
  };
}

export async function listProctorRecordingsForStudent(
  examId: string,
  studentId: string,
): Promise<ProctorRecordingChunk[]> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data, error } = await sb
      .from('proctor_recordings')
      .select('id, institution_id, exam_id, student_id, chunk_index, drive_file_id, file_url, start_offset_sec, duration_sec, file_size_bytes, created_at')
      .eq('exam_id', examId)
      .eq('student_id', studentId)
      .order('chunk_index', { ascending: true });
    if (error) {
      if (isMissingRelationError(error)) return [];
      throw new Error(error.message);
    }
    return (data || []).map((r) => ({
      id: String(r.id),
      institution_id: r.institution_id ? String(r.institution_id) : null,
      exam_id: String(r.exam_id),
      student_id: String(r.student_id),
      chunk_index: Number(r.chunk_index),
      drive_file_id: String(r.drive_file_id),
      file_url: r.file_url ? String(r.file_url) : null,
      start_offset_sec: Number(r.start_offset_sec || 0),
      duration_sec: Number(r.duration_sec || 0),
      file_size_bytes: Number(r.file_size_bytes || 0),
      created_at: String(r.created_at),
    }));
  }

  const db = getSqlite();
  const rows = db
    .prepare(
      `SELECT id, institution_id, exam_id, student_id, chunk_index, drive_file_id, file_url, start_offset_sec, duration_sec, file_size_bytes, created_at
       FROM proctor_recordings WHERE exam_id = ? AND student_id = ? ORDER BY chunk_index ASC`,
    )
    .all(examId, studentId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    institution_id: r.institution_id ? String(r.institution_id) : null,
    exam_id: String(r.exam_id),
    student_id: String(r.student_id),
    chunk_index: Number(r.chunk_index),
    drive_file_id: String(r.drive_file_id),
    file_url: r.file_url ? String(r.file_url) : null,
    start_offset_sec: Number(r.start_offset_sec || 0),
    duration_sec: Number(r.duration_sec || 0),
    file_size_bytes: Number(r.file_size_bytes || 0),
    created_at: String(r.created_at),
  }));
}

export async function listSubmissionsForExam(examId: string): Promise<Submission[]> {
  const exam = await getExamById(examId);
  if (!exam) throw new Error('Exam not found');

  const { setsByExam, groupsByExam, assignmentsByExam, profileNames } = await fetchExamRelatedData([examId]);
  const setsById = new Map((setsByExam.get(examId) || []).map((s) => [s.id, s]));
  const groupsById = new Map((groupsByExam.get(examId) || []).map((g) => [g.id, g]));
  const esaMap = assignmentsByExam.get(examId) || new Map<string, RawStudentAssignmentRow>();

  const nowMs = Date.now();
  const isStudentPastClose = (esa: RawStudentAssignmentRow | undefined, subStatus?: SubmissionStatus): boolean => {
    const win = resolveStudentExamWindow(exam, esa ?? null, subStatus ? { status: subStatus } : null, nowMs);
    return win.phase === 'closed' && !win.lateOverrideActive;
  };

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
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

    const reviewCounts = new Map<string, number>();
    if (exam.exam_mode === 'cbt') {
      const { data: revRows, error: revErr } = await sb
        .from('cbt_responses')
        .select('student_id')
        .eq('exam_id', examId)
        .eq('needs_manual_review', true);
      if (!revErr) {
        for (const r of revRows || []) {
          const sid = String(r.student_id);
          reviewCounts.set(sid, (reviewCounts.get(sid) || 0) + 1);
        }
      }
    }

    const recCounts = new Map<string, number>();
    const { data: recRows, error: recErr } = await sb
      .from('proctor_recordings')
      .select('student_id')
      .eq('exam_id', examId);
    if (!recErr) {
      for (const r of recRows || []) {
        const sid = String(r.student_id);
        recCounts.set(sid, (recCounts.get(sid) || 0) + 1);
      }
    }

    const { data: students } = await sb
      .from('profiles')
      .select('id, full_name, candidate_or_staff_id, class_name')
      .in('id', exam.assigned_student_ids.length > 0 ? exam.assigned_student_ids : ['00000000-0000-0000-0000-000000000000']);

    const subByStudent = new Map(subs.map((s) => [String(s.student_id), s as unknown as Record<string, unknown>]));
    const studentMap = new Map((students || []).map((st) => [String(st.id), st]));

    return exam.assigned_student_ids.map((sid) => {
      const st = studentMap.get(sid);
      const sub = subByStudent.get(sid);
      const esa = esaMap.get(sid);
      const needsReviewCount = reviewCounts.get(sid) || 0;
      const chunkCount = recCounts.get(sid) || 0;
      if (sub) {
        const mapped = mapSupabaseSubmission(sub);
        const pastClose = isStudentPastClose(esa, mapped.status);
        const computedStatus: SubmissionStatus =
          pastClose && mapped.status !== 'submitted' && !mapped.answer_sheet_file_id
            ? 'unattempted'
            : mapped.status;
        return enrichSubmissionWithAssignment(
          {
            ...mapped,
            status: computedStatus,
            needs_review_count: exam.exam_mode === 'cbt' ? needsReviewCount : undefined,
            student_name: st?.full_name ? String(st.full_name) : 'Assigned Student',
            candidate_id: st?.candidate_or_staff_id ? String(st.candidate_or_staff_id) : undefined,
            class_name: st?.class_name ? String(st.class_name) : undefined,
          },
          esa,
          setsById,
          groupsById,
          profileNames,
          exam.results_returned,
          chunkCount,
        );
      }
      const pastClose = isStudentPastClose(esa);
      return enrichSubmissionWithAssignment(
        {
          id: `pending_${sid}`,
          exam_id: examId,
          student_id: sid,
          student_name: st?.full_name ? String(st.full_name) : 'Assigned Student',
          candidate_id: st?.candidate_or_staff_id ? String(st.candidate_or_staff_id) : undefined,
          class_name: st?.class_name ? String(st.class_name) : undefined,
          status: pastClose ? 'unattempted' : 'not_started',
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
          needs_review_count: exam.exam_mode === 'cbt' ? needsReviewCount : undefined,
        },
        esa,
        setsById,
        groupsById,
        profileNames,
        exam.results_returned,
        chunkCount,
      );
    });
  }

  const db = getSqlite();
  const subRows = db
    .prepare(
      `SELECT s.id, s.exam_id, s.student_id, p.full_name AS student_name, p.candidate_or_staff_id AS candidate_id, p.class_name,
              s.status, s.started_at, s.submitted_at, s.exited_at, s.tab_switch_count, s.proctor_logs, s.client_platform, s.proctor_mode,
              s.answer_sheet_file_id, s.checked_sheet_file_id, s.question_marks, s.question_remarks, s.evaluator_name, s.checked_at,
              s.total_marks, s.is_checked, s.result_returned, s.is_late_submission
       FROM submissions s
       LEFT JOIN profiles p ON p.id = s.student_id
       WHERE s.exam_id = ?`,
    )
    .all(examId) as Array<Record<string, unknown>>;

  const reviewCounts = new Map<string, number>();
  if (exam.exam_mode === 'cbt') {
    const revRows = db
      .prepare(
        `SELECT student_id, COUNT(*) AS cnt FROM cbt_responses WHERE exam_id = ? AND needs_manual_review = 1 GROUP BY student_id`,
      )
      .all(examId) as Array<{ student_id: string; cnt: number }>;
    for (const r of revRows) {
      reviewCounts.set(String(r.student_id), Number(r.cnt || 0));
    }
  }

  const recCounts = new Map<string, number>();
  const recRows = db
    .prepare(`SELECT student_id, COUNT(*) AS cnt FROM proctor_recordings WHERE exam_id = ? GROUP BY student_id`)
    .all(examId) as Array<{ student_id: string; cnt: number }>;
  for (const r of recRows) {
    recCounts.set(String(r.student_id), Number(r.cnt || 0));
  }

  const subByStudent = new Map<string, Submission>();
  for (const r of subRows) {
    const mapped = mapSqliteSubmission(r);
    subByStudent.set(mapped.student_id, mapped);
  }

  const result: Submission[] = [];
  for (const sid of exam.assigned_student_ids) {
    const existing = subByStudent.get(sid);
    const esa = esaMap.get(sid);
    const needsReviewCount = reviewCounts.get(sid) || 0;
    const chunkCount = recCounts.get(sid) || 0;
    if (existing) {
      const pastClose = isStudentPastClose(esa, existing.status);
      if (pastClose && existing.status !== 'submitted' && !existing.answer_sheet_file_id) {
        existing.status = 'unattempted';
      }
      if (exam.exam_mode === 'cbt') {
        existing.needs_review_count = needsReviewCount;
      }
      result.push(
        enrichSubmissionWithAssignment(existing, esa, setsById, groupsById, profileNames, exam.results_returned, chunkCount),
      );
    } else {
      const st = db
        .prepare(`SELECT full_name, candidate_or_staff_id, class_name FROM profiles WHERE id = ?`)
        .get(sid) as { full_name: string; candidate_or_staff_id: string | null; class_name: string | null } | undefined;

      const pastClose = isStudentPastClose(esa);
      result.push(
        enrichSubmissionWithAssignment(
          {
            id: `pending_${sid}`,
            exam_id: examId,
            student_id: sid,
            student_name: st?.full_name || 'Assigned Student',
            candidate_id: st?.candidate_or_staff_id || undefined,
            class_name: st?.class_name || undefined,
            status: pastClose ? 'unattempted' : 'not_started',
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
            needs_review_count: exam.exam_mode === 'cbt' ? needsReviewCount : undefined,
          },
          esa,
          setsById,
          groupsById,
          profileNames,
          exam.results_returned,
          chunkCount,
        ),
      );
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
      `SELECT id, exam_id, student_id, status, started_at, submitted_at, exited_at, tab_switch_count, proctor_logs, client_platform, proctor_mode, answer_sheet_file_id, checked_sheet_file_id, question_marks, question_remarks, evaluator_name, checked_at, total_marks, is_checked, result_returned, is_late_submission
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
      `SELECT id, exam_id, student_id, status, started_at, submitted_at, exited_at, tab_switch_count, proctor_logs, client_platform, proctor_mode, answer_sheet_file_id, checked_sheet_file_id, question_marks, question_remarks, evaluator_name, checked_at, total_marks, is_checked, result_returned, is_late_submission
       FROM submissions WHERE id = ?`,
    )
    .get(id) as Record<string, unknown>;
  return mapSqliteSubmission(created);
}

export async function listStudentSubmissions(studentId: string): Promise<Submission[]> {
  let subs: Submission[] = [];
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
    subs = rows.map((row) => mapSupabaseSubmission(row));
  } else {
    const rows = getSqlite()
      .prepare(
        `SELECT id, exam_id, student_id, status, started_at, submitted_at, exited_at, tab_switch_count, proctor_logs, client_platform, proctor_mode, answer_sheet_file_id, checked_sheet_file_id, question_marks, question_remarks, evaluator_name, checked_at, total_marks, is_checked, result_returned, is_late_submission
         FROM submissions WHERE student_id = ?`,
      )
      .all(studentId) as Array<Record<string, unknown>>;
    subs = rows.map(mapSqliteSubmission);
  }

  if (subs.length === 0) return [];
  const { setsByExam, groupsByExam, assignmentsByExam, profileNames } = await fetchExamRelatedData(
    subs.map((s) => s.exam_id),
  );
  return subs.map((s) => {
    const esa = assignmentsByExam.get(s.exam_id)?.get(studentId);
    const setsById = new Map((setsByExam.get(s.exam_id) || []).map((x) => [x.id, x]));
    const groupsById = new Map((groupsByExam.get(s.exam_id) || []).map((x) => [x.id, x]));
    return enrichSubmissionWithAssignment(s, esa, setsById, groupsById, profileNames, false);
  });
}

export async function appendProctorEvents(
  examId: string,
  studentId: string,
  events: ProctorLogEvent[],
  statusUpdate?: SubmissionStatus,
  meta?: { client_platform?: ClientPlatform | null; proctor_mode?: ProctorMode | null },
): Promise<Submission> {
  const sub = await getOrCreateSubmission(examId, studentId);
  const nextLogs = [...sub.proctor_logs, ...events].slice(-500);
  const tabIncrement = events.filter((e) => e.type === 'tab_switch' || e.type === 'window_blur').length;
  const nextTabCount = sub.tab_switch_count + tabIncrement;
  const startedAt =
    sub.started_at || events.find((e) => e.type === 'started_paper' || e.type === 'entered_room')?.timestamp || null;
  const exitedAt = events.find((e) => e.type === 'exited_room')?.timestamp || sub.exited_at;
  const nextStatus = statusUpdate || (sub.status === 'not_started' ? 'in_progress' : sub.status);
  const nextPlatform = meta?.client_platform ?? sub.client_platform ?? null;
  const nextProctorMode = meta?.proctor_mode ?? sub.proctor_mode ?? null;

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
    const baseUpdate = {
      status: nextStatus,
      started_at: startedAt,
      exited_at: exitedAt,
      tab_switch_count: nextTabCount,
      proctor_logs: mergedLogs,
    };
    let updRes = await sb
      .from('submissions')
      .update({
        ...baseUpdate,
        ...(nextPlatform ? { client_platform: nextPlatform } : {}),
        ...(nextProctorMode ? { proctor_mode: nextProctorMode } : {}),
      })
      .eq('id', sub.id)
      .select(SUPABASE_SUBMISSION_COLS)
      .single();
    if (updRes.error && isMissingColumnError(updRes.error.message)) {
      updRes = await sb
        .from('submissions')
        .update(baseUpdate)
        .eq('id', sub.id)
        .select(SUPABASE_SUBMISSION_FALLBACK_COLS)
        .single();
    }
    if (updRes.error || !updRes.data) throw new Error(updRes.error?.message || 'Failed to update proctor telemetry');
    return {
      ...mapSupabaseSubmission(updRes.data as unknown as Record<string, unknown>),
      proctor_logs: nextLogs,
      client_platform: nextPlatform ?? undefined,
      proctor_mode: nextProctorMode ?? undefined,
    };
  }

  getSqlite()
    .prepare(
      `UPDATE submissions SET status = ?, started_at = ?, exited_at = ?, tab_switch_count = ?, proctor_logs = ?, client_platform = ?, proctor_mode = ? WHERE id = ?`,
    )
    .run(nextStatus, startedAt, exitedAt, nextTabCount, JSON.stringify(nextLogs), nextPlatform, nextProctorMode, sub.id);

  return {
    ...sub,
    status: nextStatus,
    started_at: startedAt,
    exited_at: exitedAt,
    tab_switch_count: nextTabCount,
    proctor_logs: nextLogs,
    client_platform: nextPlatform ?? undefined,
    proctor_mode: nextProctorMode ?? undefined,
  };
}

export async function saveStudentAnswerSubmission(
  examId: string,
  studentId: string,
  answerSheetFileId: string,
  isLateSubmission = false,
): Promise<Submission> {
  const sub = await getOrCreateSubmission(examId, studentId);
  const now = new Date().toISOString();
  const nextLogs: ProctorLogEvent[] = [
    ...sub.proctor_logs,
    { type: 'submitted', timestamp: now, detail: `File ${answerSheetFileId}${isLateSubmission ? ' (Late Override)' : ''}` },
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
        is_late_submission: isLateSubmission,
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

    // Lock late override immediately upon submission
    await sb
      .from('exam_student_assignments')
      .update({
        late_submission_allowed: false,
        is_late_submission: isLateSubmission,
        updated_at: now,
      })
      .eq('exam_id', examId)
      .eq('student_id', studentId);

    const esa = await getStudentExamAssignment(examId, studentId);
    return {
      ...mapSupabaseSubmission(updRes.data as unknown as Record<string, unknown>),
      proctor_logs: nextLogs,
      question_set_id: esa?.question_set_id ?? null,
      set_label: esa?.set_label ?? null,
      group_id: esa?.group_id ?? null,
      group_name: esa?.group_name ?? null,
      late_submission_allowed: false,
      is_late_submission: isLateSubmission,
    };
  }

  const db = getSqlite();
  db.prepare(
    `UPDATE submissions SET status = 'submitted', submitted_at = ?, answer_sheet_file_id = ?, proctor_logs = ?, is_late_submission = ? WHERE id = ?`,
  ).run(now, answerSheetFileId, JSON.stringify(nextLogs), isLateSubmission ? 1 : 0, sub.id);

  db.prepare(
    `UPDATE exam_student_assignments SET late_submission_allowed = 0, is_late_submission = ?, updated_at = ? WHERE exam_id = ? AND student_id = ?`,
  ).run(isLateSubmission ? 1 : 0, now, examId, studentId);

  const esa = await getStudentExamAssignment(examId, studentId);

  return {
    ...sub,
    status: 'submitted',
    submitted_at: now,
    answer_sheet_file_id: answerSheetFileId,
    proctor_logs: nextLogs,
    question_set_id: esa?.question_set_id ?? null,
    set_label: esa?.set_label ?? null,
    group_id: esa?.group_id ?? null,
    group_name: esa?.group_name ?? null,
    late_submission_allowed: false,
    is_late_submission: isLateSubmission,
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
      const esa = await getStudentExamAssignment(input.examId, input.studentId);
      const mappedFb = mapSupabaseSubmission(fb.data as unknown as Record<string, unknown>);
      return {
        ...mappedFb,
        set_label: esa?.set_label ?? null,
        group_id: esa?.group_id ?? null,
        group_name: esa?.group_name ?? null,
        result_returned: Boolean(mappedFb.result_returned || esa?.result_returned),
        is_late_submission: Boolean(mappedFb.is_late_submission || esa?.is_late_submission),
      };
    }

    if (res.error || !res.data) throw new Error(res.error?.message || 'Failed to save checked paper');
    const esa = await getStudentExamAssignment(input.examId, input.studentId);
    const mapped = mapSupabaseSubmission(res.data as unknown as Record<string, unknown>);
    return {
      ...mapped,
      evaluator_name: input.evaluatorName || mapped.evaluator_name,
      checked_at: checkedAt,
      set_label: esa?.set_label ?? null,
      group_id: esa?.group_id ?? null,
      group_name: esa?.group_name ?? null,
      result_returned: Boolean(mapped.result_returned || esa?.result_returned),
      is_late_submission: Boolean(mapped.is_late_submission || esa?.is_late_submission),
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

  const esa = await getStudentExamAssignment(input.examId, input.studentId);
  return {
    ...sub,
    checked_sheet_file_id: input.checkedSheetFileId,
    question_marks: input.questionMarks,
    question_remarks: cleanRemarks,
    evaluator_name: input.evaluatorName,
    checked_at: checkedAt,
    total_marks: input.totalMarks,
    is_checked: true,
    set_label: esa?.set_label ?? null,
    group_id: esa?.group_id ?? null,
    group_name: esa?.group_name ?? null,
    result_returned: Boolean(sub.result_returned || esa?.result_returned),
    is_late_submission: Boolean(sub.is_late_submission || esa?.is_late_submission),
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

// --- Delete Exam Preview & Safe Cascade (Preserving Bank Questions & Cleaning Drive) ---

export async function getExamDeletePreview(examId: string): Promise<ExamDeletePreview | null> {
  const exam = await getExamById(examId);
  if (!exam) return null;

  const sched = resolveExamSchedule(exam);
  const nowMs = Date.now();
  const closeMs = sched.isFlexible ? sched.windowEndMs : sched.windowEndMs + sched.submissionWindowMins * 60_000;
  const isOngoing = exam.status !== 'draft' && nowMs >= sched.windowStartMs && nowMs <= closeMs;

  let submissionsCount = 0;
  let bankPreservedCount = 0;

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const [subRes, bankRes] = await Promise.all([
      sb
        .from('submissions')
        .select('id', { count: 'exact', head: true })
        .eq('exam_id', examId)
        .in('status', ['in_progress', 'submitted']),
      sb
        .from('cbt_questions')
        .select('id', { count: 'exact', head: true })
        .eq('exam_id', examId)
        .eq('is_in_bank', true),
    ]);
    submissionsCount = subRes.count ?? 0;
    if (!bankRes.error) bankPreservedCount = bankRes.count ?? 0;
  } else {
    const db = getSqlite();
    const subRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM submissions WHERE exam_id = ? AND status IN ('in_progress', 'submitted')`)
      .get(examId) as { cnt: number };
    const bankRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM cbt_questions WHERE exam_id = ? AND is_in_bank = 1`)
      .get(examId) as { cnt: number };
    submissionsCount = subRow?.cnt ?? 0;
    bankPreservedCount = bankRow?.cnt ?? 0;
  }

  return {
    exam_id: exam.id,
    exam_code: exam.exam_code,
    exam_name: exam.exam_name,
    exam_mode: exam.exam_mode,
    submissions_count: submissionsCount,
    is_ongoing: isOngoing,
    cbt_bank_preserved_count: bankPreservedCount,
  };
}

export async function deleteExamWithCascade(examId: string): Promise<{
  deleted: boolean;
  driveDeletedCount: number;
  preservedBankCount: number;
}> {
  const exam = await getExamById(examId);
  if (!exam) throw new Error('Exam not found');

  let driveDeletedCount = 0;
  const folderTargets = [
    `exams/${exam.exam_code}`,
    `submissions/${exam.exam_code}`,
    `checked/${exam.exam_code}`,
  ];
  const driveResults = await Promise.all(
    folderTargets.map((path) => deleteFolderTree(path).catch(() => ({ deletedCount: 0 }))),
  );
  for (const r of driveResults) {
    driveDeletedCount += r.deletedCount || 0;
  }

  let preservedBankCount = 0;
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    // Preserve banked CBT questions cleanly before cascade delete
    const bankRes = await sb
      .from('cbt_questions')
      .update({ exam_id: null, section_id: null })
      .eq('exam_id', examId)
      .eq('is_in_bank', true)
      .select('id');
    if (!bankRes.error) {
      preservedBankCount = (bankRes.data || []).length;
    }
    await sb.from('cbt_questions').delete().eq('exam_id', examId).eq('is_in_bank', false);

    const { error: delErr } = await sb.from('exams').delete().eq('id', examId);
    if (delErr) throw new Error(delErr.message);
    return { deleted: true, driveDeletedCount, preservedBankCount };
  }

  const db = getSqlite();
  const tx = db.transaction(() => {
    const bankInfo = db
      .prepare(`UPDATE cbt_questions SET exam_id = NULL, section_id = NULL WHERE exam_id = ? AND is_in_bank = 1`)
      .run(examId);
    preservedBankCount = bankInfo.changes || 0;
    db.prepare(`DELETE FROM cbt_questions WHERE exam_id = ? AND COALESCE(is_in_bank, 0) = 0`).run(examId);
    db.prepare(`DELETE FROM exams WHERE id = ?`).run(examId);
  });
  tx();

  return { deleted: true, driveDeletedCount, preservedBankCount };
}

// --- Structured Institution Class & Subject Registry ---

export async function getInstitutionRegistry(institutionId: string): Promise<InstitutionRegistryPayload> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const [clsRes, subRes, mapRes] = await Promise.all([
      sb
        .from('institution_classes')
        .select('id, institution_id, class_name, sort_order, is_active, created_at')
        .eq('institution_id', institutionId)
        .order('sort_order', { ascending: true })
        .order('class_name', { ascending: true }),
      sb
        .from('institution_subjects')
        .select('id, institution_id, subject_name, subject_code, is_active, created_at')
        .eq('institution_id', institutionId)
        .order('subject_name', { ascending: true }),
      sb
        .from('class_subject_mappings')
        .select('id, institution_id, class_id, subject_id, created_at')
        .eq('institution_id', institutionId),
    ]);

    if (clsRes.error && isMissingRelationError(clsRes.error)) {
      return { classes: [], subjects: [], mappings: [] };
    }
    if (clsRes.error) throw new Error(clsRes.error.message);
    if (subRes.error) throw new Error(subRes.error.message);
    if (mapRes.error) throw new Error(mapRes.error.message);

    return {
      classes: (clsRes.data || []) as InstitutionClass[],
      subjects: (subRes.data || []) as InstitutionSubject[],
      mappings: (mapRes.data || []) as ClassSubjectMapping[],
    };
  }

  const db = getSqlite();
  const clsRows = db
    .prepare(
      `SELECT id, institution_id, class_name, sort_order, is_active, created_at
       FROM institution_classes WHERE institution_id = ? ORDER BY sort_order ASC, class_name ASC`,
    )
    .all(institutionId) as Array<Record<string, unknown>>;
  const subRows = db
    .prepare(
      `SELECT id, institution_id, subject_name, subject_code, is_active, created_at
       FROM institution_subjects WHERE institution_id = ? ORDER BY subject_name ASC`,
    )
    .all(institutionId) as Array<Record<string, unknown>>;
  const mapRows = db
    .prepare(
      `SELECT id, institution_id, class_id, subject_id, created_at
       FROM class_subject_mappings WHERE institution_id = ?`,
    )
    .all(institutionId) as Array<Record<string, unknown>>;

  return {
    classes: clsRows.map((r) => ({
      id: String(r.id),
      institution_id: String(r.institution_id),
      class_name: String(r.class_name),
      sort_order: Number(r.sort_order ?? 0),
      is_active: Boolean(r.is_active),
      created_at: String(r.created_at),
    })),
    subjects: subRows.map((r) => ({
      id: String(r.id),
      institution_id: String(r.institution_id),
      subject_name: String(r.subject_name),
      subject_code: r.subject_code ? String(r.subject_code) : null,
      is_active: Boolean(r.is_active),
      created_at: String(r.created_at),
    })),
    mappings: mapRows.map((r) => ({
      id: String(r.id),
      institution_id: String(r.institution_id),
      class_id: String(r.class_id),
      subject_id: String(r.subject_id),
      created_at: String(r.created_at),
    })),
  };
}

export async function upsertInstitutionClass(input: {
  id?: string;
  institution_id: string;
  class_name: string;
  sort_order?: number;
  is_active?: boolean;
}): Promise<InstitutionClass> {
  const cleanName = input.class_name.trim();
  if (!cleanName) throw new Error('Class name is required');
  const sortOrder = Number.isFinite(Number(input.sort_order)) ? Number(input.sort_order) : 0;
  const isActive = input.is_active !== undefined ? Boolean(input.is_active) : true;

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (input.id) {
      const { data, error } = await sb
        .from('institution_classes')
        .update({ class_name: cleanName, sort_order: sortOrder, is_active: isActive })
        .eq('id', input.id)
        .eq('institution_id', input.institution_id)
        .select('id, institution_id, class_name, sort_order, is_active, created_at')
        .single();
      if (error || !data) throw new Error(error?.message || 'Failed to update class');
      // Keep denormalized class_name synchronized for profiles & exams linked by class_id
      await Promise.all([
        sb.from('profiles').update({ class_name: cleanName }).eq('class_id', input.id),
        sb.from('exams').update({ class_name: cleanName }).eq('class_id', input.id),
      ]);
      return data as InstitutionClass;
    }

    const { data, error } = await sb
      .from('institution_classes')
      .insert({
        institution_id: input.institution_id,
        class_name: cleanName,
        sort_order: sortOrder,
        is_active: isActive,
      })
      .select('id, institution_id, class_name, sort_order, is_active, created_at')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to create class');
    return data as InstitutionClass;
  }

  const db = getSqlite();
  if (input.id) {
    db.prepare(`UPDATE institution_classes SET class_name = ?, sort_order = ?, is_active = ? WHERE id = ? AND institution_id = ?`).run(
      cleanName,
      sortOrder,
      isActive ? 1 : 0,
      input.id,
      input.institution_id,
    );
    db.prepare(`UPDATE profiles SET class_name = ? WHERE class_id = ?`).run(cleanName, input.id);
    db.prepare(`UPDATE exams SET class_name = ? WHERE class_id = ?`).run(cleanName, input.id);
    const row = db
      .prepare(`SELECT id, institution_id, class_name, sort_order, is_active, created_at FROM institution_classes WHERE id = ?`)
      .get(input.id) as Record<string, unknown>;
    return {
      id: String(row.id),
      institution_id: String(row.institution_id),
      class_name: String(row.class_name),
      sort_order: Number(row.sort_order ?? 0),
      is_active: Boolean(row.is_active),
      created_at: String(row.created_at),
    };
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO institution_classes (id, institution_id, class_name, sort_order, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, input.institution_id, cleanName, sortOrder, isActive ? 1 : 0, now);
  return {
    id,
    institution_id: input.institution_id,
    class_name: cleanName,
    sort_order: sortOrder,
    is_active: isActive,
    created_at: now,
  };
}

export async function deleteInstitutionClass(id: string, institutionId: string): Promise<void> {
  if (isSupabaseConfigured()) {
    const { error } = await getSupabaseAdmin()
      .from('institution_classes')
      .delete()
      .eq('id', id)
      .eq('institution_id', institutionId);
    if (error) throw new Error(error.message);
    return;
  }
  getSqlite()
    .prepare(`DELETE FROM institution_classes WHERE id = ? AND institution_id = ?`)
    .run(id, institutionId);
}

export async function upsertInstitutionSubject(input: {
  id?: string;
  institution_id: string;
  subject_name: string;
  subject_code?: string | null;
  is_active?: boolean;
}): Promise<InstitutionSubject> {
  const cleanName = input.subject_name.trim();
  if (!cleanName) throw new Error('Subject name is required');
  const cleanCode = input.subject_code?.trim() || null;
  const isActive = input.is_active !== undefined ? Boolean(input.is_active) : true;

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (input.id) {
      const { data, error } = await sb
        .from('institution_subjects')
        .update({ subject_name: cleanName, subject_code: cleanCode, is_active: isActive })
        .eq('id', input.id)
        .eq('institution_id', input.institution_id)
        .select('id, institution_id, subject_name, subject_code, is_active, created_at')
        .single();
      if (error || !data) throw new Error(error?.message || 'Failed to update subject');
      await sb.from('exams').update({ subject_name: cleanName }).eq('subject_id', input.id);
      return data as InstitutionSubject;
    }
    const { data, error } = await sb
      .from('institution_subjects')
      .insert({
        institution_id: input.institution_id,
        subject_name: cleanName,
        subject_code: cleanCode,
        is_active: isActive,
      })
      .select('id, institution_id, subject_name, subject_code, is_active, created_at')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to create subject');
    return data as InstitutionSubject;
  }

  const db = getSqlite();
  if (input.id) {
    db.prepare(`UPDATE institution_subjects SET subject_name = ?, subject_code = ?, is_active = ? WHERE id = ? AND institution_id = ?`).run(
      cleanName,
      cleanCode,
      isActive ? 1 : 0,
      input.id,
      input.institution_id,
    );
    db.prepare(`UPDATE exams SET subject_name = ? WHERE subject_id = ?`).run(cleanName, input.id);
    const row = db
      .prepare(`SELECT id, institution_id, subject_name, subject_code, is_active, created_at FROM institution_subjects WHERE id = ?`)
      .get(input.id) as Record<string, unknown>;
    return {
      id: String(row.id),
      institution_id: String(row.institution_id),
      subject_name: String(row.subject_name),
      subject_code: row.subject_code ? String(row.subject_code) : null,
      is_active: Boolean(row.is_active),
      created_at: String(row.created_at),
    };
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO institution_subjects (id, institution_id, subject_name, subject_code, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, input.institution_id, cleanName, cleanCode, isActive ? 1 : 0, now);
  return {
    id,
    institution_id: input.institution_id,
    subject_name: cleanName,
    subject_code: cleanCode,
    is_active: isActive,
    created_at: now,
  };
}

export async function deleteInstitutionSubject(id: string, institutionId: string): Promise<void> {
  if (isSupabaseConfigured()) {
    const { error } = await getSupabaseAdmin()
      .from('institution_subjects')
      .delete()
      .eq('id', id)
      .eq('institution_id', institutionId);
    if (error) throw new Error(error.message);
    return;
  }
  getSqlite()
    .prepare(`DELETE FROM institution_subjects WHERE id = ? AND institution_id = ?`)
    .run(id, institutionId);
}

export async function setClassSubjectMapping(input: {
  institution_id: string;
  class_id: string;
  subject_id: string;
  linked: boolean;
}): Promise<{ linked: boolean }> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (input.linked) {
      const { error } = await sb.from('class_subject_mappings').upsert(
        {
          institution_id: input.institution_id,
          class_id: input.class_id,
          subject_id: input.subject_id,
        },
        { onConflict: 'class_id,subject_id' },
      );
      if (error) throw new Error(error.message);
      return { linked: true };
    }
    const { error } = await sb
      .from('class_subject_mappings')
      .delete()
      .eq('institution_id', input.institution_id)
      .eq('class_id', input.class_id)
      .eq('subject_id', input.subject_id);
    if (error) throw new Error(error.message);
    return { linked: false };
  }

  const db = getSqlite();
  if (input.linked) {
    db.prepare(
      `INSERT OR IGNORE INTO class_subject_mappings (id, institution_id, class_id, subject_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(crypto.randomUUID(), input.institution_id, input.class_id, input.subject_id, new Date().toISOString());
    return { linked: true };
  }
  db.prepare(
    `DELETE FROM class_subject_mappings WHERE institution_id = ? AND class_id = ? AND subject_id = ?`,
  ).run(input.institution_id, input.class_id, input.subject_id);
  return { linked: false };
}

// --- Academic Batch Promotion & Alumni Archiving ---

export async function previewBatchPromotion(input: {
  institutionId: string;
  sourceClassName: string;
  sourceBatchYear: number | null;
}): Promise<{ students: UserProfile[] }> {
  const all = await listUsers({
    institution_id: input.institutionId,
    role: 'student',
    class_name: input.sourceClassName,
    academic_status: 'active',
    limit: 500,
  });
  const filtered = all.filter((s) =>
    input.sourceBatchYear === null ? true : Number(s.batch_year ?? 0) === Number(input.sourceBatchYear),
  );
  return { students: filtered };
}

export async function executeBatchPromotion(input: {
  institutionId: string;
  sourceClassName: string;
  sourceBatchYear: number | null;
  targetClassName: string | null;
  targetBatchYear: number | null;
  graduateToAlumni: boolean;
  holdBackStudentIds: string[];
  promotedById: string;
  notes?: string;
}): Promise<{ promotedCount: number; heldBackCount: number; log: BatchPromotionLog }> {
  const { students } = await previewBatchPromotion({
    institutionId: input.institutionId,
    sourceClassName: input.sourceClassName,
    sourceBatchYear: input.sourceBatchYear,
  });

  const holdBackSet = new Set(input.holdBackStudentIds || []);
  const toPromote = students.filter((s) => !holdBackSet.has(s.id));
  const heldBack = students.filter((s) => holdBackSet.has(s.id));

  let targetClassId: string | null = null;
  const cleanTargetClass = input.graduateToAlumni ? null : input.targetClassName?.trim() || null;

  if (!input.graduateToAlumni && cleanTargetClass) {
    const reg = await getInstitutionRegistry(input.institutionId);
    const existingClass = reg.classes.find(
      (c) => c.class_name.trim().toLowerCase() === cleanTargetClass.toLowerCase(),
    );
    if (existingClass) {
      targetClassId = existingClass.id;
    } else if (reg.classes.length > 0) {
      // Auto-register target class into institution registry when registry is active
      const createdCls = await upsertInstitutionClass({
        institution_id: input.institutionId,
        class_name: cleanTargetClass,
        sort_order: reg.classes.length + 1,
      });
      targetClassId = createdCls.id;
    }
  }

  const promoteIds = toPromote.map((s) => s.id);
  const nowIso = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (promoteIds.length > 0) {
      const updatePatch: Record<string, unknown> = input.graduateToAlumni
        ? { academic_status: 'alumni' }
        : {
            class_name: cleanTargetClass,
            ...(targetClassId ? { class_id: targetClassId } : {}),
            ...(input.targetBatchYear !== null ? { batch_year: input.targetBatchYear } : {}),
          };
      const { error: upErr } = await sb
        .from('profiles')
        .update(updatePatch)
        .in('id', promoteIds)
        .eq('institution_id', input.institutionId)
        .eq('role', 'student');
      if (upErr) throw new Error(upErr.message);
    }

    const logRow = {
      institution_id: input.institutionId,
      source_class_name: input.sourceClassName,
      source_batch_year: input.sourceBatchYear,
      target_class_name: cleanTargetClass,
      target_batch_year: input.targetBatchYear,
      graduate_to_alumni: input.graduateToAlumni,
      promoted_count: promoteIds.length,
      held_back_count: heldBack.length,
      held_back_student_ids: heldBack.map((s) => s.id),
      promoted_by: input.promotedById,
      notes: input.notes?.trim() || null,
    };
    const { data: logData, error: logErr } = await sb
      .from('batch_promotion_logs')
      .insert(logRow)
      .select('id, institution_id, source_class_name, source_batch_year, target_class_name, target_batch_year, graduate_to_alumni, promoted_count, held_back_count, held_back_student_ids, promoted_by, notes, created_at')
      .single();

    if (logErr) throw new Error(logErr.message);
    return {
      promotedCount: promoteIds.length,
      heldBackCount: heldBack.length,
      log: {
        id: String(logData.id),
        institution_id: String(logData.institution_id),
        source_class_name: String(logData.source_class_name),
        source_batch_year: logData.source_batch_year !== null ? Number(logData.source_batch_year) : null,
        target_class_name: logData.target_class_name ? String(logData.target_class_name) : null,
        target_batch_year: logData.target_batch_year !== null ? Number(logData.target_batch_year) : null,
        graduate_to_alumni: Boolean(logData.graduate_to_alumni),
        promoted_count: Number(logData.promoted_count),
        held_back_count: Number(logData.held_back_count),
        held_back_student_ids: Array.isArray(logData.held_back_student_ids) ? (logData.held_back_student_ids as string[]) : [],
        promoted_by: logData.promoted_by ? String(logData.promoted_by) : null,
        notes: logData.notes ? String(logData.notes) : null,
        created_at: String(logData.created_at || nowIso),
      },
    };
  }

  const db = getSqlite();
  const logId = crypto.randomUUID();
  const tx = db.transaction(() => {
    if (promoteIds.length > 0) {
      const ph = promoteIds.map(() => '?').join(',');
      if (input.graduateToAlumni) {
        db.prepare(
          `UPDATE profiles SET academic_status = 'alumni' WHERE id IN (${ph}) AND institution_id = ? AND role = 'student'`,
        ).run(...promoteIds, input.institutionId);
      } else {
        db.prepare(
          `UPDATE profiles SET class_name = ?, class_id = COALESCE(?, class_id), batch_year = COALESCE(?, batch_year) WHERE id IN (${ph}) AND institution_id = ? AND role = 'student'`,
        ).run(cleanTargetClass, targetClassId, input.targetBatchYear, ...promoteIds, input.institutionId);
      }
    }

    db.prepare(
      `INSERT INTO batch_promotion_logs (
         id, institution_id, source_class_name, source_batch_year, target_class_name, target_batch_year,
         graduate_to_alumni, promoted_count, held_back_count, held_back_student_ids, promoted_by, notes, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      logId,
      input.institutionId,
      input.sourceClassName,
      input.sourceBatchYear,
      cleanTargetClass,
      input.targetBatchYear,
      input.graduateToAlumni ? 1 : 0,
      promoteIds.length,
      heldBack.length,
      JSON.stringify(heldBack.map((s) => s.id)),
      input.promotedById,
      input.notes?.trim() || null,
      nowIso,
    );
  });
  tx();

  return {
    promotedCount: promoteIds.length,
    heldBackCount: heldBack.length,
    log: {
      id: logId,
      institution_id: input.institutionId,
      source_class_name: input.sourceClassName,
      source_batch_year: input.sourceBatchYear,
      target_class_name: cleanTargetClass,
      target_batch_year: input.targetBatchYear,
      graduate_to_alumni: input.graduateToAlumni,
      promoted_count: promoteIds.length,
      held_back_count: heldBack.length,
      held_back_student_ids: heldBack.map((s) => s.id),
      promoted_by: input.promotedById,
      notes: input.notes?.trim() || null,
      created_at: nowIso,
    },
  };
}

export async function listBatchPromotionLogs(institutionId: string): Promise<BatchPromotionLog[]> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data, error } = await sb
      .from('batch_promotion_logs')
      .select('id, institution_id, source_class_name, source_batch_year, target_class_name, target_batch_year, graduate_to_alumni, promoted_count, held_back_count, held_back_student_ids, promoted_by, notes, created_at')
      .eq('institution_id', institutionId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) {
      if (isMissingRelationError(error)) return [];
      throw new Error(error.message);
    }
    return (data || []).map((r) => ({
      id: String(r.id),
      institution_id: String(r.institution_id),
      source_class_name: String(r.source_class_name),
      source_batch_year: r.source_batch_year !== null ? Number(r.source_batch_year) : null,
      target_class_name: r.target_class_name ? String(r.target_class_name) : null,
      target_batch_year: r.target_batch_year !== null ? Number(r.target_batch_year) : null,
      graduate_to_alumni: Boolean(r.graduate_to_alumni),
      promoted_count: Number(r.promoted_count ?? 0),
      held_back_count: Number(r.held_back_count ?? 0),
      held_back_student_ids: Array.isArray(r.held_back_student_ids) ? (r.held_back_student_ids as string[]) : [],
      promoted_by: r.promoted_by ? String(r.promoted_by) : null,
      notes: r.notes ? String(r.notes) : null,
      created_at: String(r.created_at),
    }));
  }

  const rows = getSqlite()
    .prepare(
      `SELECT id, institution_id, source_class_name, source_batch_year, target_class_name, target_batch_year,
              graduate_to_alumni, promoted_count, held_back_count, held_back_student_ids, promoted_by, notes, created_at
       FROM batch_promotion_logs WHERE institution_id = ? ORDER BY created_at DESC LIMIT 50`,
    )
    .all(institutionId) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    institution_id: String(r.institution_id),
    source_class_name: String(r.source_class_name),
    source_batch_year: r.source_batch_year !== null ? Number(r.source_batch_year) : null,
    target_class_name: r.target_class_name ? String(r.target_class_name) : null,
    target_batch_year: r.target_batch_year !== null ? Number(r.target_batch_year) : null,
    graduate_to_alumni: Boolean(r.graduate_to_alumni),
    promoted_count: Number(r.promoted_count ?? 0),
    held_back_count: Number(r.held_back_count ?? 0),
    held_back_student_ids: parseJsonSafe<string[]>(r.held_back_student_ids, []),
    promoted_by: r.promoted_by ? String(r.promoted_by) : null,
    notes: r.notes ? String(r.notes) : null,
    created_at: String(r.created_at),
  }));
}
