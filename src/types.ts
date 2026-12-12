export type UserRole = 'admin' | 'institution_admin' | 'teacher' | 'student';
export type AcademicStatus = 'active' | 'alumni' | 'suspended';
export type ClientPlatform = 'desktop' | 'mobile' | 'tablet';
export type ProctorMode = 'desktop_screen_cam_mic' | 'mobile_fullscreen_cam_mic';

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

export interface InstitutionClass {
  id: string;
  institution_id: string;
  class_name: string;
  sort_order: number;
  is_active?: boolean;
  created_at?: string;
}

export interface InstitutionSubject {
  id: string;
  institution_id: string;
  subject_name: string;
  subject_code: string | null;
  is_active?: boolean;
  created_at?: string;
}

export interface ClassSubjectMapping {
  id: string;
  institution_id: string;
  class_id: string;
  subject_id: string;
  class_name?: string;
  subject_name?: string;
  created_at?: string;
}

export interface InstitutionRegistryPayload {
  classes: InstitutionClass[];
  subjects: InstitutionSubject[];
  mappings: ClassSubjectMapping[];
}

export interface TeacherClassAssignment {
  id?: string;
  institution_id?: string | null;
  teacher_id?: string;
  class_id: string;
  subject_id: string;
  class_record_id?: string | null;
  subject_record_id?: string | null;
  batch_year: number | null;
  created_at?: string;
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
  class_id?: string | null;
  subjects: string[];
  batch_year: number | null;
  academic_status?: AcademicStatus;
  class_assignments?: TeacherClassAssignment[];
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

export type QPStructureMode = 'shared' | 'per_set';

export interface ExamQuestionSet {
  id: string;
  exam_id?: string;
  set_label: string;
  drive_file_id: string | null;
  file_url?: string | null;
  qp_structure: QPQuestionPart[];
  assigned_count?: number;
  created_at?: string;
}

export interface ExamGroup {
  id: string;
  exam_id?: string;
  group_name: string;
  examiner_id: string | null;
  examiner_ids: string[];
  examiner_names?: string[];
  student_ids: string[];
  results_returned: boolean;
  created_at?: string;
}

export type ExamMode = 'paper' | 'cbt';
export type ExamStatus = 'draft' | 'published';
export type ScheduleMode = 'fixed' | 'flexible';
export type CutoffPolicy = 'hard_cutoff' | 'full_duration';

export type CbtQuestionType =
  | 'mcq_single'
  | 'mcq_multi'
  | 'true_false'
  | 'match'
  | 'fill_blank'
  | 'short_answer'
  | 'long_answer';

export type CbtMediaType = 'image' | 'video';
export type CbtGradingMode = 'exact' | 'partial';

export interface CbtOptionItem {
  id: string;
  html: string;
  image_file_id?: string | null;
  image_url?: string | null;
}

export interface CbtMatchPair {
  id: string;
  left_html: string;
  right_html: string;
}

export interface CbtCorrectAnswerPayload {
  option_id?: string; // mcq_single
  option_ids?: string[]; // mcq_multi
  boolean_val?: boolean; // true_false
  match_map?: Record<string, string>; // match: left pair id -> right option id/text
  accepted_answers?: string[]; // fill_blank accepted variants
  case_sensitive?: boolean;
}

export interface CbtStudentResponsePayload {
  option_id?: string | null;
  option_ids?: string[];
  boolean_val?: boolean | null;
  match_map?: Record<string, string>; // leftId -> rightId
  blank_text?: string;
  option_order?: string[]; // locked option order for shuffled MCQ
  right_order?: Array<{ id: string; html: string }>; // locked shuffled right column for Match
}

export interface CbtSection {
  id: string;
  exam_id?: string;
  section_title: string;
  sort_order: number;
  questions_to_pick: number;
  marks_per_question: number;
  negative_marks: number;
  created_at?: string;
}

export interface CbtQuestion {
  id: string;
  section_id: string;
  exam_id?: string;
  institution_id?: string | null;
  class_name?: string | null;
  subject_name?: string | null;
  question_type: CbtQuestionType;
  prompt_html: string;
  options_json: CbtOptionItem[] | CbtMatchPair[];
  media_url?: string | null;
  media_file_id?: string | null;
  media_type?: CbtMediaType | null;
  shuffle_options: boolean;
  is_in_bank: boolean;
  sort_order: number;
  created_by?: string | null;
  created_at?: string;
}

export interface CbtQuestionKey {
  question_id?: string;
  correct_answer_json: CbtCorrectAnswerPayload;
  grading_mode: CbtGradingMode;
  rubric_html?: string | null;
  model_answer_html?: string | null;
}

export interface CbtQuestionWithKey extends CbtQuestion {
  key: CbtQuestionKey;
}

export interface CbtSectionBlueprint extends CbtSection {
  questions: CbtQuestionWithKey[];
}

export interface CbtResponseRecord {
  id?: string;
  exam_id: string;
  student_id: string;
  question_id: string;
  response_json: CbtStudentResponsePayload;
  answer_html: string | null;
  audio_file_id: string | null;
  audio_file_url: string | null;
  audio_file_name?: string | null;
  audio_duration_sec?: number | null;
  screen_rec_file_id: string | null;
  screen_rec_file_url: string | null;
  screen_rec_file_name?: string | null;
  screen_rec_duration_sec?: number | null;
  marked_for_review: boolean;
  auto_marks_awarded: number | null;
  manual_marks_awarded: number | null;
  teacher_remarks: string | null;
  needs_manual_review: boolean;
  updated_at?: string;
}

export interface CbtStudentSessionQuestion {
  id: string;
  section_id: string;
  section_title: string;
  marks_per_question: number;
  negative_marks: number;
  question_type: CbtQuestionType;
  prompt_html: string;
  options: CbtOptionItem[]; // for match, contains left prompts; right column is in match_right_options
  match_right_options?: CbtOptionItem[];
  media_url?: string | null;
  media_file_id?: string | null;
  media_type?: CbtMediaType | null;
  grading_mode?: CbtGradingMode;
  sort_order: number;
}

export interface CbtStudentSessionPayload {
  exam: Exam;
  sections: Array<{
    id: string;
    section_title: string;
    sort_order: number;
    questions_to_pick: number;
    marks_per_question: number;
    negative_marks: number;
  }>;
  questions: CbtStudentSessionQuestion[];
  responses: CbtResponseRecord[];
  submission: Submission | null;
  total_possible_marks: number;
}

export interface CbtReviewQuestionEntry {
  question: CbtQuestionWithKey;
  section: CbtSection;
  response: CbtResponseRecord | null;
  effective_marks: number;
}

export interface CbtReviewPayload {
  exam: Exam;
  submission: Submission;
  student: {
    id: string;
    full_name: string;
    candidate_or_staff_id: string | null;
    class_name: string | null;
  };
  items: CbtReviewQuestionEntry[];
  total_possible_marks: number;
  total_awarded_marks: number;
  needs_review_count: number;
}

export interface CbtBankQuestionItem {
  id: string;
  exam_id: string | null;
  exam_name?: string | null;
  exam_code?: string | null;
  institution_id: string | null;
  class_name: string | null;
  subject_name: string | null;
  question_type: CbtQuestionType;
  prompt_html: string;
  options_json: CbtOptionItem[] | CbtMatchPair[];
  media_url: string | null;
  media_file_id: string | null;
  media_type: CbtMediaType | null;
  shuffle_options: boolean;
  is_in_bank: boolean;
  key: CbtQuestionKey;
  created_at: string;
}

export interface ExamStudentAssignment {
  id?: string;
  exam_id: string;
  student_id: string;
  question_set_id: string | null;
  set_label?: string | null;
  qp_drive_file_id?: string | null;
  qp_structure?: QPQuestionPart[] | null;
  cbt_drawn_question_ids?: string[] | null;
  group_id?: string | null;
  group_name?: string | null;
  result_returned: boolean;
  late_submission_allowed: boolean;
  late_submission_deadline: string | null;
  late_override_by: string | null;
  late_override_by_name?: string | null;
  late_override_reason: string | null;
  is_late_submission: boolean;
  attempt_started_at?: string | null;
  personal_end_time?: string | null;
  personal_submission_deadline?: string | null;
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
  class_name?: string | null;
  class_id?: string | null;
  subject_name?: string | null;
  subject_id?: string | null;
  created_by?: string | null;
  examiner_id: string | null;
  examiner_name?: string;
  multi_examiner_enabled?: boolean;
  assigned_student_ids: string[];
  results_returned: boolean;
  question_sets?: ExamQuestionSet[];
  groups?: ExamGroup[];
  my_group_names?: string[];
  my_group_ids?: string[];
  is_exam_creator?: boolean;
  student_assignment?: ExamStudentAssignment | null;
  student_assignments?: ExamStudentAssignment[];
  cbt_total_marks?: number;
  cbt_question_count?: number;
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
    | 'fullscreen_restored'
    | 'device_switched'
    | 'screen_share_stopped'
    | 'screen_share_interrupted'
    | 'camera_stopped'
    | 'screen_share_resumed'
    | 'camera_resumed'
    | 'submitted'
    | 'exited_room';
  timestamp: string;
  detail?: string;
}

export interface ProctorRecordingChunk {
  id: string;
  institution_id: string | null;
  exam_id: string;
  student_id: string;
  chunk_index: number;
  drive_file_id: string;
  file_url: string | null;
  start_offset_sec: number;
  duration_sec: number;
  file_size_bytes: number;
  created_at: string;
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
  needs_review_count?: number;
  question_set_id?: string | null;
  set_label?: string | null;
  group_id?: string | null;
  group_name?: string | null;
  result_returned?: boolean;
  late_submission_allowed?: boolean;
  late_submission_deadline?: string | null;
  late_override_by?: string | null;
  late_override_by_name?: string | null;
  late_override_reason?: string | null;
  is_late_submission?: boolean;
  attempt_started_at?: string | null;
  personal_end_time?: string | null;
  personal_submission_deadline?: string | null;
  recording_chunk_count?: number;
  client_platform?: ClientPlatform;
  proctor_mode?: ProctorMode;
}

export interface ExamDeletePreview {
  exam_id: string;
  exam_code: string;
  exam_name: string;
  exam_mode?: ExamMode;
  submissions_count: number;
  is_ongoing: boolean;
  cbt_bank_preserved_count: number;
}

export interface BatchPromotionLog {
  id: string;
  institution_id: string;
  source_class_name: string;
  source_batch_year: number | null;
  target_class_name: string | null;
  target_batch_year: number | null;
  graduate_to_alumni: boolean;
  promoted_count: number;
  held_back_count: number;
  held_back_student_ids: string[];
  promoted_by: string | null;
  notes: string | null;
  created_at: string;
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

export interface InstitutionWithCounts extends Institution {
  teacher_count?: number;
  student_count?: number;
  active_exam_count?: number;
  total_exam_count?: number;
}

export interface BulkImportUserRowInput {
  row_number: number;
  full_name: string;
  email: string;
  role: 'teacher' | 'student';
  candidate_or_staff_id: string;
  class_name?: string | null;
  batch_year?: number | null;
  subjects?: string[];
  class_assignments?: TeacherClassAssignment[];
  password?: string;
}

export interface BulkImportResultItem {
  row_number: number;
  email: string;
  full_name: string;
  status: 'created' | 'failed';
  error?: string;
  user?: UserProfile;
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
