-- Examination Centre — Supabase PostgreSQL Schema, Indexes, RPCs, Grants & RLS

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Institutions
CREATE TABLE IF NOT EXISTS institutions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  logo_file_id TEXT,
  logo_url TEXT,
  favicon_url TEXT,
  primary_color TEXT DEFAULT '#0D6EFD',
  secondary_color TEXT DEFAULT '#FFFFFF',
  accent_color TEXT DEFAULT '#FD7E14',
  tagline TEXT,
  branding_updated_at TIMESTAMPTZ DEFAULT now(),
  details JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Safe migration for existing databases
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS favicon_url TEXT;
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS primary_color TEXT DEFAULT '#0D6EFD';
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS secondary_color TEXT DEFAULT '#FFFFFF';
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS accent_color TEXT DEFAULT '#FD7E14';
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS tagline TEXT;
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS branding_updated_at TIMESTAMPTZ DEFAULT now();


-- 1b. Structured Per-Institution Academic Class & Subject Registry
CREATE TABLE IF NOT EXISTS institution_classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  sort_order INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(institution_id, name)
);

CREATE TABLE IF NOT EXISTS institution_subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(institution_id, name)
);

CREATE TABLE IF NOT EXISTS class_subject_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  class_id UUID NOT NULL REFERENCES institution_classes(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES institution_subjects(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(class_id, subject_id)
);

-- 2. Users (Linked to Supabase Auth)
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  institution_id UUID REFERENCES institutions(id) ON DELETE SET NULL,
  role TEXT CHECK (role IN ('admin', 'institution_admin', 'teacher', 'student')) NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT UNIQUE,
  candidate_or_staff_id TEXT UNIQUE,
  class_name TEXT,
  class_id UUID REFERENCES institution_classes(id) ON DELETE SET NULL,
  subjects TEXT[] DEFAULT '{}',
  batch_year INT,
  academic_status TEXT CHECK (academic_status IN ('active', 'alumni', 'suspended')) DEFAULT 'active',
  active_session_token TEXT,
  session_updated_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS session_updated_at TIMESTAMPTZ DEFAULT now();
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS class_id UUID REFERENCES institution_classes(id) ON DELETE SET NULL;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS academic_status TEXT DEFAULT 'active';
DO $$
BEGIN
  ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
  ALTER TABLE profiles ADD CONSTRAINT profiles_role_check
    CHECK (role IN ('admin', 'institution_admin', 'teacher', 'student'));
EXCEPTION WHEN others THEN NULL;
END $$;
DO $$
BEGIN
  ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_academic_status_check;
  ALTER TABLE profiles ADD CONSTRAINT profiles_academic_status_check
    CHECK (academic_status IN ('active', 'alumni', 'suspended'));
EXCEPTION WHEN others THEN NULL;
END $$;

-- 2b. Multi-Class & Multi-Subject Mapping for Teachers
CREATE TABLE IF NOT EXISTS teacher_class_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID REFERENCES institutions(id) ON DELETE CASCADE,
  teacher_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  class_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  class_record_id UUID REFERENCES institution_classes(id) ON DELETE SET NULL,
  subject_record_id UUID REFERENCES institution_subjects(id) ON DELETE SET NULL,
  batch_year INT,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(teacher_id, class_id, subject_id)
);
ALTER TABLE teacher_class_assignments ADD COLUMN IF NOT EXISTS class_record_id UUID REFERENCES institution_classes(id) ON DELETE SET NULL;
ALTER TABLE teacher_class_assignments ADD COLUMN IF NOT EXISTS subject_record_id UUID REFERENCES institution_subjects(id) ON DELETE SET NULL;

-- 2c. Academic Batch Promotion & Alumni Archiving Audit Logs
CREATE TABLE IF NOT EXISTS batch_promotion_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  source_class TEXT NOT NULL,
  source_batch_year INT,
  target_class TEXT,
  target_batch_year INT,
  promoted_count INT NOT NULL DEFAULT 0,
  graduated_count INT NOT NULL DEFAULT 0,
  held_back_count INT NOT NULL DEFAULT 0,
  held_back_student_ids UUID[] DEFAULT '{}',
  promoted_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 3. Student Groups
CREATE TABLE IF NOT EXISTS student_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID REFERENCES institutions(id) ON DELETE CASCADE,
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  group_name TEXT NOT NULL,
  student_ids UUID[] NOT NULL DEFAULT '{}'
);

