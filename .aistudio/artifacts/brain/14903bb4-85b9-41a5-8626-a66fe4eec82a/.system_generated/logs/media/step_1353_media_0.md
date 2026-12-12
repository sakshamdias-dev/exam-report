# Examination Centre — Feature Additions, Bug Fixes & Admin Governance Specification

> **Scope & Compatibility Notice:** This document is an **additive extension and bug-fix specification** for the **Examination Centre** web application (Bootstrap 5, Supabase, Google Drive via Google Apps Script). It preserves all existing Paper-Based, CBT, Proctoring, Doubts Chat, and Dynamic Branding workflows while resolving critical proctoring/mobile issues and adding essential teacher and admin governance tools.

---

## 1. Delete Exam / Test (Teacher & Admin Modules)

Enable authorized teachers (exam creators) and admins (`admin` / `institution_admin`) to permanently delete an exam along with its associated database records and Google Drive files.

### 1.1 UI & Safeguarded Confirmation Flow
* **Placement:** Add a **"Delete"** button (`btn-outline-danger`) alongside *View Submissions*, *View Question Paper*, and *Edit* in the Teacher's **View Exams** tab and the Admin's master exam list.
* **Confirmation Modal (`#deleteExamModal`):**
  * Displays exam metadata (`Exam ID`, `Exam Name`, `Class`, `Scheduled Date`) and a live count of affected records (e.g., *"This will permanently delete 1 Question Paper folder, 42 student submissions, CBT responses, doubts, and proctoring recordings"*).
  * If `submissions_count > 0` or the exam is currently **Ongoing**, require the user to type the exact `Exam ID` (e.g., `EXAM-2026-101`) to enable the **"Confirm Permanent Delete"** button.
  * Show a multi-stage progress bar while deleting Google Drive folders and database records.

### 1.2 Cascading Cleanup Pipeline
1. **Google Drive Cleanup (via Google Apps Script):** Invoke `DELETE_FOLDER_TREE` targeting the exam's root folder (`Institution/Exams/<ExamID>/`), trashing all Question Paper sets, answer booklets, checked PDFs, doubts attachments, and proctoring video chunks.
2. **Supabase Database Deletion:** Delete the `exams` row (relying on `ON DELETE CASCADE` across `exam_question_sets`, `exam_groups`, `exam_student_assignments`, `submissions`, `proctor_warnings`, `proctor_recordings`, `doubts`, `cbt_sections`, `cbt_questions`, and `cbt_responses`—while preserving questions flagged `is_in_bank = TRUE` by setting their `exam_id = NULL`).

---

## 2. Question Paper PDF Optimizer / Compressor

Prevent slow uploads, mobile timeouts, and Google Apps Script payload limits (`~50 MB`) by compressing large Question Paper PDFs client-side before upload without sacrificing text or diagram legibility.

### 2.1 Client-Side Compression Pipeline (Web Worker)
* **Trigger:** Automatically runs when a teacher selects a Question Paper PDF exceeding a configurable threshold (e.g., `> 2.5 MB`), with an optional **"Compress PDF (Recommended)"** toggle and preset selector:
  * **High Clarity (`150 DPI`, JPEG quality `0.82`):** Crisp mathematical notation, small diagrams, and dense text (typical 60–75% size reduction).
  * **Balanced (`120 DPI`, JPEG quality `0.72`):** Standard text & diagrams (typical 75–85% size reduction).
  * **Keep Original (No Compression):** Bypass if the file is already small (`< 2.5 MB`) or vector-only.
* **Non-Blocking Processing (`PDF.js` + `pdf-lib` inside a Web Worker):**
  * Render each page offscreen at the target DPI scale, re-encode raster layers cleanly, and rebuild an optimized A4 PDF via `pdf-lib` with object stream compression enabled.
  * Display an immediate before/after badge (e.g., `18.4 MB → 3.1 MB (-83%)`) and a **"Preview Compressed PDF"** button so the teacher can verify sharpness before uploading to Google Drive.

