# Examination Centre — Consolidated Feature Extensions Specification

> **Scope & Compatibility Notice:** This document is an **additive extension** to the core **Examination Centre** web application (Bootstrap 5, Supabase, Google Drive via Google Apps Script). **All existing core modules and guarantees remain intact and are reused directly**, including:
> - Dynamic institution white-label branding & modern 60fps UI transitions
> - Mobile-first responsive Bootstrap 5 layout (offcanvas menus, stacked cards, fullscreen modals)
> - Persistent login across refresh with strict single-device session enforcement
> - Multi-class teacher assignments & toggleable group-wise examiners
> - Per-student late submission overrides
> - Paper-based Question Paper multi-set shuffling, Online Exam Checker with grading stamps, and Times New Roman cover reports
> - Real-time Doubts chat (text, voice notes, screen recordings, images & document attachments)
> - Google Drive CRUD via Google Apps Script & low-latency indexed Supabase queries

---

## 1. Overview of Consolidated Extensions

This extension adds seven major functional capabilities on top of the Examination Centre platform while retaining every existing workflow:

1. **Dedicated Fullscreen CBT Creation & Editing Modal** with a multi-step wizard, draft auto-save, one-click question duplication, and live student preview.
2. **Rich-Text, Equation & Image Support inside MCQ Options** with lazy editor initialization and stable option UUIDs.
3. **High-Fidelity Formatted Evaluation Report** displaying the student's selected/typed answer alongside the correct answer, preserving exact rich-text formatting (size, color, spacing), MathJax equations, and aligned images without page-break clipping.
4. **Institution-Wise Admin User & Institute Management** featuring expandable institution user directories, full user editing, single/bulk user deletion, safeguarded institution deletion, and validated CSV bulk user onboarding with a downloadable template.
5. **Flexible-Window Exams ("Anytime Within Window" Mode)** for **both Paper-Based and CBT exams**, allowing students to sit for an exam at any time within a scheduled date/time window for a stipulated duration.
6. **Strict Entire-Screen Share Enforcement (`displaySurface: "monitor"`)** across all proctored exams, blocking specific window or browser-tab sharing.
7. **Unified CBT Proctoring & Optimized Composite Video Recording** ensuring webcam/mic/screen proctoring works identically in CBT exams and automatically recording an optimized, chunked Picture-in-Picture (Screen + Webcam + Audio) video for teachers on flexible-window exams.

---

## 2. Teacher Module — Dedicated CBT Creation Modal & Rich MCQ Options

