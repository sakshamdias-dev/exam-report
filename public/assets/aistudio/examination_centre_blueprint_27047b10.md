# Examination Centre — System Specification & Architecture Blueprint

## 1. Project Overview

**Examination Centre** is a full-featured online examination, proctoring, and evaluation platform designed for educational institutions. It supports three distinct user roles (**Admin**, **Teacher**, and **Student**), real-time proctoring, an interactive PDF inking/checking engine, and an automated A4 image-to-PDF answer booklet generator.

### Visual Theme & Branding

* **Color Palette:**

  * **Primary Blue:** `#0D6EFD` / `#0A3D62` (Headers, primary buttons, navigation, trust elements)

  * **Accent Orange:** `#FD7E14` / `#F97316` (Timers, alerts, call-to-action highlights, active states)

  * **Clean White:** `#FFFFFF` & Soft Neutral `#F8F9FA` (Backgrounds, cards, modals, high-readability exam surfaces)

* **UI Framework:** Bootstrap 5 (Responsive grid, offcanvas hamburger menu, modals, cards, badges).

### Mobile-First & Responsive Layout

The web app dynamically adapts its layout for mobile, tablet, and desktop screens using Bootstrap 5 breakpoints (`xs`, `sm`, `md`, `lg`, `xl`) to ensure effortless navigation on smaller viewports:

* **Adaptive Navigation:**

  * **Desktop:** Fixed or collapsible sidebar / top bar with spacious multi-column layouts.

  * **Mobile:** Compact top header with a full-height **Bootstrap Offcanvas** hamburger menu (for Admin & Teacher) and thumb-friendly tap targets (minimum `44px × 44px`).

* **Responsive Data Views:**

  * Multi-column tables (exams, submissions, user lists, proctoring logs) automatically collapse into stacked, swipeable **Bootstrap Cards** on mobile screens to eliminate horizontal scrolling.

* **Touch-Friendly Modals & Forms:**

  * Modals (such as *View Submissions*, *Create Exam*, and *Doubts Chat*) automatically switch to fullscreen (`modal-fullscreen-sm-down`) on mobile devices for maximum readability.

  * Form fields stack vertically (`col-12`) with mobile-appropriate input types (`date`, `time`, `number`, `file` with `capture="environment"` for camera uploads).

* **Mobile-Optimized Exam Room & Submission:**

  * In the Student Exam Room, the Question Paper viewer, timer, and Doubts chat adapt into a clean tabbed or bottom-drawer layout on mobile.

  * The **Image-to-PDF Submission** flow is heavily optimized for mobile devices (especially when students switch to their phones during the submission window) with direct camera capture, touch-friendly drag/tap reordering, and clear progress indicators.

* **Touch & Stylus Support for Online Exam Checker:**

  * The HTML5 Canvas supports Pointer Events (mouse, touch, and stylus/Apple Pencil) with a collapsible floating pen toolbar and pinch-to-zoom / pan controls on mobile and tablets.

### Performance, Efficiency & Low-Latency Architecture

The application is engineered to feel instantaneous at the user end, minimizing payload sizes, query execution times, and perceived latency:

* **Efficient Database Queries (Supabase / PostgreSQL):**

  * **Selective Column Fetching:** Never use `SELECT *` in production queries; fetch only the exact columns required for the current view (e.g., excluding heavy `proctor_logs` or `qp_structure` JSONB blobs from exam list views).

  * **Pagination & Lazy Loading:** All lists (exams, submissions, students, doubts history) use cursor-based or `.range()` pagination to keep initial loads fast.

  * **Targeted Indexing:** Strategic B-Tree and GIN indexes on foreign keys, status columns, and array columns (`assigned_student_ids`) to ensure sub-50ms query execution even at scale.

  * **Database-Side Aggregation:** Use PostgreSQL views or RPC functions for Admin statistics (total exams, active users) instead of fetching raw rows to the client.

* **Fast User-End Experience & Reduced Response Time:**

  * **Client-Side Caching:** Cache static/semi-static data (institution details, logos, user profiles, and already-fetched Question Paper PDFs) in `IndexedDB` / `sessionStorage` to avoid redundant Google Apps Script round-trips.

  * **Optimistic UI Updates:** Actions like sending a text doubt, saving marks, or updating exam metadata reflect immediately in the UI while syncing in the background.

  * **Client-Side Image Compression:** Before generating the A4 Answer Booklet PDF, compress and resize captured photos on the client (using HTML5 Canvas) to keep PDF file sizes lightweight and Google Drive uploads fast.

  * **Non-Blocking Heavy Work:** Offload PDF rendering (`PDF.js` web workers) and PDF generation (`pdf-lib` / `jsPDF`) so the main UI thread remains smooth and responsive.

  * **Debounced & Batched Telemetry:** Batch proctoring logs (tab switches, heartbeats) and debounce search/filter inputs to prevent flooding Supabase with unnecessary network requests.