-- 4. Exams
CREATE TABLE IF NOT EXISTS exams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_code TEXT UNIQUE NOT NULL,
  institution_id UUID REFERENCES institutions(id) ON DELETE CASCADE,
  exam_name TEXT NOT NULL,
  exam_date DATE NOT NULL,
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  submission_window_mins INT DEFAULT 5,
  qp_drive_file_id TEXT,
  qp_structure JSONB DEFAULT '[]'::jsonb,
  qp_structure_mode TEXT CHECK (qp_structure_mode IN ('shared', 'per_set')) DEFAULT 'shared',
  class_name TEXT,
  subject_name TEXT,
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  examiner_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  multi_examiner_enabled BOOLEAN DEFAULT FALSE,
  assigned_student_ids UUID[] DEFAULT '{}',
  results_returned BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE exams ADD COLUMN IF NOT EXISTS qp_structure_mode TEXT DEFAULT 'shared';
ALTER TABLE exams ADD COLUMN IF NOT EXISTS class_name TEXT;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS subject_name TEXT;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES profiles(id) ON DELETE SET NULL;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS multi_examiner_enabled BOOLEAN DEFAULT FALSE;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS exam_mode TEXT DEFAULT 'paper';
ALTER TABLE exams ADD COLUMN IF NOT EXISTS disable_copy_paste BOOLEAN DEFAULT TRUE;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'published';
ALTER TABLE exams ADD COLUMN IF NOT EXISTS schedule_mode TEXT DEFAULT 'fixed';
ALTER TABLE exams ADD COLUMN IF NOT EXISTS available_from TIMESTAMPTZ;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS available_until TIMESTAMPTZ;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS duration_minutes INT;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS cutoff_policy TEXT DEFAULT 'hard_cutoff';
ALTER TABLE exams ADD COLUMN IF NOT EXISTS require_entire_screen BOOLEAN DEFAULT TRUE;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS allow_mobile_exams BOOLEAN DEFAULT TRUE;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS record_proctoring BOOLEAN DEFAULT FALSE;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS class_id UUID REFERENCES institution_classes(id) ON DELETE SET NULL;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS subject_id UUID REFERENCES institution_subjects(id) ON DELETE SET NULL;
DO $$
BEGIN
  ALTER TABLE exams DROP CONSTRAINT IF EXISTS exams_qp_structure_mode_check;
  ALTER TABLE exams ADD CONSTRAINT exams_qp_structure_mode_check
    CHECK (qp_structure_mode IN ('shared', 'per_set'));
EXCEPTION WHEN others THEN NULL;
END $$;
DO $$
BEGIN
  ALTER TABLE exams DROP CONSTRAINT IF EXISTS exams_exam_mode_check;
  ALTER TABLE exams ADD CONSTRAINT exams_exam_mode_check
    CHECK (exam_mode IN ('paper', 'cbt'));
EXCEPTION WHEN others THEN NULL;
END $$;
DO $$
BEGIN
  ALTER TABLE exams DROP CONSTRAINT IF EXISTS exams_status_check;
  ALTER TABLE exams ADD CONSTRAINT exams_status_check
    CHECK (status IN ('draft', 'published'));
EXCEPTION WHEN others THEN NULL;
END $$;
DO $$
BEGIN
  ALTER TABLE exams DROP CONSTRAINT IF EXISTS exams_schedule_mode_check;
  ALTER TABLE exams ADD CONSTRAINT exams_schedule_mode_check
    CHECK (schedule_mode IN ('fixed', 'flexible'));
EXCEPTION WHEN others THEN NULL;
END $$;
DO $$
BEGIN
  ALTER TABLE exams DROP CONSTRAINT IF EXISTS exams_cutoff_policy_check;
  ALTER TABLE exams ADD CONSTRAINT exams_cutoff_policy_check
    CHECK (cutoff_policy IN ('hard_cutoff', 'full_duration'));
EXCEPTION WHEN others THEN NULL;
END $$;

-- 4b. Multiple Question Paper Sets per Exam
CREATE TABLE IF NOT EXISTS exam_question_sets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  set_label TEXT NOT NULL,
  drive_file_id TEXT,
  file_url TEXT,
  qp_structure_json JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 4c. Exam Examiner Groups (Multi-Examiner Mode)
CREATE TABLE IF NOT EXISTS exam_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  group_name TEXT NOT NULL,
  examiner_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  examiner_ids UUID[] DEFAULT '{}',
  results_returned BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 4d. Per-Student Exam Assignment (Locked QP Set, CBT Drawn Questions, Group, Flexible Attempt & Late Override)
