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


-- 2. Users (Linked to Supabase Auth)
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  institution_id UUID REFERENCES institutions(id) ON DELETE SET NULL,
  role TEXT CHECK (role IN ('admin', 'teacher', 'student')) NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT UNIQUE,
  candidate_or_staff_id TEXT UNIQUE,
  class_name TEXT,
  subjects TEXT[] DEFAULT '{}',
  batch_year INT,
  active_session_token TEXT,
  session_updated_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS session_updated_at TIMESTAMPTZ DEFAULT now();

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
  examiner_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  assigned_student_ids UUID[] DEFAULT '{}',
  results_returned BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT now()
);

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
  UNIQUE(exam_id, student_id)
);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS question_remarks JSONB DEFAULT '{}'::jsonb;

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

-- 7. Performance Indexes
CREATE INDEX IF NOT EXISTS idx_profiles_inst_role ON profiles(institution_id, role);
CREATE INDEX IF NOT EXISTS idx_profiles_active_session ON profiles(active_session_token);
CREATE INDEX IF NOT EXISTS idx_exams_inst_date ON exams(institution_id, exam_date DESC, start_time DESC);
CREATE INDEX IF NOT EXISTS idx_exams_examiner ON exams(examiner_id);
CREATE INDEX IF NOT EXISTS idx_exams_assigned_students ON exams USING GIN (assigned_student_ids);
CREATE INDEX IF NOT EXISTS idx_submissions_exam_status ON submissions(exam_id, status);
CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(student_id);
CREATE INDEX IF NOT EXISTS idx_doubts_exam_student_time ON doubts(exam_id, student_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_webrtc_signals_exam_time ON webrtc_signals(exam_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_proctor_warnings_exam_student ON proctor_warnings(exam_id, student_id, sent_at DESC);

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
    'totalExams', (SELECT COUNT(*) FROM exams),
    'ongoingExams', (SELECT COUNT(*) FROM exams WHERE now() BETWEEN start_time AND (end_time + (submission_window_mins || ' minutes')::interval)),
    'completedExams', (SELECT COUNT(*) FROM exams WHERE now() > (end_time + (submission_window_mins || ' minutes')::interval))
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
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE doubts ENABLE ROW LEVEL SECURITY;
ALTER TABLE webrtc_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE proctor_warnings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_all_institutions" ON institutions;
CREATE POLICY "service_role_all_institutions" ON institutions FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_profiles" ON profiles;
CREATE POLICY "service_role_all_profiles" ON profiles FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_student_groups" ON student_groups;
CREATE POLICY "service_role_all_student_groups" ON student_groups FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_exams" ON exams;
CREATE POLICY "service_role_all_exams" ON exams FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_submissions" ON submissions;
CREATE POLICY "service_role_all_submissions" ON submissions FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_doubts" ON doubts;
CREATE POLICY "service_role_all_doubts" ON doubts FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_webrtc_signals" ON webrtc_signals;
CREATE POLICY "service_role_all_webrtc_signals" ON webrtc_signals FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_all_proctor_warnings" ON proctor_warnings;
CREATE POLICY "service_role_all_proctor_warnings" ON proctor_warnings FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "users_read_own_profile" ON profiles;
CREATE POLICY "users_read_own_profile" ON profiles FOR SELECT TO authenticated USING (auth.uid() = id);

DROP POLICY IF EXISTS "users_read_own_warnings" ON proctor_warnings;
CREATE POLICY "users_read_own_warnings" ON proctor_warnings FOR SELECT TO authenticated
  USING (
    auth.uid() = student_id
    OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role IN ('admin', 'teacher'))
  );

DROP POLICY IF EXISTS "users_read_own_doubts" ON doubts;
CREATE POLICY "users_read_own_doubts" ON doubts FOR SELECT TO authenticated
  USING (
    auth.uid() = student_id
    OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role IN ('admin', 'teacher'))
  );

-- Enable Realtime on doubts, profiles, submissions, and proctor_warnings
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