## 2. Technology Stack

| Layer | Technology | Purpose | 
| ----- | ----- | ----- | 
| **Frontend UI** | HTML5, CSS3, Bootstrap 5, Vanilla JS (or React/Vue) | Responsive dashboards, modals, custom PDF viewer, canvas inking | 
| **Backend & Auth** | **Supabase** (Auth, PostgreSQL, Realtime) | Compulsory login, RLS security, single-session tracking, real-time doubts chat & proctoring logs | 
| **File Storage & CRUD** | **Google Drive + Google Apps Script** | All file uploads, updates, downloads, and deletions (QPs, Answer Booklets, Checked PDFs, Logos, Media) | 
| **Proctoring Media** | **WebRTC** (Signaling via Supabase Realtime) | Live camera, microphone, and screen-share streaming | 
| **PDF Processing** | `PDF.js`, `pdf-lib`, `jsPDF`, `Fabric.js` / HTML5 Canvas | Rendering QPs, decompiling PDFs for online inking, and generating stamped A4 booklets | 

## 3. Authentication & Session Management

* **Compulsory Login:** Unauthenticated users are strictly redirected to the Login screen. No public signup is allowed.

* **Role-Based Access Control (RBAC):**

  * **Admin:** Credentials seeded directly in Supabase by the developer.

  * **Teacher & Student:** Accounts created by the Admin; users log in using Admin-provided credentials.

* **Single Active Session Enforcement:**

  * A `session_token` is stored in the `users` table and updated upon every login.

  * Students can switch devices during an ongoing exam or submission window; logging in on a new device immediately invalidates the previous session via Supabase Realtime listener.

## 4. User Dashboards & Functional Requirements

### 4.1 Admin Dashboard

The Admin manages institutional setup, user provisioning, and platform-wide analytics.

* **Overview & Statistics Tab:**

  * Summary cards: Total Institutions, Active Teachers, Active Students, Total/Ongoing/Completed Exams (fetched via fast PostgreSQL RPCs).

  * Master table of all exams across institutions with status filters and pagination (converts to stacked cards on mobile).

* **Institution Management:**

  * Create and edit institutions (Institution Name, Logo uploaded via Apps Script, Address, Contact Details).

* **User Management Tab (Separate Tab):**

  * Create **Teacher** and **Student** accounts with login credentials.

  * Assign users to an **Institution**, **Classes**, **Subjects/Courses**, and **Batch Year**.

### 4.2 Teacher Dashboard

Features a **Left Hamburger Menu (Bootstrap Offcanvas)** with four primary tabs:

#### 1. Create Exam

Form fields:

* `ExamID` (Auto-generated or custom unique code)

* `Exam Name`, `Date of Exam`, `Start Time`, `End Time`

* `Submission Window Time` (in minutes): E.g., if the exam ends at `7:34 AM` and the window is `5 mins`, the QP locks at `7:34 AM` and the student has until `7:39 AM` to submit before the exam closes.

* `Question Paper PDF`: Uploaded to Google Drive via Google Apps Script.

* `Question Paper Structure`: Dynamic builder (Question Number, Sub-parts, Max Marks) used for online checking and automated report generation.

* `Assigned Examiner`: Defaults to the creating teacher; can be reassigned to any teacher in the same institution.

* `Assigned Students`: Defaults to all students in the selected class. Supports selecting specific students and **creating reusable student groups**.

#### 2. View Exams

* Lists all exams sorted **latest to oldest** (paginated for fast rendering).

* Each exam card/row includes three action buttons:

  * **View Submissions:** Opens a large modal (`modal-fullscreen-sm-down` on mobile) displaying all assigned students and their submission status in responsive cards.

    * *Card Actions:*

      * **View Answer Booklet:** Opens the student's submitted PDF in a viewer.

      * **Check Online:** Launches the **Online Exam Checker**.

      * **Check Offline:** Downloads the student's PDF; provides inputs to enter total marks and upload the offline-checked PDF (via Apps Script).

    * *Modal Header Action:* **Return All** button — discloses marks to all students and releases the checked answer sheets.

  * **View Question Paper:** Previews the uploaded Question Paper PDF (cached locally after first load).

  * **Edit:** Opens the exam form with **all fields editable** (including replacing the QP PDF via Apps Script).

#### 3. Doubts

* Real-time 1-on-1 chat between the invigilating teacher and candidates currently taking an exam (mobile-friendly split-to-stacked chat view).