CREATE TABLE IF NOT EXISTS exam_student_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  question_set_id UUID REFERENCES exam_question_sets(id) ON DELETE SET NULL,
  cbt_drawn_question_ids UUID[],
  group_id UUID REFERENCES exam_groups(id) ON DELETE SET NULL,
  result_returned BOOLEAN DEFAULT FALSE,
  late_submission_allowed BOOLEAN DEFAULT FALSE,
  late_submission_deadline TIMESTAMPTZ,
  late_override_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  late_override_reason TEXT,
  is_late_submission BOOLEAN DEFAULT FALSE,
  attempt_started_at TIMESTAMPTZ,
  personal_end_time TIMESTAMPTZ,
  personal_submission_deadline TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(exam_id, student_id)
);
ALTER TABLE exam_student_assignments ADD COLUMN IF NOT EXISTS cbt_drawn_question_ids UUID[];
ALTER TABLE exam_student_assignments ADD COLUMN IF NOT EXISTS attempt_started_at TIMESTAMPTZ;
ALTER TABLE exam_student_assignments ADD COLUMN IF NOT EXISTS personal_end_time TIMESTAMPTZ;
ALTER TABLE exam_student_assignments ADD COLUMN IF NOT EXISTS personal_submission_deadline TIMESTAMPTZ;

-- 4e. CBT Sections (Equal-Marks Question Pooling)
CREATE TABLE IF NOT EXISTS cbt_sections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  section_title TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  questions_to_pick INT NOT NULL DEFAULT 1,
  marks_per_question NUMERIC NOT NULL DEFAULT 1,
  negative_marks NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 4f. CBT Questions & Question Bank
CREATE TABLE IF NOT EXISTS cbt_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID REFERENCES cbt_sections(id) ON DELETE SET NULL,
  exam_id UUID REFERENCES exams(id) ON DELETE SET NULL,
  institution_id UUID REFERENCES institutions(id) ON DELETE CASCADE,
  class_name TEXT,
  subject_name TEXT,
  question_type TEXT CHECK (
    question_type IN ('mcq_single', 'mcq_multi', 'true_false', 'match', 'fill_blank', 'short_answer', 'long_answer')
  ) NOT NULL,
  prompt_html TEXT NOT NULL,
  options_json JSONB DEFAULT '[]'::jsonb,
  media_url TEXT,
  media_file_id TEXT,
  media_type TEXT CHECK (media_type IN ('image', 'video') OR media_type IS NULL),
  shuffle_options BOOLEAN DEFAULT TRUE,
  is_in_bank BOOLEAN DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 4g. CBT Question Keys (Strict Teacher/Admin Only — Zero Student Access)
CREATE TABLE IF NOT EXISTS cbt_question_keys (
  question_id UUID PRIMARY KEY REFERENCES cbt_questions(id) ON DELETE CASCADE,
  correct_answer_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  grading_mode TEXT CHECK (grading_mode IN ('exact', 'partial')) DEFAULT 'exact',
  rubric_html TEXT,
  model_answer_html TEXT
);
ALTER TABLE cbt_question_keys ADD COLUMN IF NOT EXISTS model_answer_html TEXT;

-- 4h. CBT Student Responses
CREATE TABLE IF NOT EXISTS cbt_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  question_id UUID REFERENCES cbt_questions(id) ON DELETE CASCADE,
  response_json JSONB DEFAULT '{}'::jsonb,
  answer_html TEXT,
  audio_file_id TEXT,
  audio_file_url TEXT,
  audio_file_name TEXT,
  audio_duration_sec NUMERIC,
  screen_rec_file_id TEXT,
  screen_rec_file_url TEXT,
  screen_rec_file_name TEXT,
  screen_rec_duration_sec NUMERIC,
  marked_for_review BOOLEAN DEFAULT FALSE,
  auto_marks_awarded NUMERIC,
  manual_marks_awarded NUMERIC,
  teacher_remarks TEXT,
  needs_manual_review BOOLEAN DEFAULT FALSE,
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(exam_id, student_id, question_id)
);
ALTER TABLE cbt_responses ADD COLUMN IF NOT EXISTS audio_file_name TEXT;
ALTER TABLE cbt_responses ADD COLUMN IF NOT EXISTS audio_duration_sec NUMERIC;
ALTER TABLE cbt_responses ADD COLUMN IF NOT EXISTS screen_rec_file_name TEXT;
ALTER TABLE cbt_responses ADD COLUMN IF NOT EXISTS screen_rec_duration_sec NUMERIC;
ALTER TABLE cbt_responses ADD COLUMN IF NOT EXISTS marked_for_review BOOLEAN DEFAULT FALSE;

