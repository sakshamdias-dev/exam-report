import 'dotenv/config';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { signAuthToken, verifyAuthToken } from './auth.ts';
import {
  acknowledgeProctorWarning,
  appendProctorEvents,
  authenticateUser,
  claimInitialAdmin,
  clearSessionToken,
  createDoubtMessage,
  createOrUpdateExam,
  createProctorWarning,
  createStudentGroup,
  createUserAccount,
  getAdminStats,
  getBootstrapStatus,
  getExamById,
  getInstitutionBrandingById,
  isRegisteredBrandingAsset,
  isSupabaseConfigured,
  listDoubts,
  listExams,
  listInstitutions,
  listProctorWarnings,
  listStudentGroups,
  listStudentSubmissions,
  listSubmissionsForExam,
  listUsers,
  markExamResultsReturned,
  pollWebRtcSignals,
  pushWebRtcSignal,
  saveCheckedEvaluation,
  saveStudentAnswerSubmission,
  updateUserAccount,
  upsertInstitution,
  verifyActiveSession,
} from './db.ts';
import {
  deleteFileFromDrive,
  getFileBase64FromDrive,
  isAppsScriptConfigured,
  updateFileInDrive,
  uploadFileToDrive,
} from './storage.ts';
import type {
  DoubtMessageType,
  InstitutionDetails,
  ProctorLogEvent,
  ProctorWarningSeverity,
  QPQuestionPart,
  SubmissionStatus,
  UserProfile,
  UserRole,
} from '../types.ts';

export interface AuthenticatedRequest extends Request {
  authUser?: UserProfile;
  sessionToken?: string;
}

export interface RealtimeHooks {
  broadcastToUser?: (userId: string, payload: Record<string, unknown>) => void;
  broadcastToRoles?: (roles: UserRole[], payload: Record<string, unknown>, examId?: string) => void;
  invalidateOlderSessions?: (userId: string, newSessionToken: string) => void;
}

function getSupabasePublicConfig(): { url: string; anonKey: string } | null {
  if (!isSupabaseConfigured()) return null;
  return {
    url: process.env.SUPABASE_URL!.trim(),
    anonKey: process.env.SUPABASE_ANON_KEY!.trim(),
  };
}

function getPublicRtcConfig(): {
  iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
} {
  const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];
  const turnUrlsRaw = process.env.TURN_URLS?.trim();
  if (turnUrlsRaw) {
    const urls = turnUrlsRaw
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);
    if (urls.length > 0) {
      iceServers.push({
        urls: urls.length === 1 ? urls[0] : urls,
        ...(process.env.TURN_USERNAME?.trim() ? { username: process.env.TURN_USERNAME.trim() } : {}),
        ...(process.env.TURN_CREDENTIAL?.trim() ? { credential: process.env.TURN_CREDENTIAL.trim() } : {}),
      });
    }
  }
  return { iceServers };
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, '').trim();
  }
  if (typeof req.query.token === 'string' && req.query.token.trim().length > 0) {
    return req.query.token.trim();
  }
  return null;
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const rawToken = extractBearerToken(req);
    if (!rawToken) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const payload = verifyAuthToken(rawToken);
    if (!payload) {
      res.status(401).json({ error: 'Invalid or expired session token' });
      return;
    }
    const user = await verifyActiveSession(payload.userId, payload.sessionToken);
    if (!user) {
      res.status(401).json({ error: 'Session invalidated because you signed in elsewhere', code: 'SESSION_INVALIDATED' });
      return;
    }
    req.authUser = user;
    req.sessionToken = payload.sessionToken;
    next();
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Auth verification failed' });
  }
}

function requireRole(...roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser || !roles.includes(req.authUser.role)) {
      res.status(403).json({ error: 'Insufficient permissions for this action' });
      return;
    }
    next();
  };
}

