export type UserRole = 'admin' | 'teacher' | 'student';

export interface InstitutionDetails {
  address?: string;
  contactEmail?: string;
  contactPhone?: string;
  website?: string;
  shortName?: string;
  faviconFileId?: string | null;
}

export interface InstitutionBranding {
  id: string;
  name: string;
  short_name?: string | null;
  tagline?: string | null;
  logo_file_id: string | null;
  logo_url: string | null;
  favicon_file_id?: string | null;
  favicon_url: string | null;
  primary_color: string;
  secondary_color: string;
  accent_color: string;
  branding_updated_at: string | null;
}

export interface Institution {
  id: string;
  name: string;
  logo_file_id: string | null;
  logo_url?: string | null;
  favicon_url?: string | null;
  primary_color?: string | null;
  secondary_color?: string | null;
  accent_color?: string | null;
  tagline?: string | null;
  branding_updated_at?: string | null;
  details: InstitutionDetails;
  created_at: string;
}

export interface UserProfile {
  id: string;
  institution_id: string | null;
  institution_name?: string;
  institution?: InstitutionBranding | null;
  role: UserRole;
  full_name: string;
  email: string;
  candidate_or_staff_id: string | null;
  class_name: string | null;
  subjects: string[];
  batch_year: number | null;
  created_at: string;
}

export interface StudentGroup {
  id: string;
  institution_id: string | null;
  created_by: string | null;
  group_name: string;
  student_ids: string[];
}

export interface QPQuestionPart {
  q: string;
  label?: string;
  max_marks: number;
}

export interface Exam {
  id: string;
  exam_code: string;
  institution_id: string | null;
  institution_name?: string;
  exam_name: string;
  exam_date: string;
  start_time: string;
  end_time: string;
  submission_window_mins: number;
  qp_drive_file_id: string | null;
  qp_structure: QPQuestionPart[];
  examiner_id: string | null;
  examiner_name?: string;
  assigned_student_ids: string[];
  results_returned: boolean;
  created_at: string;
}

export type SubmissionStatus = 'not_started' | 'in_progress' | 'submitted' | 'unattempted';

export interface ProctorLogEvent {
  type:
    | 'entered_room'
    | 'started_paper'
    | 'tab_switch'
    | 'window_blur'
    | 'fullscreen_exit'
    | 'device_switched'
    | 'screen_share_stopped'
    | 'camera_stopped'
    | 'screen_share_resumed'
    | 'camera_resumed'
    | 'submitted'
    | 'exited_room';
  timestamp: string;
  detail?: string;
}

export interface Submission {
  id: string;
  exam_id: string;
  student_id: string;
  student_name?: string;
  candidate_id?: string;
  class_name?: string;
  status: SubmissionStatus;
  started_at: string | null;
  submitted_at: string | null;
  exited_at: string | null;
  tab_switch_count: number;
  proctor_logs: ProctorLogEvent[];
  answer_sheet_file_id: string | null;
  checked_sheet_file_id: string | null;
  question_marks: Record<string, number>;
  question_remarks?: Record<string, string>;
  evaluator_name?: string;
  checked_at?: string | null;
  total_marks: number | null;
  is_checked: boolean;
}

export type StampKind =
  | 'check'
  | 'cross'
  | 'half'
  | 'question'
  | 'seen'
  | 'good'
  | 'step'
  | 'calc'
  | 'score_half'
  | 'score_1'
  | 'score_2'
  | 'score_5'
  | 'score_0'
  | 'custom';

export type StampSize = 'sm' | 'md' | 'lg';

export interface PlacedStamp {
  id: string;
  pageNum: number;
  kind: StampKind;
  label: string;
  xPct: number; // 0..1 normalized relative to page width
  yPct: number; // 0..1 normalized relative to page height (top-down)
  size: StampSize;
  color: string;
}

export type DoubtMessageType = 'text' | 'audio' | 'screen_recording' | 'image' | 'file';

export interface DoubtMessage {
  id: string;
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
  created_at: string;
}

export type ProctorWarningSeverity = 'info' | 'strict';

export interface ProctorWarning {
  id: string;
  exam_id: string;
  student_id: string;
  teacher_id: string | null;
  teacher_name?: string | null;
  message: string;
  severity: ProctorWarningSeverity;
  sent_at: string;
  acknowledged_at: string | null;
}

export interface AdminStats {
  totalInstitutions: number;
  activeTeachers: number;
  activeStudents: number;
  totalExams: number;
  ongoingExams: number;
  completedExams: number;
}

export interface AuthSession {
  token: string;
  sessionToken?: string;
  sessionUpdatedAt?: string | null;
  user: UserProfile;
  backendMode: 'supabase' | 'local';
  driveMode: 'apps_script' | 'local';
  wsSupported?: boolean;
  rtcConfig?: {
    iceServers: Array<{
      urls: string | string[];
      username?: string;
      credential?: string;
    }>;
  };
  supabasePublic?: {
    url: string;
    anonKey: string;
  } | null;
  supabaseSession?: {
    access_token: string;
    refresh_token: string;
  } | null;
}