-- 5. Submissions & Proctoring Logs
CREATE TABLE IF NOT EXISTS submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  status TEXT CHECK (status IN ('not_started', 'in_progress', 'submitted', 'unattempted')) DEFAULT 'not_started',
  started_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  exited_at TIMESTAMPTZ,
  tab_switch_count INT DEFAULT 0,
  proctor_logs JSONB DEFAULT '[]'::jsonb,
  answer_sheet_file_id TEXT,
  checked_sheet_file_id TEXT,
  question_marks JSONB DEFAULT '{}'::jsonb,
  question_remarks JSONB DEFAULT '{}'::jsonb,
  total_marks NUMERIC,
  is_checked BOOLEAN DEFAULT FALSE,
  result_returned BOOLEAN DEFAULT FALSE,
  is_late_submission BOOLEAN DEFAULT FALSE,
  client_platform TEXT CHECK (client_platform IN ('desktop', 'mobile', 'tablet')) DEFAULT 'desktop',
  proctor_mode TEXT CHECK (proctor_mode IN ('desktop_screen_cam_mic', 'mobile_fullscreen_cam_mic')) DEFAULT 'desktop_screen_cam_mic',
  UNIQUE(exam_id, student_id)
);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS question_remarks JSONB DEFAULT '{}'::jsonb;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS result_returned BOOLEAN DEFAULT FALSE;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS is_late_submission BOOLEAN DEFAULT FALSE;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS client_platform TEXT DEFAULT 'desktop';
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS proctor_mode TEXT DEFAULT 'desktop_screen_cam_mic';

-- 6. Real-Time Doubts Chat (supports text, audio, screen_recording, image, file)
CREATE TABLE IF NOT EXISTS doubts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  sender_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  message_type TEXT CHECK (message_type IN ('text', 'audio', 'screen_recording', 'image', 'file')) NOT NULL,
  content TEXT NOT NULL,
  file_id TEXT,
  file_name TEXT,
  mime_type TEXT,
  file_size BIGINT,
  file_url TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE doubts ADD COLUMN IF NOT EXISTS file_id TEXT;
ALTER TABLE doubts ADD COLUMN IF NOT EXISTS file_name TEXT;
ALTER TABLE doubts ADD COLUMN IF NOT EXISTS mime_type TEXT;
ALTER TABLE doubts ADD COLUMN IF NOT EXISTS file_size BIGINT;
ALTER TABLE doubts ADD COLUMN IF NOT EXISTS file_url TEXT;
DO $$
BEGIN
  ALTER TABLE doubts DROP CONSTRAINT IF EXISTS doubts_message_type_check;
  ALTER TABLE doubts ADD CONSTRAINT doubts_message_type_check
    CHECK (message_type IN ('text', 'audio', 'screen_recording', 'image', 'file'));
EXCEPTION WHEN others THEN NULL;
END $$;

-- 6b. Serverless WebRTC Signaling Relay (ephemeral 90s TTL)
CREATE TABLE IF NOT EXISTS webrtc_signals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  from_user_id UUID NOT NULL,
  target_user_id UUID,
  signal_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 6c. Real-Time Proctoring Warnings
CREATE TABLE IF NOT EXISTS proctor_warnings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  teacher_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  teacher_name TEXT,
  message TEXT NOT NULL,
  severity TEXT CHECK (severity IN ('info', 'strict')) NOT NULL DEFAULT 'info',
  sent_at TIMESTAMPTZ DEFAULT now(),
  acknowledged_at TIMESTAMPTZ
);

-- 6d. Composite PiP Proctoring Recording Chunks
CREATE TABLE IF NOT EXISTS proctor_recordings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID REFERENCES institutions(id) ON DELETE CASCADE,
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  chunk_index INT NOT NULL,
  drive_file_id TEXT NOT NULL,
  file_url TEXT,
  start_offset_sec NUMERIC DEFAULT 0,
  duration_sec NUMERIC DEFAULT 0,
  file_size_bytes BIGINT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(exam_id, student_id, chunk_index)
);