* Supports sending and receiving:

  * **Text Messages** (Supabase Realtime with optimistic UI)

  * **Voice/Sound Notes** (Recorded in browser, uploaded via Apps Script, playable inline)

  * **Screen Recordings** (Captured via MediaRecorder API, uploaded via Apps Script, playable inline)

#### 4. Proctor Exam

* Teacher selects an ongoing exam, then selects a specific student to monitor.

* **Live Feeds (WebRTC):** View student's Camera, hear Microphone, and view Screen Share (stacks vertically on mobile).

* **Activity & Integrity Telemetry:** Real-time log of:

  * Tab switches / window focus loss count & timestamps

  * Exam room entry / paper start time

  * Submission time and room exit time

### 4.3 Online Exam Checker (Teacher Module)

* **Page-by-Page Decompilation:** Uses `PDF.js` (with Web Workers) to render each page of the student's answer booklet onto an HTML5 Canvas on demand.

* **Annotation Toolbar:**

  * Pens: **Black**, **Blue**, **Red**, **Green** (with adjustable stroke width).

  * **Eraser** tool.

  * Responsive floating/bottom toolbar on mobile & tablets with touch/stylus support.

* **Marks & Report Panel:**

  * If a `Question Paper Structure` was defined during exam creation, displays question-wise mark input fields with automatic total calculation (collapsible drawer on mobile).

* **Save & Override Workflow:**

  * Clicking **Finish** flattens the inked canvas layers onto the original PDF using `pdf-lib`, generates the marks report, and uploads the checked PDF to Google Drive via Apps Script.

  * Saving **does not** immediately send results to the student (held until **Return All** is clicked).

  * Teachers can re-open and edit a checked paper; saving overrides the previous checked PDF in Google Drive.

### 4.4 Student Dashboard

* **Minimalist Interface:** No navigation menu. Displays exams categorized into **Ongoing Exams**, **Upcoming Exams**, and **Past Exams**, sorted **latest to oldest** in responsive cards.

* **Exam Room Entry & Proctoring Surrender:**

  * Entering an ongoing exam requires granting **Camera**, **Microphone**, and **Screen Share** permissions.

  * Once granted, the interface locks (Fullscreen API + tab-switch detection).

  * **Device Switching:** Students can log in from another device during the exam or submission window; only one session remains active at a time.

* **Exam Room Interface:**

  * **Custom PDF Viewer:** Securely renders the Question Paper (disables right-click/print/download) with pinch-to-zoom on mobile and local caching to prevent re-fetching.

  * **Countdown Timer:** Sticky header badge displaying remaining exam time, transitioning to the submission window timer.

  * **Doubts Chat Drawer:** Real-time chat with the invigilator (text, audio notes, screen recordings).

* **Time Enforcement:**

  * **Exam End Time:** Question Paper immediately locks and disappears; UI switches strictly to the Submission Panel.

  * **Exam Duration + Submission Window:** Student is permitted to enter and leave the room.

  * **After Submission Window:** Room entry is permanently blocked. If no submission was uploaded, the exam is marked **Unattempted**.

#### Answer Booklet Submission (Image-to-PDF Engine)

* Students can capture (direct mobile camera support) or upload multiple photos of their handwritten answer sheets.

* **Reorder UI:** Touch-friendly drag-and-drop or up/down buttons to rearrange image order before generating the PDF.

* **Automated A4 Standardization (`jsPDF` / `pdf-lib`):**

  * Images are compressed client-side for fast uploads, normalized to **Portrait orientation**, scaled uniformly, and pasted onto a **blank A4 page** (`210mm × 297mm`).

  * **Header/Footer Stamping:** Automatically stamps **Candidate ID**, **Exam ID**, **Date**, and **Page Numbers** (`Page X of Y`) on every page.

* **Auto-Attach & Download:** The generated PDF is automatically uploaded via Google Apps Script, attached to the student's submission record, and made available for the student to download as a receipt.

## 5. Google Drive & Google Apps Script (File CRUD Architecture)

All file operations bypass Supabase Storage and route through a deployed **Google Apps Script Web App**.

### Required Endpoints (`doPost(e)`)

| Action | Payload | Behavior | 
| ----- | ----- | ----- | 
| `UPLOAD` | `{ action, fileName, mimeType, base64Data, folderPath }` | Creates folder hierarchy if needed, saves file to Drive, sets link permissions, returns `{ fileId, viewUrl, downloadUrl }`. | 
| `UPDATE` | `{ action, fileId, base64Data, fileName }` | Replaces existing file content (used when overriding checked papers or editing QPs) while preserving or returning the updated `fileId`. | 
| `DELETE` | `{ action, fileId }` | Moves file to Trash in Google Drive. | 
| `GET_BASE64` | `{ action, fileId }` | Fetches file bytes as Base64 (used by `PDF.js` / Online Exam Checker to avoid CORS restrictions). | 