export function createExpressApp(hooks: RealtimeHooks = {}): Express {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '50mb' }));
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    next();
  });

  const broadcastToUser = hooks.broadcastToUser || (() => {});
  const broadcastToRoles = hooks.broadcastToRoles || (() => {});
  const invalidateOlderSessions = hooks.invalidateOlderSessions || (() => {});
  const wsSupported = Boolean(hooks.broadcastToUser);

  // --- Auth & Bootstrap Routes ---

  app.get('/api/auth/bootstrap-status', async (_req: Request, res: Response) => {
    try {
      const status = await getBootstrapStatus();
      res.json({
        ...status,
        driveMode: isAppsScriptConfigured() ? 'apps_script' : 'local',
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Status check failed' });
    }
  });

  app.post('/api/auth/claim-admin', async (req: Request, res: Response) => {
    try {
      const { fullName, email, password } = req.body as {
        fullName?: string;
        email?: string;
        password?: string;
      };
      if (!fullName?.trim() || !email?.trim() || !password || password.length < 8) {
        res.status(400).json({ error: 'Full name, valid email, and password (min 8 chars) are required' });
        return;
      }

      const { user, sessionToken, sessionUpdatedAt, supabaseSession } = await claimInitialAdmin({
        fullName,
        email,
        password,
      });
      const token = signAuthToken({ userId: user.id, role: user.role, sessionToken });
      res.json({
        token,
        sessionToken,
        sessionUpdatedAt,
        user,
        backendMode: isSupabaseConfigured() ? 'supabase' : 'local',
        driveMode: isAppsScriptConfigured() ? 'apps_script' : 'local',
        wsSupported,
        rtcConfig: getPublicRtcConfig(),
        supabasePublic: getSupabasePublicConfig(),
        supabaseSession: supabaseSession ?? null,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Admin setup failed' });
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      const { identifier, password } = req.body as { identifier?: string; password?: string };
      if (!identifier?.trim() || !password) {
        res.status(400).json({ error: 'Email or Candidate/Staff ID and password are required' });
        return;
      }

      const { user, sessionToken, sessionUpdatedAt, supabaseSession } = await authenticateUser(identifier, password);
      invalidateOlderSessions(user.id, sessionToken);

      const token = signAuthToken({ userId: user.id, role: user.role, sessionToken });
      res.json({
        token,
        sessionToken,
        sessionUpdatedAt,
        user,
        backendMode: isSupabaseConfigured() ? 'supabase' : 'local',
        driveMode: isAppsScriptConfigured() ? 'apps_script' : 'local',
        wsSupported,
        rtcConfig: getPublicRtcConfig(),
        supabasePublic: getSupabasePublicConfig(),
        supabaseSession: supabaseSession ?? null,
      });
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Authentication failed' });
    }
  });

  app.post('/api/auth/logout', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await clearSessionToken(req.authUser!.id);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Logout failed' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.json({
      user: req.authUser,
      sessionToken: req.sessionToken,
      backendMode: isSupabaseConfigured() ? 'supabase' : 'local',
      driveMode: isAppsScriptConfigured() ? 'apps_script' : 'local',
      wsSupported,
      rtcConfig: getPublicRtcConfig(),
      supabasePublic: getSupabasePublicConfig(),
    });
  });

  // --- Admin Routes ---

  app.get('/api/admin/stats', requireAuth, requireRole('admin'), async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const stats = await getAdminStats();
      res.json(stats);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load stats' });
    }
  });

  app.get('/api/institutions', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const list = await listInstitutions();
      res.json(list);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load institutions' });
    }
  });

  app.get('/api/institutions/my-branding', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      if (!user.institution_id) {
        res.json({ upToDate: true, branding_updated_at: null, institution: null });
        return;
      }
      const since = typeof req.query.since === 'string' ? req.query.since.trim() : '';
      const branding = await getInstitutionBrandingById(user.institution_id);
      if (!branding) {
        res.json({ upToDate: true, branding_updated_at: null, institution: null });
        return;
      }
      if (since && branding.branding_updated_at && since === branding.branding_updated_at) {
        res.json({ upToDate: true, branding_updated_at: branding.branding_updated_at });
        return;
      }
      res.json({
        upToDate: false,
        branding_updated_at: branding.branding_updated_at,
        institution: branding,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load institution branding' });
    }
  });

  app.get('/api/branding/asset/:fileId', async (req: Request, res: Response) => {
    try {
      const fileId = String(req.params.fileId);
      const allowed = await isRegisteredBrandingAsset(fileId);
      if (!allowed) {
        res.status(404).json({ error: 'Asset not found' });
        return;
      }
      const file = await getFileBase64FromDrive(fileId);
      const buf = Buffer.from(file.base64Data, 'base64');
      res.setHeader('Content-Type', file.mimeType || 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(buf);
    } catch {
      res.status(404).json({ error: 'Asset not found' });
    }
  });

  app.post('/api/institutions', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const {
        id,
        name,
        logo_file_id,
        logo_url,
        favicon_url,
        primary_color,
        secondary_color,
        accent_color,
        tagline,
        details,
      } = req.body as {
        id?: string;
        name?: string;
        logo_file_id?: string | null;
        logo_url?: string | null;
        favicon_url?: string | null;
        primary_color?: string | null;
        secondary_color?: string | null;
        accent_color?: string | null;
        tagline?: string | null;
        details?: InstitutionDetails;
      };
      if (!name?.trim()) {
        res.status(400).json({ error: 'Institution name is required' });
        return;
      }
      const inst = await upsertInstitution({
        id,
        name,
        logo_file_id,
        logo_url,
        favicon_url,
        primary_color,
        secondary_color,
        accent_color,
        tagline,
        details,
      });
      res.json(inst);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save institution' });
    }
  });

  app.get('/api/users', requireAuth, requireRole('admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const role = typeof req.query.role === 'string' ? (req.query.role as UserRole) : undefined;
      const className = typeof req.query.class_name === 'string' ? req.query.class_name : undefined;
      const institutionId =
        req.authUser!.role === 'admin'
          ? typeof req.query.institution_id === 'string' && req.query.institution_id.length > 0
            ? req.query.institution_id
            : undefined
          : req.authUser!.institution_id || undefined;
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 200;
      const offset = typeof req.query.offset === 'string' ? Number(req.query.offset) : 0;

      const users = await listUsers({
        institution_id: institutionId,
        role,
        class_name: className,
        limit,
        offset,
      });
      res.json(users);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load users' });
    }
  });

  app.post('/api/users', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { role, full_name, email, password, institution_id, candidate_or_staff_id, class_name, subjects, batch_year } =
        req.body as {
          role?: 'teacher' | 'student';
          full_name?: string;
          email?: string;
          password?: string;
          institution_id?: string;
          candidate_or_staff_id?: string;
          class_name?: string;
          subjects?: string[];
          batch_year?: number;
        };

      if (!role || !['teacher', 'student'].includes(role)) {
        res.status(400).json({ error: 'Role must be teacher or student' });
        return;
      }
      if (!full_name?.trim() || !email?.trim() || !password || password.length < 6 || !institution_id || !candidate_or_staff_id?.trim()) {
        res.status(400).json({ error: 'Full name, email, password (min 6 chars), institution, and staff/candidate ID are required' });
        return;
      }

      const created = await createUserAccount({
        role,
        full_name,
        email,
        password,
        institution_id,
        candidate_or_staff_id,
        class_name: class_name || null,
        subjects: Array.isArray(subjects) ? subjects : [],
        batch_year: batch_year ? Number(batch_year) : null,
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create user' });
    }
  });

  app.patch('/api/users/:id', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = String(req.params.id);
      const updated = await updateUserAccount(userId, req.body);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update user' });
    }
  });

  // --- Student Groups ---

  app.get('/api/student-groups', requireAuth, requireRole('admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const instId = req.authUser!.role === 'admin' ? null : req.authUser!.institution_id;
      const groups = await listStudentGroups(instId);
      res.json(groups);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load groups' });
    }
  });

  app.post('/api/student-groups', requireAuth, requireRole('admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { group_name, student_ids, institution_id } = req.body as {
        group_name?: string;
        student_ids?: string[];
        institution_id?: string | null;
      };
      if (!group_name?.trim() || !Array.isArray(student_ids) || student_ids.length === 0) {
        res.status(400).json({ error: 'Group name and at least one student are required' });
        return;
      }
      const group = await createStudentGroup({
        institution_id: institution_id ?? req.authUser!.institution_id,
        created_by: req.authUser!.id,
        group_name,
        student_ids,
      });
      res.status(201).json(group);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create group' });
    }
  });

  // --- Exams ---

  app.get('/api/exams', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
      const offset = typeof req.query.offset === 'string' ? Number(req.query.offset) : 0;

      if (user.role === 'student') {
        const exams = await listExams({ student_id: user.id, limit, offset });
        const now = Date.now();
        const sanitized = exams.map((ex) => {
          const startsAt = Date.parse(ex.start_time);
          const endsAt = Date.parse(ex.end_time);
          const canAccessQp = now >= startsAt && now <= endsAt;
          return {
            ...ex,
            qp_drive_file_id: canAccessQp ? ex.qp_drive_file_id : null,
          };
        });
        res.json(sanitized);
        return;
      }

      if (user.role === 'teacher') {
        const exams = await listExams({ institution_id: user.institution_id, limit, offset });
        res.json(exams);
        return;
      }

      const exams = await listExams({ limit, offset });
      res.json(exams);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load exams' });
    }
  });

  app.post('/api/exams', requireAuth, requireRole('admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const body = req.body as {
        id?: string;
        exam_code?: string;
        institution_id?: string | null;
        exam_name?: string;
        exam_date?: string;
        start_time?: string;
        end_time?: string;
        submission_window_mins?: number;
        qp_drive_file_id?: string | null;
        qp_structure?: QPQuestionPart[];
        examiner_id?: string;
        assigned_student_ids?: string[];
      };

      if (!body.exam_code?.trim() || !body.exam_name?.trim() || !body.exam_date || !body.start_time || !body.end_time) {
        res.status(400).json({ error: 'Exam ID, name, date, start time, and end time are required' });
        return;
      }

      const exam = await createOrUpdateExam({
        id: body.id,
        exam_code: body.exam_code,
        institution_id: body.institution_id ?? user.institution_id,
        exam_name: body.exam_name,
        exam_date: body.exam_date,
        start_time: body.start_time,
        end_time: body.end_time,
        submission_window_mins: Number(body.submission_window_mins ?? 5),
        qp_drive_file_id: body.qp_drive_file_id ?? null,
        qp_structure: Array.isArray(body.qp_structure) ? body.qp_structure : [],
        examiner_id: body.examiner_id || user.id,
        assigned_student_ids: Array.isArray(body.assigned_student_ids) ? body.assigned_student_ids : [],
      });

      res.json(exam);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save exam' });
    }
  });

  app.post('/api/exams/:id/return-all', requireAuth, requireRole('admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const exam = await markExamResultsReturned(examId);
      for (const sid of exam.assigned_student_ids) {
        broadcastToUser(sid, { type: 'exam:results_returned', examId });
      }
      res.json(exam);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to return results' });
    }
  });

  app.get('/api/exams/:id/submissions', requireAuth, requireRole('admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const submissions = await listSubmissionsForExam(String(req.params.id));
      res.json(submissions);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load submissions' });
    }
  });

  app.get('/api/student/submissions', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const studentId = req.authUser!.id;
      const [subs, exams] = await Promise.all([
        listStudentSubmissions(studentId),
        listExams({ student_id: studentId }),
      ]);

      const examMap = new Map(exams.map((e) => [e.id, e]));
      const sanitized = subs.map((s) => {
        const ex = examMap.get(s.exam_id);
        const returned = Boolean(ex?.results_returned);
        if (returned) return s;
        return {
          ...s,
          checked_sheet_file_id: null,
          question_marks: {},
          total_marks: null,
        };
      });

      res.json(sanitized);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load student submissions' });
    }
  });

  app.post('/api/exams/:id/proctor-events', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const studentId = req.authUser!.id;
      const exam = await getExamById(examId);
      if (!exam || !exam.assigned_student_ids.includes(studentId)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }

      const { events, status } = req.body as {
        events?: ProctorLogEvent[];
        status?: SubmissionStatus;
      };

      const updated = await appendProctorEvents(examId, studentId, Array.isArray(events) ? events : [], status);
      broadcastToRoles(
        ['teacher', 'admin'],
        {
          type: 'proctor:update',
          examId,
          studentId,
          submission: updated,
        },
        examId,
      );
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to log proctoring event' });
    }
  });

  // --- Serverless-Safe WebRTC Signaling Relay ---

  app.post('/api/exams/:examId/webrtc-signals', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.examId);
      const user = req.authUser!;
      const exam = await getExamById(examId);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }

      const body = req.body as {
        studentId?: string;
        targetUserId?: string | null;
        signalType?: string;
        signal?: Record<string, unknown>;
      };

      const signalType = body.signalType;
      if (signalType !== 'webrtc:signal' && signalType !== 'webrtc:student_ready') {
        res.status(400).json({ error: 'Invalid signalType' });
        return;
      }

      let studentId: string;
      if (user.role === 'student') {
        if (!exam.assigned_student_ids.includes(user.id)) {
          res.status(403).json({ error: 'Not assigned to this exam' });
          return;
        }
        studentId = user.id;
      } else {
        if (user.role === 'teacher' && exam.institution_id && user.institution_id && exam.institution_id !== user.institution_id) {
          res.status(403).json({ error: 'Exam belongs to another institution' });
          return;
        }
        if (!body.studentId || !exam.assigned_student_ids.includes(body.studentId)) {
          res.status(403).json({ error: 'Student is not assigned to this exam' });
          return;
        }
        studentId = body.studentId;
      }

      const targetUserId =
        signalType === 'webrtc:student_ready'
          ? null
          : typeof body.targetUserId === 'string' && body.targetUserId.trim().length > 0
            ? body.targetUserId.trim()
            : null;

      if (signalType === 'webrtc:signal' && !targetUserId) {
        res.status(400).json({ error: 'targetUserId is required for webrtc:signal' });
        return;
      }

      const signalPayload = body.signal && typeof body.signal === 'object' ? body.signal : {};
      const saved = await pushWebRtcSignal({
        examId,
        studentId,
        fromUserId: user.id,
        targetUserId,
        signalType,
        payload: signalPayload,
      });

      if (wsSupported) {
        if (signalType === 'webrtc:student_ready') {
          broadcastToRoles(
            ['teacher', 'admin'],
            {
              type: 'webrtc:student_ready',
              _sigId: saved.id,
              examId,
              studentId,
              fromUserId: user.id,
              fromRole: user.role,
              capabilities: signalPayload.capabilities,
            },
            examId,
          );
        } else if (targetUserId) {
          broadcastToUser(targetUserId, {
            type: 'webrtc:signal',
            _sigId: saved.id,
            examId,
            studentId,
            fromUserId: user.id,
            fromRole: user.role,
            signal: signalPayload,
          });
        }
      }

      res.json({ id: saved.id, ts: saved.ts });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to relay WebRTC signal' });
    }
  });

  app.get('/api/exams/:examId/webrtc-signals', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.examId);
      const user = req.authUser!;
      const exam = await getExamById(examId);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }

      let studentId: string | undefined;
      if (user.role === 'student') {
        if (!exam.assigned_student_ids.includes(user.id)) {
          res.status(403).json({ error: 'Not assigned to this exam' });
          return;
        }
        studentId = user.id;
      } else {
        if (user.role === 'teacher' && exam.institution_id && user.institution_id && exam.institution_id !== user.institution_id) {
          res.status(403).json({ error: 'Exam belongs to another institution' });
          return;
        }
        if (typeof req.query.student_id === 'string' && req.query.student_id.trim().length > 0) {
          studentId = req.query.student_id.trim();
          if (!exam.assigned_student_ids.includes(studentId)) {
            res.status(403).json({ error: 'Student is not assigned to this exam' });
            return;
          }
        }
      }

      const sinceRaw = Number(req.query.since || 0);
      const sinceMs = Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : 0;
      const signals = await pollWebRtcSignals({
        examId,
        receiverUserId: user.id,
        receiverRole: user.role,
        studentId,
        sinceMs,
      });

      res.json({
        serverTime: Date.now(),
        signals,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to poll WebRTC signals' });
    }
  });

  // --- Real-Time Proctoring Warnings ---

  app.get('/api/exams/:examId/warnings', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.examId);
      const user = req.authUser!;
      const exam = await getExamById(examId);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }

      let studentId: string | undefined;
      if (user.role === 'student') {
        if (!exam.assigned_student_ids.includes(user.id)) {
          res.status(403).json({ error: 'Not assigned to this exam' });
          return;
        }
        studentId = user.id;
      } else {
        if (user.role === 'teacher' && exam.institution_id && user.institution_id && exam.institution_id !== user.institution_id) {
          res.status(403).json({ error: 'Exam belongs to another institution' });
          return;
        }
        if (typeof req.query.student_id === 'string' && req.query.student_id.trim()) {
          studentId = req.query.student_id.trim();
        }
      }

      const warnings = await listProctorWarnings(examId, studentId);
      res.json(warnings);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load warnings' });
    }
  });

  app.post('/api/exams/:examId/warnings', requireAuth, requireRole('admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.examId);
      const user = req.authUser!;
      const exam = await getExamById(examId);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (user.role === 'teacher' && exam.institution_id && user.institution_id && exam.institution_id !== user.institution_id) {
        res.status(403).json({ error: 'Exam belongs to another institution' });
        return;
      }

      const { student_id, message, severity } = req.body as {
        student_id?: string;
        message?: string;
        severity?: ProctorWarningSeverity;
      };

      if (!student_id || !exam.assigned_student_ids.includes(student_id)) {
        res.status(400).json({ error: 'Valid assigned student_id is required' });
        return;
      }
      const cleanMessage = message?.trim() || '';
      if (!cleanMessage || cleanMessage.length > 500) {
        res.status(400).json({ error: 'Warning message must be between 1 and 500 characters' });
        return;
      }
      const cleanSeverity: ProctorWarningSeverity = severity === 'strict' ? 'strict' : 'info';

      const warning = await createProctorWarning({
        examId,
        studentId: student_id,
        teacherId: user.id,
        teacherName: user.full_name,
        message: cleanMessage,
        severity: cleanSeverity,
      });

      broadcastToUser(student_id, { type: 'proctor:warning', examId, studentId: student_id, warning });
      broadcastToRoles(['teacher', 'admin'], { type: 'proctor:warning', examId, studentId: student_id, warning }, examId);
      res.status(201).json(warning);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to send warning' });
    }
  });

  app.post(
    '/api/exams/:examId/warnings/:warningId/acknowledge',
    requireAuth,
    requireRole('student'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const examId = String(req.params.examId);
        const warningId = String(req.params.warningId);
        const studentId = req.authUser!.id;
        const exam = await getExamById(examId);
        if (!exam || !exam.assigned_student_ids.includes(studentId)) {
          res.status(403).json({ error: 'Not assigned to this exam' });
          return;
        }

        const warning = await acknowledgeProctorWarning({ examId, studentId, warningId });
        if (!warning) {
          res.status(404).json({ error: 'Warning not found' });
          return;
        }

        broadcastToRoles(['teacher', 'admin'], { type: 'proctor:warning_ack', examId, studentId, warning }, examId);
        res.json({ warning });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to acknowledge warning' });
      }
    },
  );

  app.post('/api/exams/:id/submit', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const studentId = req.authUser!.id;
      const exam = await getExamById(examId);
      if (!exam || !exam.assigned_student_ids.includes(studentId)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }

      const now = Date.now();
      const startMs = Date.parse(exam.start_time);
      const closeMs = Date.parse(exam.end_time) + (exam.submission_window_mins || 5) * 60_000;
      if (now < startMs) {
        res.status(403).json({ error: 'Exam has not started yet' });
        return;
      }
      if (now > closeMs) {
        res.status(403).json({ error: 'Submission window has closed; exam marked Unattempted' });
        return;
      }

      const { answer_sheet_file_id } = req.body as { answer_sheet_file_id?: string };
      if (!answer_sheet_file_id?.trim()) {
        res.status(400).json({ error: 'Answer sheet file ID is required' });
        return;
      }

      const sub = await saveStudentAnswerSubmission(examId, studentId, answer_sheet_file_id.trim());
      broadcastToRoles(['teacher', 'admin'], { type: 'submission:updated', examId, studentId, submission: sub }, examId);
      res.json(sub);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to submit answer sheet' });
    }
  });

  app.post('/api/exams/:id/evaluate', requireAuth, requireRole('admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const { student_id, checked_sheet_file_id, question_marks, question_remarks, total_marks } = req.body as {
        student_id?: string;
        checked_sheet_file_id?: string;
        question_marks?: Record<string, number>;
        question_remarks?: Record<string, string>;
        total_marks?: number;
      };

      if (!student_id || !checked_sheet_file_id || total_marks === undefined) {
        res.status(400).json({ error: 'Student ID, checked sheet file ID, and total marks are required' });
        return;
      }

      const saved = await saveCheckedEvaluation({
        examId,
        studentId: student_id,
        checkedSheetFileId: checked_sheet_file_id,
        questionMarks: question_marks ?? {},
        questionRemarks: question_remarks ?? {},
        evaluatorName: req.authUser!.full_name,
        totalMarks: Number(total_marks),
      });

      broadcastToRoles(['teacher', 'admin'], { type: 'submission:updated', examId, studentId: student_id, submission: saved }, examId);
      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save evaluation' });
    }
  });

  // --- Doubts Chat ---

  app.get('/api/exams/:id/doubts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const exam = await getExamById(examId);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (user.role === 'student' && !exam.assigned_student_ids.includes(user.id)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }
      if (user.role === 'teacher' && exam.institution_id && user.institution_id && exam.institution_id !== user.institution_id) {
        res.status(403).json({ error: 'Exam belongs to another institution' });
        return;
      }
      const studentId = user.role === 'student' ? user.id : typeof req.query.student_id === 'string' ? req.query.student_id : undefined;
      const list = await listDoubts(examId, studentId);
      res.json(list);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load doubts' });
    }
  });

  app.post('/api/exams/:id/doubts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const exam = await getExamById(examId);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (user.role === 'student' && !exam.assigned_student_ids.includes(user.id)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }
      if (user.role === 'teacher' && exam.institution_id && user.institution_id && exam.institution_id !== user.institution_id) {
        res.status(403).json({ error: 'Exam belongs to another institution' });
        return;
      }

      const { student_id, message_type, content, file_id, file_name, mime_type, file_size, file_url } = req.body as {
        student_id?: string;
        message_type?: DoubtMessageType;
        content?: string;
        file_id?: string | null;
        file_name?: string | null;
        mime_type?: string | null;
        file_size?: number | null;
        file_url?: string | null;
      };

      const targetStudentId = user.role === 'student' ? user.id : student_id;
      const validTypes: DoubtMessageType[] = ['text', 'audio', 'screen_recording', 'image', 'file'];
      if (!targetStudentId || !message_type || !validTypes.includes(message_type)) {
        res.status(400).json({ error: 'Valid student ID and message type are required' });
        return;
      }
      if ((message_type === 'image' || message_type === 'file') && !file_id) {
        res.status(400).json({ error: 'Uploaded file ID is required for image/file attachments' });
        return;
      }
      if (file_size !== undefined && file_size !== null && Number(file_size) > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'Attachment size must not exceed 10 MB' });
        return;
      }
      const cleanContent = (content || '').trim() || (file_name ? String(file_name) : '');
      if (!cleanContent) {
        res.status(400).json({ error: 'Message content is required' });
        return;
      }

      const msg = await createDoubtMessage({
        exam_id: examId,
        student_id: targetStudentId,
        sender_id: user.id,
        sender_name: user.full_name,
        sender_role: user.role,
        message_type,
        content: cleanContent,
        file_id: file_id ?? null,
        file_name: file_name ?? null,
        mime_type: mime_type ?? null,
        file_size: typeof file_size === 'number' ? file_size : null,
        file_url: file_url ?? null,
      });

      broadcastToUser(targetStudentId, { type: 'doubt:new', message: msg });
      broadcastToRoles(['teacher', 'admin'], { type: 'doubt:new', message: msg }, examId);
      res.status(201).json(msg);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to send doubt' });
    }
  });

  // --- File CRUD Routes (Apps Script / Drive Proxy) ---

  app.post('/api/files/upload', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { fileName, mimeType, base64Data, folderPath } = req.body as {
        fileName?: string;
        mimeType?: string;
        base64Data?: string;
        folderPath?: string;
      };
      if (!fileName || !base64Data) {
        res.status(400).json({ error: 'fileName and base64Data are required' });
        return;
      }
      const result = await uploadFileToDrive({
        fileName,
        mimeType: mimeType || 'application/octet-stream',
        base64Data,
        folderPath: folderPath || 'misc',
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'File upload failed' });
    }
  });

  app.post('/api/files/update', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { fileId, base64Data, fileName, mimeType } = req.body as {
        fileId?: string;
        base64Data?: string;
        fileName?: string;
        mimeType?: string;
      };
      if (!fileId || !base64Data) {
        res.status(400).json({ error: 'fileId and base64Data are required' });
        return;
      }
      const result = await updateFileInDrive({ fileId, base64Data, fileName, mimeType });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'File update failed' });
    }
  });

  app.delete('/api/files/:fileId', requireAuth, requireRole('admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await deleteFileFromDrive(String(req.params.fileId));
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'File deletion failed' });
    }
  });

  app.get('/api/files/:fileId/base64', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const file = await getFileBase64FromDrive(String(req.params.fileId));
      res.json(file);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'File not found' });
    }
  });

  app.get('/api/files/:fileId/raw', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const file = await getFileBase64FromDrive(String(req.params.fileId));
      const buf = Buffer.from(file.base64Data, 'base64');
      res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', `attachment; filename="${file.fileName.replace(/"/g, '')}"`);
      }
      res.send(buf);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'File not found' });
    }
  });

  return app;
}