-- 7. Performance Indexes
CREATE INDEX IF NOT EXISTS idx_profiles_inst_role ON profiles(institution_id, role);
CREATE INDEX IF NOT EXISTS idx_profiles_academic_status ON profiles(institution_id, academic_status, class_name, batch_year);
CREATE INDEX IF NOT EXISTS idx_profiles_active_session ON profiles(active_session_token);
CREATE INDEX IF NOT EXISTS idx_inst_classes_inst ON institution_classes(institution_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_inst_subjects_inst ON institution_subjects(institution_id);
CREATE INDEX IF NOT EXISTS idx_csm_inst ON class_subject_mappings(institution_id, class_id);
CREATE INDEX IF NOT EXISTS idx_promotion_logs_inst ON batch_promotion_logs(institution_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_teacher_class_assignments_teacher ON teacher_class_assignments(teacher_id);
CREATE INDEX IF NOT EXISTS idx_teacher_class_assignments_class ON teacher_class_assignments(class_id);
CREATE INDEX IF NOT EXISTS idx_teacher_class_assignments_inst ON teacher_class_assignments(institution_id);
CREATE INDEX IF NOT EXISTS idx_exams_inst_date ON exams(institution_id, exam_date DESC, start_time DESC);
CREATE INDEX IF NOT EXISTS idx_exams_examiner ON exams(examiner_id);
CREATE INDEX IF NOT EXISTS idx_exams_assigned_students ON exams USING GIN (assigned_student_ids);
CREATE INDEX IF NOT EXISTS idx_exam_question_sets_exam ON exam_question_sets(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_groups_exam ON exam_groups(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_groups_examiner ON exam_groups(examiner_id);
CREATE INDEX IF NOT EXISTS idx_exam_student_assignments_exam ON exam_student_assignments(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_student_assignments_student ON exam_student_assignments(student_id);
CREATE INDEX IF NOT EXISTS idx_exam_student_assignments_group ON exam_student_assignments(group_id);
CREATE INDEX IF NOT EXISTS idx_cbt_sections_exam ON cbt_sections(exam_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_cbt_questions_section ON cbt_questions(section_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_cbt_questions_bank ON cbt_questions(institution_id, is_in_bank, subject_name, class_name);
CREATE INDEX IF NOT EXISTS idx_cbt_responses_exam_student ON cbt_responses(exam_id, student_id);
CREATE INDEX IF NOT EXISTS idx_cbt_responses_review ON cbt_responses(exam_id, needs_manual_review);
CREATE INDEX IF NOT EXISTS idx_submissions_exam_status ON submissions(exam_id, status);
CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(student_id);
CREATE INDEX IF NOT EXISTS idx_doubts_exam_student_time ON doubts(exam_id, student_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_webrtc_signals_exam_time ON webrtc_signals(exam_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_proctor_warnings_exam_student ON proctor_warnings(exam_id, student_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_proctor_recordings_exam_student ON proctor_recordings(exam_id, student_id, chunk_index ASC);

-- 8. Fast Admin Aggregation RPC
CREATE OR REPLACE FUNCTION get_admin_stats()
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  result JSON;
BEGIN
  SELECT json_build_object(
    'totalInstitutions', (SELECT COUNT(*) FROM institutions),
    'activeTeachers', (SELECT COUNT(*) FROM profiles WHERE role = 'teacher'),
    'activeStudents', (SELECT COUNT(*) FROM profiles WHERE role = 'student'),
    'totalExams', (SELECT COUNT(*) FROM exams WHERE COALESCE(status, 'published') <> 'draft'),
    'ongoingExams', (
      SELECT COUNT(*) FROM exams
      WHERE COALESCE(status, 'published') <> 'draft'
        AND (
          (COALESCE(schedule_mode, 'fixed') = 'fixed' AND now() BETWEEN start_time AND (end_time + (submission_window_mins || ' minutes')::interval))
          OR
          (schedule_mode = 'flexible' AND now() BETWEEN COALESCE(available_from, start_time) AND COALESCE(available_until, end_time))
        )
    ),
    'completedExams', (
      SELECT COUNT(*) FROM exams
      WHERE COALESCE(status, 'published') <> 'draft'
        AND (
          (COALESCE(schedule_mode, 'fixed') = 'fixed' AND now() > (end_time + (submission_window_mins || ' minutes')::interval))
          OR
          (schedule_mode = 'flexible' AND now() > COALESCE(available_until, end_time))
        )
    )
  ) INTO result;
  RETURN result;
END;
$$;

-- 9. Schema & Table Grants (Required for Supabase service_role and authenticated APIs)
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public TO postgres, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres, service_role;

-- 10. Row Level Security Policies
ALTER TABLE institutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE class_subject_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE batch_promotion_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_class_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_question_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_student_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE cbt_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE cbt_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE cbt_question_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE cbt_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE doubts ENABLE ROW LEVEL SECURITY;
ALTER TABLE webrtc_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE proctor_warnings ENABLE ROW LEVEL SECURITY;
ALTER TABLE proctor_recordings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_all_institution_classes" ON institution_classes;
CREATE POLICY "service_role_all_institution_classes" ON institution_classes FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_institution_subjects" ON institution_subjects;
CREATE POLICY "service_role_all_institution_subjects" ON institution_subjects FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_class_subject_mappings" ON class_subject_mappings;
CREATE POLICY "service_role_all_class_subject_mappings" ON class_subject_mappings FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_batch_promotion_logs" ON batch_promotion_logs;
CREATE POLICY "service_role_all_batch_promotion_logs" ON batch_promotion_logs FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_proctor_recordings" ON proctor_recordings;
CREATE POLICY "service_role_all_proctor_recordings" ON proctor_recordings FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "teachers_read_proctor_recordings" ON proctor_recordings;
CREATE POLICY "teachers_read_proctor_recordings" ON proctor_recordings FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      JOIN exams e ON e.id = proctor_recordings.exam_id
      WHERE p.id = auth.uid()
        AND (
          p.role = 'admin'
          OR (p.role = 'institution_admin' AND p.institution_id = e.institution_id)
          OR (
            p.role = 'teacher' AND p.institution_id = e.institution_id AND (
              e.created_by = p.id
              OR e.examiner_id = p.id
              OR EXISTS (
                SELECT 1 FROM exam_groups eg
                JOIN exam_student_assignments esa ON esa.group_id = eg.id
                WHERE eg.exam_id = e.id
                  AND esa.student_id = proctor_recordings.student_id
                  AND (eg.examiner_id = p.id OR p.id = ANY(eg.examiner_ids))
              )
            )
          )
        )
    )
  );

DROP POLICY IF EXISTS "service_role_all_institutions" ON institutions;
CREATE POLICY "service_role_all_institutions" ON institutions FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "scoped_read_institutions" ON institutions;
CREATE POLICY "scoped_read_institutions" ON institutions FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid()
        AND (p.role = 'admin' OR p.institution_id = institutions.id)
    )
  );

DROP POLICY IF EXISTS "scoped_update_own_institution_branding" ON institutions;
CREATE POLICY "scoped_update_own_institution_branding" ON institutions FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid()
        AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = institutions.id))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid()
        AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = institutions.id))
    )
  );