## 6. Supabase Database Schema (PostgreSQL)

```sql
-- 1. Institutions
CREATE TABLE institutions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  logo_file_id TEXT,
  details JSONB,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 2. Users (Linked to Supabase Auth)
CREATE TABLE profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  institution_id UUID REFERENCES institutions(id),
  role TEXT CHECK (role IN ('admin', 'teacher', 'student')) NOT NULL,
  full_name TEXT NOT NULL,
  candidate_or_staff_id TEXT UNIQUE,
  class_name TEXT,
  subjects TEXT[],
  batch_year INT,
  active_session_token TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 3. Student Groups
CREATE TABLE student_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id UUID REFERENCES institutions(id),
  created_by UUID REFERENCES profiles(id),
  group_name TEXT NOT NULL,
  student_ids UUID[] NOT NULL
);

-- 4. Exams
CREATE TABLE exams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_code TEXT UNIQUE NOT NULL,
  institution_id UUID REFERENCES institutions(id),
  exam_name TEXT NOT NULL,
  exam_date DATE NOT NULL,
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  submission_window_mins INT DEFAULT 5,
  qp_drive_file_id TEXT,
  qp_structure JSONB, -- e.g. [{"q": "1a", "max_marks": 5}, ...]
  examiner_id UUID REFERENCES profiles(id),
  assigned_student_ids UUID[],
  results_returned BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 5. Submissions & Proctoring Logs
CREATE TABLE submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES profiles(id),
  status TEXT CHECK (status IN ('not_started', 'in_progress', 'submitted', 'unattempted')) DEFAULT 'not_started',
  started_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  exited_at TIMESTAMPTZ,
  tab_switch_count INT DEFAULT 0,
  proctor_logs JSONB DEFAULT '[]'::jsonb,
  answer_sheet_file_id TEXT,
  checked_sheet_file_id TEXT,
  question_marks JSONB,
  total_marks NUMERIC,
  is_checked BOOLEAN DEFAULT FALSE,
  UNIQUE(exam_id, student_id)
);

-- 6. Real-Time Doubts Chat
CREATE TABLE doubts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id UUID REFERENCES profiles(id),
  sender_id UUID REFERENCES profiles(id),
  message_type TEXT CHECK (message_type IN ('text', 'audio', 'screen_recording')) NOT NULL,
  content TEXT, -- Text message or Google Drive File ID
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 7. Performance Indexes (For Fast, Efficient Queries)
CREATE INDEX idx_profiles_inst_role ON profiles(institution_id, role);
CREATE INDEX idx_exams_inst_date ON exams(institution_id, exam_date DESC, start_time DESC);
CREATE INDEX idx_exams_examiner ON exams(examiner_id);
CREATE INDEX idx_exams_assigned_students ON exams USING GIN (assigned_student_ids);
CREATE INDEX idx_submissions_exam_status ON submissions(exam_id, status);
CREATE INDEX idx_submissions_student ON submissions(student_id);
CREATE INDEX idx_doubts_exam_student_time ON doubts(exam_id, student_id, created_at ASC);
```

## 7. Implementation Roadmap

1. **Phase 1: Core Infrastructure** — Set up Supabase project, run SQL schema & performance indexes, configure Row Level Security (RLS), and deploy the Google Apps Script Web App for Drive CRUD.

2. **Phase 2: Auth & Admin Dashboard** — Implement compulsory login, single-session token listener, and responsive Admin CRUD for Institutions, Teachers, and Students with RPC-based analytics.

3. **Phase 3: Teacher Exam Management** — Build the responsive Bootstrap offcanvas dashboard, Create/Edit Exam forms, Question Paper Structure builder, and Student Group selector.

4. **Phase 4: Student Exam Room & Image-to-PDF** — Build the mobile-friendly Student dashboard, custom cached PDF viewer, timer/lockout logic, and compressed A4 portrait Image-to-PDF booklet generator with camera capture.

5. **Phase 5: Proctoring & Real-Time Doubts** — Integrate WebRTC for live camera/mic/screen monitoring, batched tab-switch telemetry, and the Doubts chat with audio/screen-recording uploads.

6. **Phase 6: Online & Offline Evaluation** — Build the touch/stylus-ready Online Exam Checker (pen tools, eraser, Web Worker PDF rendering, `pdf-lib` flattening), Offline check workflow, and the "Return All" results release.