### 2.1 Dedicated CBT Creation & Editing Modal (`#cbtExamModal`)
Clicking **"Create CBT Exam"** (or **Edit** on an existing CBT exam) launches a dedicated **`modal-fullscreen`** workspace (`data-bs-backdrop="static"` so accidental outside clicks never discard work):
- **Multi-Step Guided Wizard Navigation:**
  - **Step 1 — Exam Metadata, Schedule & Security:** `ExamID`, `Exam Name`, `Class / Subject` (filtered to teacher's assigned classes), **Schedule Mode** (*Fixed Schedule* vs. *Flexible Window*), `Multi-Examiner Group Toggle`, and **Anti-Copy / Paste Toggle** (`disable_copy_paste`).
  - **Step 2 — Sections & Equal-Marks Pooling:** Configure exam sections (e.g., *Section A: Pick 10 of 15 MCQs @ 1 mark each; Section B: Pick 2 of 4 Long Answers @ 5 marks each*) and negative marking rules so every student receives a shuffled pool with identical total marks.
  - **Step 3 — Question Authoring & Question Bank:** Split workspace with a section/question navigator on the left and the active question editor on the right. Supports importing/saving questions in a reusable **Class/Subject Question Bank**.
  - **Step 4 — Validation & Publish Summary:** Checks section pool counts, total marks, and missing answer keys before publishing.
- **Draft Auto-Save & Recovery:** Automatically saves work-in-progress CBT exams (`status = 'draft'`) to Supabase and `localStorage` so teachers can resume editing seamlessly after a refresh or break.
- **One-Click Question Duplication:** Every question card includes a **"Duplicate"** button that clones the question prompt, formatting, MathLive equations, uploaded images, options, and answer key into the same section for rapid pool creation.
- **"Preview as Student" Modal Drawer:** Allows the teacher to preview the exact student CBT interface—including shuffled options, rendered MathJax equations, images, and mobile/desktop breakpoints—before publishing.

### 2.2 Rich-Text, Equation & Image MCQ Options
Upgrade **Single-Choice** and **Multiple-Select** MCQ options from plain text inputs to full rich-content blocks:
- **Supported Option Content:**
  - Formatted rich text (bold, italic, underline, sub/superscripts, font color, inline code) via the self-hosted open-source editor (**Quill.js / Tiptap**).
  - Mathematical and chemical formulas via the **MathLive** equation builder rendered with **MathJax**.
  - Embedded option images (`JPG`, `PNG`, `WEBP`) uploaded to Google Drive via Google Apps Script with automatic client-side compression and responsive thumbnail sizing.
- **Lazy Editor Performance Optimization:**
  - Options render as lightweight HTML + MathJax preview cards by default and initialize the active rich-text/equation/image toolbar only when clicked/focused, keeping the modal fast even with 50+ questions.
- **Stable Option UUIDs (`option_id`):**
  - Each option is stored with a permanent `option_id` UUID inside `options_payload` (`[{ option_id, html, image_drive_id, image_url }]`) while `cbt_question_keys.correct_answer` references those exact `option_id`s—ensuring option shuffling per student never affects auto-grading or report comparisons.

### 2.3 Supported CBT Question Types & Student Interface
- **7 Supported Question Types:** `MCQ (Single-Choice)`, `MCQ (Multiple-Select)`, `True / False`, `Match the Following`, `Fill in the Blanks`, `Short Answer`, and `Long Answer`.
- **Student Question Palette & Navigation:** Color-coded status grid (*Answered*, *Not Answered*, *Marked for Review*, *Current*) with instant jump navigation on desktop and mobile.
- **Open-Source WYSIWYG Student Editor:** Students compose Short and Long Answers using self-hosted **Quill.js / Tiptap** + **MathLive** equation insertion, plus optional **voice note** or **screen recording** attachments uploaded via Google Apps Script.
- **Debounced Auto-Save & Timer Auto-Submit:** Saves answers continuously and submits automatically when time expires (or when the student's personal flexible-exam countdown reaches `00:00`).

---

## 3. High-Fidelity Evaluation Report (Student Answer vs. Correct Answer)

When a teacher grades/reviews a CBT submission (hybrid auto-grading for objective questions + manual grading/override for subjective answers) and releases results (**Return All** / **Return My Group**), the generated PDF report preserves exact authoring fidelity and provides a clear answer comparison:

### 3.1 Exact Formatting, Equation & Image Preservation
- **Fidelity Rendering Pipeline:**
  - Renders sanitized rich-text HTML directly inside an offscreen A4 print container so **paragraph structure, font sizes, text colors, highlights, bold/italics, lists, tables, and line spacing** match the teacher's and student's editor inputs verbatim.
  - **Equation Alignment:** Awaits `MathJax.typesetPromise()` on the print container before export so inline and display equations render crisply with proper baseline alignment and zero overlapping text.
  - **Image Positioning & Page-Break Protection:** Preloads Google Drive images as Base64 data URIs (preventing CORS or broken links), constrains max width/height cleanly within column margins, and applies CSS `break-inside: avoid` on question containers, image blocks, and answer comparison boxes so content never splits awkwardly across page boundaries.

### 3.2 Report Layout & Answer Comparison Structure
- **Report Header & Section Summary:**
  - Institution Logo & Name (white-labeled), Exam Name, Exam ID, Date, Candidate Name, Candidate ID, Total Score, Percentage, and a compact **Section-Wise Marks Breakdown Table**.
- **Per-Question Breakdown Block:**
  - **Question Header:** `Q. No.`, Section label, Status Badge (`Correct`, `Incorrect`, `Partial Credit`, `Needs Review`, or `Unattempted`), and `Marks Awarded / Max Marks`.
  - **Question Prompt:** Full formatted question text, equations, and embedded media.
  - **Student's Answer vs. Correct Answer Comparison:**
    - *Objective Questions (MCQ, True/False, Match, Fill in the Blanks):* Clearly displays **Your Selection / Answer** (rendering rich-text options, option images, and equations accurately) right alongside **Correct Answer** with visual check/cross indicators.
    - *Subjective Questions (Short / Long Answer):* Renders the student's formatted rich-text response verbatim (preserving font size, color, spacing, and equations), includes **clickable Google Drive links** (with duration/file label) for any attached voice notes or screen recordings, and displays the teacher's **Model Answer / Key** (if provided) and **Teacher Remarks**.

---

## 4. Flexible-Window Exams, Strict Entire-Screen Share & Unified Proctoring Recording

### 4.1 Flexible-Window Exams ("Anytime Within Window" Mode)
Support flexible scheduling across **both Paper-Based Exams and CBT Exams** in the Create / Edit Exam forms and Dedicated CBT Modal:
- **Schedule Mode Selector:**
  - **Fixed Schedule (Simultaneous):** Retains existing `exam_date`, `start_time`, `end_time`, and `submission_window_mins`.
  - **Flexible Window (Anytime Attempt):**
    - `available_from` (`timestamptz`): Date and time when the exam window opens to students.
    - `available_until` (`timestamptz`): Date and time when the exam window closes.
    - `duration_minutes` (`integer`): Stipulated exam duration each student gets once they enter the exam room.
    - `submission_window_mins` (`integer`, Paper-based exams only): Upload buffer after the student's personal timer expires to convert and submit their A4 answer booklet PDF.
    - **Window End Cutoff Policy:**
      - *Hard Cutoff (Default):* If a student starts late (e.g., 20 minutes before `available_until` on a 60-minute test), their personal timer caps at `available_until`.
      - *Full-Duration Cutoff:* Any student who starts before `available_until` receives the full `duration_minutes`.
- **Student Dashboard & Server-Anchored Personal Timer:**
  - Active flexible exams appear under **Current / Ongoing Exams** throughout `[available_from, available_until]` with badges showing `Flexible Window`, `Duration: X mins`, and `Closes: [Date & Time]`.
  - When the student clicks **Start Exam** and passes hardware proctoring checks, Supabase records `attempt_started_at = now()` and computes `personal_end_time` (persisting accurately across page refreshes and device handoffs).
  - At `personal_end_time`, CBT exams auto-submit immediately and Paper exams lock the Question Paper and open the student's personal submission window (while still respecting **Per-Student Late Submission Overrides**).

### 4.2 Strict Entire-Screen Share Enforcement (`displaySurface: "monitor"`)
Enforce full-monitor screen capture across **all proctored exams** (Paper and CBT, Fixed and Flexible):
- **Capture Request & Programmatic Validation:**
  - Invoke `navigator.mediaDevices.getDisplayMedia` with `video: { displaySurface: "monitor" }`, `selfBrowserSurface: "exclude"`, and `surfaceSwitching: "exclude"`.
  - Immediately inspect `const surface = screenTrack.getSettings().displaySurface;`.
  - If `surface !== "monitor"` (such as `"window"` or `"browser"`), immediately stop all media tracks (`stream.getTracks().forEach(t => t.stop())`), block entry into the exam room, and show a clear modal instructing the student to select **Entire Screen**.
- **Continuous Mid-Exam Monitoring:**
  - Monitor `screenTrack.onended` and verify `screenTrack.readyState === "live"` and `getSettings().displaySurface === "monitor"`.
  - If sharing stops or changes mid-exam, immediately blur/lock the exam interface, log a `screen_share_interrupted` event with timestamp, and block interaction until the student re-shares their **Entire Screen**.
- **Unsupported Device Guardrail:**
  - Detect devices/browsers without monitor capture support (mobile phones/tablets) and instruct students to enter the exam from a desktop/laptop browser (retaining mobile handoff strictly for the post-exam Paper PDF upload window).

### 4.3 Unified CBT Proctoring & Optimized Composite Video Recording
- **Consistent Live Proctoring in CBT Exams:**
  - Enforce the same mandatory pre-entry hardware gate (Webcam + Microphone + Entire-Screen Share) in CBT exams as Paper exams.
  - Connect CBT rooms to the Teacher's **Proctor Exam** dashboard (live camera, microphone, full screen, tab-switch counter, and real-time acknowledged warning overlays).
- **Composite Picture-in-Picture (PiP) Video Recorder for Flexible Exams:**
  - When a student enters any **Flexible Window Exam** (Paper or CBT), automatically start an offscreen **Composite Proctoring Recorder**:
    - **Low-CPU Canvas Compositing (`10 fps`):** Draws the Entire-Screen video track at `1280x720` (`8–12 fps`) and overlays the Webcam feed as a `240x180` Picture-in-Picture box in the bottom-right corner with a crisp timestamp and `Candidate ID` watermark.
    - **Audio Mixing (`AudioContext`):** Captures microphone audio via `MediaStreamDestination`.
    - **Bitrate Optimization:** Encodes via `MediaRecorder` (`video/webm;codecs=vp9,opus` with `vp8,opus` fallback) at `~350–450 kbps` video and `32 kbps` mono audio (`~2.5–4 MB/min`).
  - **Resilient Chunked Upload to Google Drive:**
    - Emits blobs every **4 minutes** (plus a final flush on submission/timeout) and uploads each segment in the background via Google Apps Script (`ExamID/Proctoring/<StudentID>/chunk_001.webm`, etc.), recording metadata in `proctor_recordings`.
    - Displays a subtle `Recording & Syncing...` status indicator in the exam header and completes any pending final chunk upload on submission.
- **Teacher Playback & Event-Synced Timeline:**
  - In **View Submissions** and **Proctor Exam**, add a **"Proctoring Recording"** button on each student card for flexible exams.
  - Opens a modal video player that plays chunks seamlessly in sequence, supports `1x / 1.5x / 2x` playback speed, and provides clickable **Proctoring Event Markers** (tab switches, warnings, screen-share drops) that seek directly to that video timestamp.

---

## 5. Admin Dashboard — Institution-Wise User Management & CSV Bulk Import

Upgrade the **Admin Dashboard** with complete lifecycle control over institutions and users:

### 5.1 Institution-Wise Row Directory ("See Users" View)
- **Institution Master Rows:**
  - Display all registered institutions in a searchable row-based list showing **Institution Logo, Name, Short Code, Total Teachers, Total Students, Active Exams**, and action buttons: **"See Users"**, **"Edit Branding/Details"**, and **"Delete Institution"**.
- **Expandable / Dedicated Institution User Directory (`See Users`):**
  - Clicking **"See Users"** on an institution row opens its scoped user directory showing **all Teachers and Students belonging to that institution**.
  - **Built-In Filtering & Search:** Filter instantly by Role (`All`, `Teachers`, `Students`), `Class`, `Batch Year`, or search by `Full Name`, `Email`, or `Candidate / Staff ID`.
  - **Bulk Selection Bar:** Select multiple users within the institution to perform **Bulk Class/Batch Reassignment** or **Bulk Delete**.

### 5.2 Full User Editing, Password Reset & Deletion
- **Edit Any User Detail:**
  - Clicking **"Edit"** on any teacher or student opens an Edit User modal allowing the Admin to update `Full Name`, `Email / Login ID`, `Password` (via secure Supabase Auth Admin Edge Function), `Role`, `Institution Transfer`, `Candidate / Staff ID`, `Class`, `Batch Year`, and (for teachers) multi-class & multi-subject assignments.
- **Delete Single or Multiple Users:**
  - Deleting a user invokes a secure server-side Edge Function that removes their Supabase Auth login (`auth.users`) and cascades cleanup across profile and assignment records.

### 5.3 Bulk User Onboarding via CSV (with Downloadable Template)
- **Downloadable CSV Template (`users_import_template.csv`):**
  - One-click **"Download CSV Template"** button inside the Bulk Upload modal downloads a ready-to-fill template with sample rows:
    ```csv
    full_name,email,password,role,candidate_or_staff_id,class_name,subject_name,batch_year
    Aarav Sharma,aarav.s@institute.edu,TempPass@123,student,STU-2026-001,Grade 10-A,,2026
    Priya Nair,priya.nair@institute.edu,TeachPass@123,teacher,TCH-104,Grade 10-A;Grade 10-B,Mathematics;Physics,2026
    ```
  - Supports semicolon-separated (`;`) multiple classes and subjects in a single row for teachers (`teacher_class_assignments`).
- **Pre-Import Validation Preview & Error Export:**
  - Validates required columns, email uniqueness, password strength, and role formatting client-side, displaying a color-coded **Validation Summary Table** (*Valid Rows* vs. *Rows with Errors*) with an `import_errors.csv` download for skipped rows.

### 5.4 Safeguarded Institution Deletion
- Clicking **"Delete Institution"** displays a warning modal summarizing all dependent records (`X Teachers`, `Y Students`, `Z Exams`, and associated Google Drive folders).
- Requires the Admin to **type the exact Institution Name** to unlock confirmation, executing cascading cleanup across Supabase Auth users, database tables, and Google Drive folders via Google Apps Script.

---

## 6. Additive Supabase Schema, Google Apps Script & Edge Functions

Run the following additive SQL updates on top of your existing schema:

```sql
-- 1. Extend `exams` for CBT mode, draft status, anti-copy/paste, flexible window & recording rules
ALTER TABLE exams
  ADD COLUMN IF NOT EXISTS exam_mode TEXT CHECK (exam_mode IN ('paper', 'cbt')) DEFAULT 'paper',
  ADD COLUMN IF NOT EXISTS status TEXT CHECK (status IN ('draft', 'published')) DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS disable_copy_paste BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS schedule_mode TEXT NOT NULL DEFAULT 'fixed'
    CHECK (schedule_mode IN ('fixed', 'flexible')),
  ADD COLUMN IF NOT EXISTS available_from TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS available_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS duration_minutes INT,
  ADD COLUMN IF NOT EXISTS cutoff_policy TEXT NOT NULL DEFAULT 'hard_cutoff'
    CHECK (cutoff_policy IN ('hard_cutoff', 'full_duration')),
  ADD COLUMN IF NOT EXISTS require_entire_screen BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS record_proctoring BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Extend `exam_student_assignments` for locked CBT question pools & flexible personal timers
ALTER TABLE exam_student_assignments
  ADD COLUMN IF NOT EXISTS cbt_drawn_question_ids UUID[],
  ADD COLUMN IF NOT EXISTS attempt_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS personal_end_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS personal_submission_deadline TIMESTAMPTZ;

-- 3. Chunked Proctoring Recordings (For Flexible-Window Exams)
CREATE TABLE IF NOT EXISTS proctor_recordings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  chunk_index INT NOT NULL,
  drive_file_id TEXT NOT NULL,
  file_url TEXT NOT NULL,
  start_offset_sec INT NOT NULL DEFAULT 0,
  duration_sec INT,
  file_size_bytes BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (exam_id, student_id, chunk_index)
);

-- 4. CBT Sections (Equal-Marks Section Pooling)
CREATE TABLE IF NOT EXISTS cbt_sections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  section_title TEXT NOT NULL,
  sort_order INT NOT NULL,
  questions_to_pick INT NOT NULL,
  marks_per_question NUMERIC NOT NULL,
  negative_marks NUMERIC DEFAULT 0
);

-- 5. CBT Questions & Reusable Question Bank (Supports Rich-Text & Image MCQ Options)
CREATE TABLE IF NOT EXISTS cbt_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID REFERENCES institutions(id) ON DELETE CASCADE,
  exam_id UUID REFERENCES exams(id) ON DELETE SET NULL,
  section_id UUID REFERENCES cbt_sections(id) ON DELETE CASCADE,
  subject_name TEXT,
  class_name TEXT,
  is_in_bank BOOLEAN DEFAULT FALSE,
  question_type TEXT CHECK (question_type IN (
    'mcq_single', 'mcq_multi', 'true_false', 'match', 'fill_blank', 'short_answer', 'long_answer'
  )) NOT NULL,
  prompt_html TEXT NOT NULL, -- Preserves exact formatting, font size, color, spacing & MathJax LaTeX
  media JSONB DEFAULT '[]'::jsonb, -- [{ type: 'image'|'video', driveFileId, url }]
  options_payload JSONB, -- [{ option_id: UUID, html: TEXT, image_drive_id: TEXT, image_url: TEXT }]
  shuffle_options BOOLEAN DEFAULT TRUE,
  created_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 6. Protected Answer Keys & Model Answers (Strict RLS: Teachers & Admins Only)
CREATE TABLE IF NOT EXISTS cbt_question_keys (
  question_id UUID PRIMARY KEY REFERENCES cbt_questions(id) ON DELETE CASCADE,
  correct_answer JSONB NOT NULL, -- Array of correct option_ids, boolean, match map, or accepted blank strings
  model_answer_html TEXT, -- Rendered in the final Q&A report for subjective questions
  grading_rubric TEXT
);

-- 7. Student Auto-Saved Responses, Marks & Per-Question Remarks
CREATE TABLE IF NOT EXISTS cbt_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  question_id UUID REFERENCES cbt_questions(id) ON DELETE CASCADE,
  option_order JSONB, -- Locked shuffled option_id array for this student
  answer_html TEXT, -- Exact rich-text formatting (size, color, spacing) + MathLive LaTeX
  answer_structured JSONB, -- Selected option_ids, match pairs, or blank strings
  media_attachments JSONB DEFAULT '[]'::jsonb, -- [{ type: 'audio'|'screen_recording', driveFileId, fileName, duration }]
  auto_marks NUMERIC,
  awarded_marks NUMERIC,
  teacher_remark TEXT,
  needs_manual_review BOOLEAN DEFAULT FALSE,
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(exam_id, student_id, question_id)
);

-- 8. Performance Indexes
CREATE INDEX IF NOT EXISTS idx_exams_flexible_window ON exams(institution_id, schedule_mode, available_from, available_until);
CREATE INDEX IF NOT EXISTS idx_proctor_recordings_exam_student ON proctor_recordings(exam_id, student_id, chunk_index);
CREATE INDEX IF NOT EXISTS idx_cbt_sections_exam ON cbt_sections(exam_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_cbt_questions_section ON cbt_questions(section_id);
CREATE INDEX IF NOT EXISTS idx_cbt_questions_bank ON cbt_questions(institution_id, class_name, subject_name) WHERE is_in_bank = TRUE;
CREATE INDEX IF NOT EXISTS idx_cbt_responses_exam_student ON cbt_responses(exam_id, student_id);
CREATE INDEX IF NOT EXISTS idx_cbt_responses_review ON cbt_responses(exam_id, needs_manual_review) WHERE needs_manual_review = TRUE;
CREATE INDEX IF NOT EXISTS idx_profiles_institution_users ON profiles(institution_id, role, class_name, batch_year);
```

### Google Apps Script & Supabase Edge Function Additions
- **Google Apps Script Actions:**
  - `UPLOAD_PROCTOR_CHUNK`: Saves 4-minute `.webm` composite recording chunks under `ExamID/Proctoring/<StudentID>/chunk_XXX.webm` and returns `{ fileId, fileUrl, sizeBytes }`.
  - `DELETE_FOLDER_TREE`: Recursively trashes Drive folders when an Admin deletes an institution or exam.
- **Supabase Admin Edge Function (`admin-user-management`):**
  - `BULK_CREATE_USERS`: Batch-creates `auth.users` accounts (`email_confirm: true`), `profiles`, and `teacher_class_assignments`.
  - `UPDATE_USER`: Updates `auth.users` email/password alongside `profiles` and teacher class mappings.
  - `DELETE_USERS`: Deletes one or more users from `auth.users` (cascading cleanly to `profiles`).
  - `DELETE_INSTITUTION`: Deletes all associated `auth.users` accounts for that institution, removes the `institutions` row, and triggers Google Apps Script folder cleanup.