DROP POLICY IF EXISTS "scoped_read_institution_classes" ON institution_classes;
CREATE POLICY "scoped_read_institution_classes" ON institution_classes FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR p.institution_id = institution_classes.institution_id)
    )
  );

DROP POLICY IF EXISTS "scoped_manage_institution_classes" ON institution_classes;
CREATE POLICY "scoped_manage_institution_classes" ON institution_classes FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = institution_classes.institution_id))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = institution_classes.institution_id))
    )
  );

DROP POLICY IF EXISTS "scoped_read_institution_subjects" ON institution_subjects;
CREATE POLICY "scoped_read_institution_subjects" ON institution_subjects FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR p.institution_id = institution_subjects.institution_id)
    )
  );

DROP POLICY IF EXISTS "scoped_manage_institution_subjects" ON institution_subjects;
CREATE POLICY "scoped_manage_institution_subjects" ON institution_subjects FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = institution_subjects.institution_id))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = institution_subjects.institution_id))
    )
  );

DROP POLICY IF EXISTS "scoped_read_class_subject_mappings" ON class_subject_mappings;
CREATE POLICY "scoped_read_class_subject_mappings" ON class_subject_mappings FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR p.institution_id = class_subject_mappings.institution_id)
    )
  );

DROP POLICY IF EXISTS "scoped_manage_class_subject_mappings" ON class_subject_mappings;
CREATE POLICY "scoped_manage_class_subject_mappings" ON class_subject_mappings FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = class_subject_mappings.institution_id))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = class_subject_mappings.institution_id))
    )
  );