---

## 3. Global & Contextual Progress Bars (Loading, Processing & Uploading)

Eliminate frozen-screen uncertainty on slow connections or large files by adding deterministic and indeterminate Bootstrap 5 progress indicators across every asynchronous operation:

| Operation | Progress UI Behavior |
| :--- | :--- |
| **Question Paper PDF Compression** | Determinate bar (`Compressing Page X of Y... %`) inside the Create/Edit Exam modal. |
| **Google Drive Uploads (QPs, Booklets, Chat Media, Offline Checked PDFs)** | Determinate chunked/XHR upload progress bar (`Uploading... XX% • X.X MB / Y.Y MB`) with status steps (*Encoding → Transferring to Drive → Verifying Link*). |
| **Student Image-to-A4-PDF Conversion** | Step-by-step progress bar (`Compressing Photo X of N → Generating A4 Booklet → Uploading...`). |
| **Online Exam Checker Save & Report Generation** | Modal overlay progress bar (`Rendering Ink & Stamps (Page X/Y) → Building Times New Roman Report → Saving to Drive...`). |
| **CBT High-Fidelity Report Generation** | Determinate bar (`Typesetting Equations → Embedding Images → Exporting PDF...`). |
| **Admin CSV Bulk Import & Batch Promotion** | Batch progress bar (`Processing Batch X of Y • N/Total Users Created`). |
| **Dashboard & Table Data Fetching** | Top slim animated brand-colored route loader bar + card/table shimmer skeletons. |

---

## 4. Bug Fix: Proctoring Composite Recording Not Saving or Accessible

### 4.1 Root Causes Identified & Fixed
1. **Unawaited Final Chunk Flush on Exam Submit:** When a student submitted or timed out, `mediaRecorder.stop()` was called without waiting for the asynchronous `ondataavailable` event and final Google Apps Script upload to finish before redirecting away from the Exam Room—dropping the final or sole video segment.
2. **Stale `MediaRecorder` / Missing `timeslice`:** Calling `mediaRecorder.start()` without a `timeslice` parameter (or relying solely on `requestData()` without proper WebM header/cluster handling) caused empty `0-byte` blobs in Chromium/Firefox.
3. **Apps Script Payload & CORS Response Parsing:** Large Base64 strings exceeding Apps Script's JSON parser limits or opaque redirect responses caused silent upload failures without writing to `proctor_recordings`.
4. **Missing/Broken Playback Reconstruction:** Attempting to feed multi-chunk `.webm` URLs directly into a standard `<video src="...">` tag fails because chunks `2..N` lack initialization headers unless stitched via **Media Source Extensions (MSE)** or played sequentially through a chunk playlist controller.