DROP POLICY IF EXISTS "scoped_batch_promotion_logs" ON batch_promotion_logs;
CREATE POLICY "scoped_batch_promotion_logs" ON batch_promotion_logs FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = batch_promotion_logs.institution_id))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = batch_promotion_logs.institution_id))
    )
  );

DROP POLICY IF EXISTS "service_role_all_profiles" ON profiles;
CREATE POLICY "service_role_all_profiles" ON profiles FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_teacher_class_assignments" ON teacher_class_assignments;
CREATE POLICY "service_role_all_teacher_class_assignments" ON teacher_class_assignments FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_student_groups" ON student_groups;
CREATE POLICY "service_role_all_student_groups" ON student_groups FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_exams" ON exams;
CREATE POLICY "service_role_all_exams" ON exams FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_exam_question_sets" ON exam_question_sets;
CREATE POLICY "service_role_all_exam_question_sets" ON exam_question_sets FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_exam_groups" ON exam_groups;
CREATE POLICY "service_role_all_exam_groups" ON exam_groups FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_exam_student_assignments" ON exam_student_assignments;
CREATE POLICY "service_role_all_exam_student_assignments" ON exam_student_assignments FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_cbt_sections" ON cbt_sections;
CREATE POLICY "service_role_all_cbt_sections" ON cbt_sections FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_cbt_questions" ON cbt_questions;
CREATE POLICY "service_role_all_cbt_questions" ON cbt_questions FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_cbt_question_keys" ON cbt_question_keys;
CREATE POLICY "service_role_all_cbt_question_keys" ON cbt_question_keys FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_cbt_responses" ON cbt_responses;
CREATE POLICY "service_role_all_cbt_responses" ON cbt_responses FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_submissions" ON submissions;
CREATE POLICY "service_role_all_submissions" ON submissions FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_doubts" ON doubts;
CREATE POLICY "service_role_all_doubts" ON doubts FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_webrtc_signals" ON webrtc_signals;
CREATE POLICY "service_role_all_webrtc_signals" ON webrtc_signals FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_proctor_warnings" ON proctor_warnings;
CREATE POLICY "service_role_all_proctor_warnings" ON proctor_warnings FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "users_read_own_profile" ON profiles;
CREATE POLICY "users_read_own_profile" ON profiles FOR SELECT TO authenticated
  USING (
    auth.uid() = id
    OR EXISTS (
      SELECT 1 FROM profiles me
      WHERE me.id = auth.uid()
        AND (me.role = 'admin' OR (me.role = 'institution_admin' AND me.institution_id = profiles.institution_id))
    )
  );

DROP POLICY IF EXISTS "teachers_read_own_class_assignments" ON teacher_class_assignments;
CREATE POLICY "teachers_read_own_class_assignments" ON teacher_class_assignments FOR SELECT TO authenticated
  USING (
    auth.uid() = teacher_id
    OR EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid()
        AND (p.role = 'admin' OR (p.role = 'institution_admin' AND p.institution_id = teacher_class_assignments.institution_id))
    )
  );

DROP POLICY IF EXISTS "users_read_own_exam_student_assignments" ON exam_student_assignments;
CREATE POLICY "users_read_own_exam_student_assignments" ON exam_student_assignments FOR SELECT TO authenticated
  USING (
    auth.uid() = student_id
    OR EXISTS (
      SELECT 1 FROM profiles p
      JOIN exams e ON e.id = exam_student_assignments.exam_id
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'institution_admin', 'teacher')
        AND (p.role = 'admin' OR p.institution_id = e.institution_id)
    )
  );

DROP POLICY IF EXISTS "users_read_assigned_question_sets" ON exam_question_sets;
CREATE POLICY "users_read_assigned_question_sets" ON exam_question_sets FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM exam_student_assignments esa
      WHERE esa.exam_id = exam_question_sets.exam_id
        AND esa.student_id = auth.uid()
        AND esa.question_set_id = exam_question_sets.id
    )
    OR EXISTS (
      SELECT 1 FROM profiles p
      JOIN exams e ON e.id = exam_question_sets.exam_id
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'institution_admin', 'teacher')
        AND (p.role = 'admin' OR p.institution_id = e.institution_id)
    )
  );

DROP POLICY IF EXISTS "teachers_read_exam_groups" ON exam_groups;
CREATE POLICY "teachers_read_exam_groups" ON exam_groups FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      JOIN exams e ON e.id = exam_groups.exam_id
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'institution_admin', 'teacher')
        AND (p.role = 'admin' OR p.institution_id = e.institution_id)
    )
  );

-- CBT Sections: visible to assigned students during/after exam & teachers/admins of institution
DROP POLICY IF EXISTS "cbt_sections_select" ON cbt_sections;
CREATE POLICY "cbt_sections_select" ON cbt_sections FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM exams e
      WHERE e.id = cbt_sections.exam_id
        AND auth.uid() = ANY(e.assigned_student_ids)
    )
    OR EXISTS (
      SELECT 1 FROM profiles p
      JOIN exams e ON e.id = cbt_sections.exam_id
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'institution_admin', 'teacher')
        AND (p.role = 'admin' OR p.institution_id = e.institution_id)
    )
  );

-- CBT Questions: teachers/admins of institution or drawn questions for assigned students during live/returned exam
DROP POLICY IF EXISTS "cbt_questions_select" ON cbt_questions;
CREATE POLICY "cbt_questions_select" ON cbt_questions FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM exam_student_assignments esa
      JOIN exams e ON e.id = esa.exam_id
      WHERE esa.exam_id = cbt_questions.exam_id
        AND esa.student_id = auth.uid()
        AND cbt_questions.id = ANY(COALESCE(esa.cbt_drawn_question_ids, '{}'))
        AND COALESCE(e.status, 'published') <> 'draft'
        AND now() >= COALESCE(e.available_from, e.start_time)
    )
    OR EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'institution_admin', 'teacher')
        AND (p.role = 'admin' OR p.institution_id = cbt_questions.institution_id)
    )
  );

-- CBT Question Keys: STRICTLY Teacher/Admin only (ZERO student access)
DROP POLICY IF EXISTS "cbt_question_keys_teacher_admin_only" ON cbt_question_keys;
CREATE POLICY "cbt_question_keys_teacher_admin_only" ON cbt_question_keys FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      JOIN cbt_questions q ON q.id = cbt_question_keys.question_id
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'institution_admin', 'teacher')
        AND (p.role = 'admin' OR p.institution_id = q.institution_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM profiles p
      JOIN cbt_questions q ON q.id = cbt_question_keys.question_id
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'institution_admin', 'teacher')
        AND (p.role = 'admin' OR p.institution_id = q.institution_id)
    )
  );

-- CBT Responses: students read/write their own; teachers/admins read/grade institution responses
DROP POLICY IF EXISTS "cbt_responses_select" ON cbt_responses;
CREATE POLICY "cbt_responses_select" ON cbt_responses FOR SELECT TO authenticated
  USING (
    auth.uid() = student_id
    OR EXISTS (
      SELECT 1 FROM profiles p
      JOIN exams e ON e.id = cbt_responses.exam_id
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'institution_admin', 'teacher')
        AND (p.role = 'admin' OR p.institution_id = e.institution_id)
    )
  );

DROP POLICY IF EXISTS "cbt_responses_student_write" ON cbt_responses;
CREATE POLICY "cbt_responses_student_write" ON cbt_responses FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = student_id);

DROP POLICY IF EXISTS "cbt_responses_student_update" ON cbt_responses;
CREATE POLICY "cbt_responses_student_update" ON cbt_responses FOR UPDATE TO authenticated
  USING (auth.uid() = student_id)
  WITH CHECK (auth.uid() = student_id);

DROP POLICY IF EXISTS "users_read_own_warnings" ON proctor_warnings;
CREATE POLICY "users_read_own_warnings" ON proctor_warnings FOR SELECT TO authenticated
  USING (
    auth.uid() = student_id
    OR EXISTS (
      SELECT 1 FROM profiles p
      JOIN exams e ON e.id = proctor_warnings.exam_id
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'institution_admin', 'teacher')
        AND (p.role = 'admin' OR p.institution_id = e.institution_id)
    )
  );

DROP POLICY IF EXISTS "users_read_own_doubts" ON doubts;
CREATE POLICY "users_read_own_doubts" ON doubts FOR SELECT TO authenticated
  USING (
    auth.uid() = student_id
    OR EXISTS (
      SELECT 1 FROM profiles p
      JOIN exams e ON e.id = doubts.exam_id
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'institution_admin', 'teacher')
        AND (p.role = 'admin' OR p.institution_id = e.institution_id)
    )
  );

-- Enable Realtime on doubts, profiles, submissions, proctor_warnings, exam_student_assignments, exam_groups, and cbt_responses
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE doubts;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE profiles;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE submissions;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE proctor_warnings;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE exam_student_assignments;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE exam_groups;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE cbt_responses;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