### 4.2 Complete Fix Specification
* **Reliable Recording Lifecycle (`ProctorRecorderService`):**
  * Start recording with explicit timeslice (`mediaRecorder.start(60000)`—emitting 1-minute chunks at `~350 kbps`, keeping each Base64 payload safely around `~3.2 MB`, well under Google Apps Script's ceiling).
  * Wrap `stopAndFlush()` in a `Promise` that awaits `onstop`, uploads the final blob, and writes the final `proctor_recordings` row **before** unlocking navigation or showing the submission confirmation screen (accompanied by a *"Finalizing & syncing proctoring recording..."* progress bar).
  * Add an **IndexedDB Offline Retry Buffer**: If a chunk upload fails due to a transient network drop, store the blob in `IndexedDB` and retry automatically with exponential backoff.
* **Reliable Teacher Video Player (`#proctorRecordingModal`):**
  * Query `proctor_recordings` ordered by `chunk_index ASC` (fixing RLS policies so both `examiner_id`, group examiners, and `institution_admin` / `admin` have `SELECT` access).
  * Fetch each chunk as a `Blob` (via Google Apps Script `GET_BASE64` or direct authenticated Drive stream URL) and play chunks seamlessly using a unified **Playlist Timeline Controller** (auto-advancing from `chunk_1` to `chunk_N` with a combined scrubber bar, `1x / 1.5x / 2x` speed toggle, and direct download button per segment).

---

## 5. Bug Fix: Mobile Users Blocked by Full-Screen Share Requirement

### 5.1 Root Cause
Mobile browsers (Android Chrome, iOS Safari, Samsung Internet) **do not implement `navigator.mediaDevices.getDisplayMedia()`** (`typeof navigator.mediaDevices?.getDisplayMedia !== 'function'`). Previously, calling `getDisplayMedia` threw a `TypeError` or failed the `displaySurface === 'monitor'` check, completely blocking mobile students from entering exams.

### 5.2 Cross-Platform Proctoring & Full-Screen Enforcement Fix
Implement **Capability-Aware Proctoring** that enforces strict Entire-Screen sharing on desktop/laptop devices while providing a secure, tamper-monitored **Mobile Full-Viewport Proctoring Mode** for mobile/tablet candidates:

* **1. Desktop & Laptop Browsers (`typeof navigator.mediaDevices?.getDisplayMedia === 'function'`):**
  * Retain **strict Entire-Screen enforcement** (`video: { displaySurface: "monitor" }`, verifying `screenTrack.getSettings().displaySurface === "monitor"` and blocking `"window"` or `"browser"` tabs).
* **2. Mobile & Tablet Browsers (Where `getDisplayMedia` is Unsupported):**
  * **Allow Mobile Entry (Configurable per Exam, Enabled by Default):** Introduce an `allow_mobile_exams` toggle on exams (default `TRUE`).
  * **Mandatory Fullscreen API Lock (`Element.requestFullscreen()`):** Require the mobile student to enter true **Device Fullscreen Mode** (hiding browser URL bars and navigation chrome) before the exam room unlocks. If the student exits fullscreen (`fullscreenchange`), immediately blur/lock the exam, log a `fullscreen_exited` proctoring violation, and require tapping **"Re-enter Fullscreen"** to resume.
  * **Mandatory Front Camera + Microphone Proctoring:** Require active front-facing `getUserMedia({ video: { facingMode: "user" }, audio: true })` stream for live WebRTC proctoring and PiP/webcam recording.
  * **Heightened Mobile Focus & Split-Screen Telemetry:** Listen to `visibilitychange`, `window.blur`, and `window.resize` (detecting mobile split-screen / floating picture-in-picture app overlays) and log instant alerts to the Teacher's **Proctor Exam** dashboard.
  * **Badge in Teacher Proctor View:** Display a clear **`Mobile Proctored (Fullscreen + Cam + Mic)`** badge on mobile candidates so invigilators know why screen-share video is replaced by fullscreen lock + live camera/mic telemetry.

---

## 6. Admin Dashboard: Structured Per-Institution Class & Subject Registry

Replace error-prone free-text `class_name` and `subject_name` inputs across the entire platform with a normalized, institution-scoped master registry.

### 6.1 Master Registry UI (`Classes & Subjects` Tab)
* **Classes Registry (`institution_classes`):**
  * Fields: `Class Name` (e.g., `Grade 10 - Section A`, `B.Tech CSE Sem 4`), `Class Code` (e.g., `G10-A`, `CSE-S4`), `Batch Year` (e.g., `2026`), `Sequence Order` (`sort_order`—used by the Batch Promotion Wizard), and `Status` (`active` / `archived`).
* **Subjects Registry (`institution_subjects`):**
  * Fields: `Subject Name` (e.g., `Applied Mathematics`), `Subject Code` (e.g., `MATH-401`), `Linked Class(es)`, and `Department / Tag`.

### 6.2 Platform-Wide Consistency & CSV Validation
* **Dropdown Selectors Everywhere:** User creation/editing, teacher multi-class assignments, CBT Question Bank tagging, and Create Exam forms now load strictly from `institution_classes` and `institution_subjects`.
* **CSV Bulk Import Validation:** During CSV user upload, `class_code` / `class_name` and `subject_code` / `subject_name` are validated directly against the institution's master registry—flagging typos immediately in the pre-import preview before any rows are committed.

---

## 7. Admin Dashboard: One-Click Academic Batch Promotion & Alumni Archiving Wizard

Add a **"Batch Promotion & Rollover"** wizard inside the Admin Dashboard to transition students cleanly at term/academic year end without losing historical records.

### 7.1 Guided 3-Step Promotion Wizard
* **Step 1 — Select Source Cohort:** Pick an `Institution`, `Source Class` (e.g., `Semester 3`), and `Batch Year` (e.g., `2025-2026`). Displays the exact count of active students (with an option to exclude specific detained/held-back students via checkboxes).
* **Step 2 — Choose Destination Action:**
  * **Option A — Promote to Next Class / Term:** Select an existing target class (e.g., `Semester 4`) or auto-create the next term class, and optionally update `batch_year` / academic session.
  * **Option B — Graduate / Mark as Alumni (Archive):** Transitions the selected students to `academic_status = 'alumni'` and marks the source class cohort as archived.
* **Step 3 — Preview & Execute:** Displays a summary (*"118 students promoted from Semester 3 → Semester 4; 2 held back"*), logs the action in `admin_audit_logs`, and updates all student records in a single batch transaction with a progress bar.

### 7.2 Alumni / Archived Cohort Rules
* **Exam Lockout:** Archived/Alumni students are automatically excluded from new exam assignments and cannot start ongoing/upcoming exams.
* **Historical Preservation:** Alumni accounts retain read-only access to their **Past Exams**, **Checked Answer Booklets**, **Times New Roman Reports**, and **CBT Q&A PDFs** (unless the institution explicitly disables alumni portal login).

---

## 8. Scoped `institution_admin` (Institution Coordinator) Role

Introduce a fourth RBAC role—**`institution_admin`**—created by the Super Admin (`admin`) to delegate day-to-day institution management safely.

### 8.1 Role Permissions Matrix

| Capability | Super Admin (`admin`) | Institution Admin (`institution_admin`) | Teacher (`teacher`) | Student (`student`) |
| :--- | :---: | :---: | :---: | :---: |
| Create / Delete Institutions & Branding | Yes | Edit Own Institution Branding Only | No | No |
| Create `institution_admin` Accounts | Yes | No | No | No |
| Manage Classes, Subjects & Batch Promotion | All Institutions | **Assigned Institution Only** | View Assigned | View Own |
| Create / Edit / Delete Teachers & Students | All Institutions | **Assigned Institution Only** | No | No |
| CSV Bulk User Upload | All Institutions | **Assigned Institution Only** | No | No |
| View / Monitor / Delete Exams & Proctor Logs | All Institutions | **Assigned Institution Only** | Assigned Exams | Own Exams |

### 8.2 UX & Security Guardrails
* **Super Admin Creation Flow:** In the Admin Dashboard's **Create User** modal and institution row actions, the Super Admin can select role **`Institution Admin`** and bind them to a single `institution_id`.
* **Scoped Dashboard Experience:** When an `institution_admin` logs in:
  * The portal automatically applies their institution's dynamic white-label branding.
  * All tabs (*Overview Stats, Classes & Subjects, Teachers, Students, CSV Bulk Import, Batch Promotion, Exams & Proctoring*) load strictly scoped to their `institution_id`, hiding cross-institution selectors and global Super Admin controls.
* **Database-Level Isolation:** Enforced at PostgreSQL Row Level Security (RLS) level—not just in frontend UI—so an `institution_admin` token can never query or mutate rows belonging to another `institution_id`.

---

## 9. Additive PostgreSQL Schema & RLS Migration

```sql
-- 1. Expand role constraint to support 'institution_admin' and add student academic status
ALTER TABLE profiles
  DROP CONSTRAINT IF EXISTS profiles_role_check,
  ADD CONSTRAINT profiles_role_check
    CHECK (role IN ('admin', 'institution_admin', 'teacher', 'student')),
  ADD COLUMN IF NOT EXISTS academic_status TEXT NOT NULL DEFAULT 'active'
    CHECK (academic_status IN ('active', 'alumni', 'suspended')),
  ADD COLUMN IF NOT EXISTS class_id UUID;

-- 2. Structured Per-Institution Classes Registry
CREATE TABLE IF NOT EXISTS institution_classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  class_name TEXT NOT NULL,
  class_code TEXT NOT NULL,
  batch_year INT,
  sort_order INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institution_id, class_code, batch_year)
);

-- Link profiles.class_id to institution_classes
ALTER TABLE profiles
  DROP CONSTRAINT IF EXISTS fk_profiles_class_id,
  ADD CONSTRAINT fk_profiles_class_id
    FOREIGN KEY (class_id) REFERENCES institution_classes(id) ON DELETE SET NULL;

-- 3. Structured Per-Institution Subjects Registry
CREATE TABLE IF NOT EXISTS institution_subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  subject_name TEXT NOT NULL,
  subject_code TEXT NOT NULL,
  department TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (institution_id, subject_code)
);

-- Link Class <-> Subject mapping (optional many-to-many association)
CREATE TABLE IF NOT EXISTS class_subject_mappings (
  class_id UUID NOT NULL REFERENCES institution_classes(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES institution_subjects(id) ON DELETE CASCADE,
  PRIMARY KEY (class_id, subject_id)
);

-- 4. Update teacher_class_assignments & exams to reference structured IDs
ALTER TABLE teacher_class_assignments
  ADD COLUMN IF NOT EXISTS class_id UUID REFERENCES institution_classes(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS subject_id UUID REFERENCES institution_subjects(id) ON DELETE CASCADE;

ALTER TABLE exams
  ADD COLUMN IF NOT EXISTS class_id UUID REFERENCES institution_classes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS subject_id UUID REFERENCES institution_subjects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS allow_mobile_exams BOOLEAN NOT NULL DEFAULT TRUE;

-- 5. Track device platform & proctoring mode on submissions
ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS client_platform TEXT DEFAULT 'desktop'
    CHECK (client_platform IN ('desktop', 'mobile')),
  ADD COLUMN IF NOT EXISTS proctor_mode TEXT DEFAULT 'entire_screen_cam_mic'
    CHECK (proctor_mode IN ('entire_screen_cam_mic', 'mobile_fullscreen_cam_mic'));

-- 6. Batch Promotion Audit Log
CREATE TABLE IF NOT EXISTS batch_promotion_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  performed_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  source_class_id UUID REFERENCES institution_classes(id) ON DELETE SET NULL,
  target_class_id UUID REFERENCES institution_classes(id) ON DELETE SET NULL,
  action_type TEXT NOT NULL CHECK (action_type IN ('promote', 'archive_alumni')),
  affected_student_count INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Indexes for Fast Registry & Proctoring Queries
CREATE INDEX IF NOT EXISTS idx_inst_classes_inst ON institution_classes(institution_id, status, sort_order);
CREATE INDEX IF NOT EXISTS idx_inst_subjects_inst ON institution_subjects(institution_id, subject_code);
CREATE INDEX IF NOT EXISTS idx_profiles_class_status ON profiles(institution_id, class_id, academic_status);
CREATE INDEX IF NOT EXISTS idx_proctor_recordings_lookup ON proctor_recordings(exam_id, student_id, chunk_index ASC);

-- 8. RLS Policy Helper for Scoped Institution Admin & Examiner Access to Proctoring Recordings
DROP POLICY IF EXISTS "examiners_and_admins_read_recordings" ON proctor_recordings;
CREATE POLICY "examiners_and_admins_read_recordings"
  ON proctor_recordings FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid()
        AND (
          p.role = 'admin'
          OR (p.role = 'institution_admin' AND p.institution_id = proctor_recordings.institution_id)
          OR (p.role = 'teacher' AND p.institution_id = proctor_recordings.institution_id)
        )
    )
  );
```