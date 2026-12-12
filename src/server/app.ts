import 'dotenv/config';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { signAuthToken, verifyAuthToken } from './auth.ts';
import {
  acknowledgeProctorWarning,
  appendProctorEvents,
  authenticateUser,
  bulkCreateUsers,
  bulkReassignUsers,
  claimInitialAdmin,
  clearSessionToken,
  createDoubtMessage,
  createOrUpdateExam,
  createProctorWarning,
  createStudentGroup,
  createUserAccount,
  deleteExamWithCascade,
  deleteInstitutionClass,
  deleteInstitutionSubject,
  deleteInstitutionWithCascade,
  deleteUsersBulk,
  executeBatchPromotion,
  getAdminStats,
  getBootstrapStatus,
  getExamById,
  getExamDeletePreview,
  getInstitutionBrandingById,
  getInstitutionRegistry,
  getStudentExamAssignment,
  getTeacherExamAccess,
  isRegisteredBrandingAsset,
  isStudentAllowedDriveFile,
  isSupabaseConfigured,
  listBatchPromotionLogs,
  listDoubts,
  listExams,
  listInstitutions,
  listInstitutionsWithCounts,
  listProctorRecordingsForStudent,
  listProctorWarnings,
  listStudentGroups,
  listStudentSubmissions,
  listSubmissionsForExam,
  listUsers,
  markExamGroupResultsReturned,
  markExamResultsReturned,
  pollWebRtcSignals,
  previewBatchPromotion,
  pushWebRtcSignal,
  reshuffleExamQuestionSets,
  saveCheckedEvaluation,
  saveProctorRecordingChunk,
  saveStudentAnswerSubmission,
  setClassSubjectMapping,
  setLateSubmissionOverride,
  startStudentExamAttempt,
  updateUserAccount,
  upsertInstitution,
  upsertInstitutionClass,
  upsertInstitutionSubject,
  verifyActiveSession,
} from './db.ts';
import {
  deleteFileFromDrive,
  getFileBase64FromDrive,
  isAppsScriptConfigured,
  updateFileInDrive,
  uploadFileToDrive,
  uploadProctorChunk,
} from './storage.ts';
import { resolveStudentExamWindow } from '../lib/examTiming.ts';
import {
  attachCbtEvaluatedPdf,
  getCbtBlueprint,
  getCbtReviewForStudent,
  getOrInitializeStudentCbtSession,
  listCbtBankQuestions,
  removeQuestionFromBank,
  saveCbtBlueprint,
  saveCbtReviewGrades,
  saveStudentCbtResponse,
  submitAndAutoGradeCbtExam,
  type SaveCbtSectionInput,
} from './cbt.ts';
import type {
  AcademicStatus,
  BulkImportUserRowInput,
  CbtStudentResponsePayload,
  ClientPlatform,
  CutoffPolicy,
  DoubtMessageType,
  ExamMode,
  ExamStatus,
  InstitutionDetails,
  ProctorLogEvent,
  ProctorMode,
  ProctorWarningSeverity,
  QPQuestionPart,
  QPStructureMode,
  ScheduleMode,
  SubmissionStatus,
  TeacherClassAssignment,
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

function getScopedInstitutionId(user: UserProfile, requested?: string | null): string | null {
  if (user.role === 'admin') {
    return requested && requested.trim() ? requested.trim() : null;
  }
  return user.institution_id || null;
}

function rejectAlumniStudent(user: UserProfile, res: Response): boolean {
  if (user.role === 'student' && user.academic_status === 'alumni') {
    res.status(403).json({
      error: 'Alumni accounts have read-only archive access to past exam scripts and results',
      code: 'ALUMNI_READ_ONLY',
    });
    return true;
  }
  return false;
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

  app.get('/api/admin/stats', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const scopedInst = req.authUser!.role === 'institution_admin' ? req.authUser!.institution_id : null;
      const stats = await getAdminStats(scopedInst);
      res.json(stats);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load stats' });
    }
  });

  app.get('/api/institutions', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const includeCounts = req.query.include_counts === '1' || req.query.include_counts === 'true';
      if (includeCounts && (user.role === 'admin' || user.role === 'institution_admin')) {
        const scopedInst = user.role === 'institution_admin' ? user.institution_id : null;
        const list = await listInstitutionsWithCounts(scopedInst);
        res.json(list);
        return;
      }
      const list = await listInstitutions();
      if (user.role === 'institution_admin' && user.institution_id) {
        res.json(list.filter((i) => i.id === user.institution_id));
        return;
      }
      res.json(list);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load institutions' });
    }
  });

  app.delete('/api/institutions/:id', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const institutionId = String(req.params.id);
      if (!institutionId) {
        res.status(400).json({ error: 'Institution ID is required' });
        return;
      }
      const result = await deleteInstitutionWithCascade(institutionId);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete institution' });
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

  app.post('/api/institutions', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const user = req.authUser!;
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
      if (user.role === 'institution_admin') {
        if (!id || !user.institution_id || id !== user.institution_id) {
          res.status(403).json({ error: 'Institution administrators can only update branding for their assigned institution' });
          return;
        }
      }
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

  app.get('/api/users', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const role = typeof req.query.role === 'string' ? (req.query.role as UserRole) : undefined;
      const className = typeof req.query.class_name === 'string' ? req.query.class_name : undefined;
      const academicStatusRaw = typeof req.query.academic_status === 'string' ? req.query.academic_status : undefined;
      const academicStatus: AcademicStatus | undefined =
        academicStatusRaw === 'active' || academicStatusRaw === 'alumni' || academicStatusRaw === 'suspended'
          ? academicStatusRaw
          : undefined;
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
        academic_status: academicStatus,
        limit,
        offset,
      });
      res.json(users);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load users' });
    }
  });

  app.post('/api/users', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const {
        role,
        full_name,
        email,
        password,
        institution_id,
        candidate_or_staff_id,
        class_id,
        class_name,
        subjects,
        batch_year,
        academic_status,
        class_assignments,
      } = req.body as {
        role?: 'institution_admin' | 'teacher' | 'student';
        full_name?: string;
        email?: string;
        password?: string;
        institution_id?: string;
        candidate_or_staff_id?: string;
        class_id?: string | null;
        class_name?: string;
        subjects?: string[];
        batch_year?: number;
        academic_status?: AcademicStatus;
        class_assignments?: TeacherClassAssignment[];
      };

      const allowedRoles = actor.role === 'admin' ? ['institution_admin', 'teacher', 'student'] : ['teacher', 'student'];
      if (!role || !allowedRoles.includes(role)) {
        res.status(400).json({
          error:
            actor.role === 'admin'
              ? 'Role must be institution_admin, teacher, or student'
              : 'Institution administrators can only create teacher or student accounts',
        });
        return;
      }

      const targetInstitutionId =
        actor.role === 'institution_admin' ? actor.institution_id || '' : institution_id || '';

      if (!full_name?.trim() || !email?.trim() || !password || password.length < 6 || !targetInstitutionId || !candidate_or_staff_id?.trim()) {
        res.status(400).json({ error: 'Full name, email, password (min 6 chars), institution, and staff/candidate ID are required' });
        return;
      }

      const created = await createUserAccount({
        role,
        full_name,
        email,
        password,
        institution_id: targetInstitutionId,
        candidate_or_staff_id,
        class_id: class_id || null,
        class_name: class_name || null,
        subjects: Array.isArray(subjects) ? subjects : [],
        batch_year: batch_year ? Number(batch_year) : null,
        academic_status:
          academic_status === 'alumni' || academic_status === 'suspended' ? academic_status : 'active',
        class_assignments: Array.isArray(class_assignments) ? class_assignments : undefined,
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create user' });
    }
  });

  app.patch('/api/users/:id', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const userId = String(req.params.id);
      const body = (req.body || {}) as Record<string, unknown>;
      if (
        body.role !== undefined &&
        body.role !== 'teacher' &&
        body.role !== 'student' &&
        !(actor.role === 'admin' && body.role === 'institution_admin')
      ) {
        res.status(400).json({ error: 'Invalid role selection for your account level' });
        return;
      }
      if (body.password !== undefined && String(body.password).trim().length > 0 && String(body.password).trim().length < 6) {
        res.status(400).json({ error: 'New password must be at least 6 characters' });
        return;
      }
      const institutionScopeId = actor.role === 'institution_admin' ? actor.institution_id || '__none__' : null;
      const updated = await updateUserAccount(
        userId,
        body as Parameters<typeof updateUserAccount>[1],
        institutionScopeId,
      );
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update user' });
    }
  });

  app.post('/api/admin/users/bulk', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const { institution_id, rows, default_password } = (req.body || {}) as {
        institution_id?: string;
        rows?: BulkImportUserRowInput[];
        default_password?: string;
      };
      const targetInstId = actor.role === 'institution_admin' ? actor.institution_id || '' : institution_id?.trim() || '';
      if (!targetInstId) {
        res.status(400).json({ error: 'Target institution_id is required' });
        return;
      }
      if (!Array.isArray(rows) || rows.length === 0) {
        res.status(400).json({ error: 'At least one user row is required' });
        return;
      }
      if (rows.length > 500) {
        res.status(400).json({ error: 'Maximum 500 rows can be imported per batch' });
        return;
      }
      const summary = await bulkCreateUsers({
        institutionId: targetInstId,
        rows,
        defaultPassword: default_password?.trim() || undefined,
      });
      res.json(summary);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Bulk CSV import failed' });
    }
  });

  app.post('/api/users/bulk-delete', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const { user_ids } = (req.body || {}) as { user_ids?: string[] };
      if (!Array.isArray(user_ids) || user_ids.length === 0) {
        res.status(400).json({ error: 'Select at least one user to delete' });
        return;
      }
      const safeIds = user_ids.map(String).filter((id) => id !== actor.id);
      const institutionScopeId = actor.role === 'institution_admin' ? actor.institution_id || '__none__' : null;
      const result = await deleteUsersBulk(safeIds, institutionScopeId);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Bulk user deletion failed' });
    }
  });

  app.post('/api/users/bulk-reassign', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const { user_ids, class_id, class_name, batch_year, academic_status } = (req.body || {}) as {
        user_ids?: string[];
        class_id?: string | null;
        class_name?: string | null;
        batch_year?: number | null;
        academic_status?: AcademicStatus;
      };
      if (!Array.isArray(user_ids) || user_ids.length === 0) {
        res.status(400).json({ error: 'Select at least one user to reassign' });
        return;
      }
      const institutionScopeId = actor.role === 'institution_admin' ? actor.institution_id || '__none__' : null;
      const result = await bulkReassignUsers({
        userIds: user_ids.map(String),
        class_id,
        class_name: class_name ?? null,
        batch_year: batch_year !== undefined && batch_year !== null ? Number(batch_year) : null,
        academic_status,
        institutionScopeId,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Bulk reassignment failed' });
    }
  });

  // --- Structured Class & Subject Registry ---

  app.get('/api/registry', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const requested = typeof req.query.institution_id === 'string' ? req.query.institution_id : null;
      const instId = getScopedInstitutionId(req.authUser!, requested);
      if (!instId) {
        res.json({ classes: [], subjects: [], mappings: [] });
        return;
      }
      const payload = await getInstitutionRegistry(instId);
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load class & subject registry' });
    }
  });

  app.post('/api/registry/classes', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id, institution_id, class_name, sort_order, is_active } = (req.body || {}) as {
        id?: string;
        institution_id?: string;
        class_name?: string;
        sort_order?: number;
        is_active?: boolean;
      };
      const instId = getScopedInstitutionId(req.authUser!, institution_id);
      if (!instId) {
        res.status(400).json({ error: 'Institution ID is required' });
        return;
      }
      const saved = await upsertInstitutionClass({
        id,
        institution_id: instId,
        class_name: class_name || '',
        sort_order,
        is_active,
      });
      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save class' });
    }
  });

  app.delete('/api/registry/classes/:id', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const requested = typeof req.query.institution_id === 'string' ? req.query.institution_id : null;
      const instId = getScopedInstitutionId(req.authUser!, requested);
      if (!instId) {
        res.status(400).json({ error: 'Institution ID is required' });
        return;
      }
      await deleteInstitutionClass(String(req.params.id), instId);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete class' });
    }
  });

  app.post('/api/registry/subjects', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id, institution_id, subject_name, subject_code, is_active } = (req.body || {}) as {
        id?: string;
        institution_id?: string;
        subject_name?: string;
        subject_code?: string | null;
        is_active?: boolean;
      };
      const instId = getScopedInstitutionId(req.authUser!, institution_id);
      if (!instId) {
        res.status(400).json({ error: 'Institution ID is required' });
        return;
      }
      const saved = await upsertInstitutionSubject({
        id,
        institution_id: instId,
        subject_name: subject_name || '',
        subject_code,
        is_active,
      });
      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save subject' });
    }
  });

  app.delete('/api/registry/subjects/:id', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const requested = typeof req.query.institution_id === 'string' ? req.query.institution_id : null;
      const instId = getScopedInstitutionId(req.authUser!, requested);
      if (!instId) {
        res.status(400).json({ error: 'Institution ID is required' });
        return;
      }
      await deleteInstitutionSubject(String(req.params.id), instId);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete subject' });
    }
  });

  app.post('/api/registry/mappings', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { institution_id, class_id, subject_id, linked } = (req.body || {}) as {
        institution_id?: string;
        class_id?: string;
        subject_id?: string;
        linked?: boolean;
      };
      const instId = getScopedInstitutionId(req.authUser!, institution_id);
      if (!instId || !class_id || !subject_id) {
        res.status(400).json({ error: 'institution_id, class_id, and subject_id are required' });
        return;
      }
      const result = await setClassSubjectMapping({
        institution_id: instId,
        class_id,
        subject_id,
        linked: linked !== false,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update class-subject mapping' });
    }
  });

  // --- Academic Batch Promotion & Alumni Archiving ---

  app.get('/api/admin/promotion/preview', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const requestedInst = typeof req.query.institution_id === 'string' ? req.query.institution_id : null;
      const instId = getScopedInstitutionId(req.authUser!, requestedInst);
      const sourceClass = typeof req.query.source_class === 'string' ? req.query.source_class.trim() : '';
      const batchYearRaw = typeof req.query.batch_year === 'string' && req.query.batch_year.trim() ? Number(req.query.batch_year) : null;
      if (!instId || !sourceClass) {
        res.status(400).json({ error: 'institution_id and source_class are required' });
        return;
      }
      const result = await previewBatchPromotion({
        institutionId: instId,
        sourceClassName: sourceClass,
        sourceBatchYear: Number.isFinite(batchYearRaw as number) ? batchYearRaw : null,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to preview promotion cohort' });
    }
  });

  app.post('/api/admin/promotion/execute', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = (req.body || {}) as {
        institution_id?: string;
        source_class_name?: string;
        source_batch_year?: number | null;
        target_class_name?: string | null;
        target_batch_year?: number | null;
        graduate_to_alumni?: boolean;
        hold_back_student_ids?: string[];
        notes?: string;
      };
      const instId = getScopedInstitutionId(req.authUser!, body.institution_id);
      if (!instId || !body.source_class_name?.trim()) {
        res.status(400).json({ error: 'institution_id and source_class_name are required' });
        return;
      }
      const graduate = Boolean(body.graduate_to_alumni);
      if (!graduate && !body.target_class_name?.trim()) {
        res.status(400).json({ error: 'Select a destination class or choose Graduate to Alumni' });
        return;
      }
      const result = await executeBatchPromotion({
        institutionId: instId,
        sourceClassName: body.source_class_name.trim(),
        sourceBatchYear:
          body.source_batch_year !== undefined && body.source_batch_year !== null && Number.isFinite(Number(body.source_batch_year))
            ? Number(body.source_batch_year)
            : null,
        targetClassName: graduate ? null : body.target_class_name?.trim() || null,
        targetBatchYear:
          body.target_batch_year !== undefined && body.target_batch_year !== null && Number.isFinite(Number(body.target_batch_year))
            ? Number(body.target_batch_year)
            : null,
        graduateToAlumni: graduate,
        holdBackStudentIds: Array.isArray(body.hold_back_student_ids) ? body.hold_back_student_ids.map(String) : [],
        promotedById: req.authUser!.id,
        notes: body.notes,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to execute batch promotion' });
    }
  });

  app.get('/api/admin/promotion/logs', requireAuth, requireRole('admin', 'institution_admin'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const requestedInst = typeof req.query.institution_id === 'string' ? req.query.institution_id : null;
      const instId = getScopedInstitutionId(req.authUser!, requestedInst);
      if (!instId) {
        res.json([]);
        return;
      }
      const logs = await listBatchPromotionLogs(instId);
      res.json(logs);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load promotion logs' });
    }
  });

  // --- Student Groups ---

  app.get('/api/student-groups', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const instId = req.authUser!.role === 'admin' ? null : req.authUser!.institution_id;
      const groups = await listStudentGroups(instId);
      res.json(groups);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load groups' });
    }
  });

  app.post('/api/student-groups', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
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
        institution_id: getScopedInstitutionId(req.authUser!, institution_id) ?? req.authUser!.institution_id,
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
        const exams = await listExams({ student_id: user.id, requester: user, limit, offset });
        res.json(exams);
        return;
      }

      if (user.role === 'teacher' || user.role === 'institution_admin') {
        const exams = await listExams({ institution_id: user.institution_id, requester: user, limit, offset });
        res.json(exams);
        return;
      }

      const exams = await listExams({ requester: user, limit, offset });
      res.json(exams);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load exams' });
    }
  });

  app.post('/api/exams', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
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
        status?: ExamStatus;
        schedule_mode?: ScheduleMode;
        available_from?: string | null;
        available_until?: string | null;
        duration_minutes?: number | null;
        cutoff_policy?: CutoffPolicy;
        require_entire_screen?: boolean;
        allow_mobile_exams?: boolean;
        record_proctoring?: boolean;
        qp_drive_file_id?: string | null;
        qp_structure?: QPQuestionPart[];
        qp_structure_mode?: QPStructureMode;
        exam_mode?: ExamMode;
        disable_copy_paste?: boolean;
        class_id?: string | null;
        subject_id?: string | null;
        class_name?: string | null;
        subject_name?: string | null;
        examiner_id?: string;
        multi_examiner_enabled?: boolean;
        assigned_student_ids?: string[];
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
      };

      const scheduleMode: ScheduleMode = body.schedule_mode === 'flexible' ? 'flexible' : 'fixed';
      const status: ExamStatus = body.status === 'draft' ? 'draft' : 'published';
      const startTime = body.start_time || body.available_from || '';
      const endTime = body.end_time || body.available_until || '';

      if (!body.exam_code?.trim() || !body.exam_name?.trim()) {
        res.status(400).json({ error: 'Exam ID and exam name are required' });
        return;
      }
      if (status === 'published' && (!body.exam_date || !startTime || !endTime)) {
        res.status(400).json({ error: 'Exam date, start time, and end time (or flexible availability window) are required' });
        return;
      }

      if (scheduleMode === 'flexible' && status === 'published') {
        const dur = Number(body.duration_minutes || 0);
        if (!Number.isFinite(dur) || dur <= 0) {
          res.status(400).json({ error: 'Allowed test duration (minutes) is required for Flexible Window exams' });
          return;
        }
        if (Date.parse(endTime) <= Date.parse(startTime)) {
          res.status(400).json({ error: 'Available Until must be later than Available From' });
          return;
        }
      }

      if (body.id) {
        const access = await getTeacherExamAccess(body.id, user);
        if (!access.exam) {
          res.status(404).json({ error: 'Exam not found' });
          return;
        }
        if (!access.allowed || !access.isCreatorOrAdmin) {
          res.status(403).json({ error: 'Only the exam creator or admin can modify exam settings' });
          return;
        }
      }

      const fallbackNow = new Date();
      const safeStart = startTime || fallbackNow.toISOString();
      const safeEnd = endTime || new Date(fallbackNow.getTime() + 60 * 60_000).toISOString();
      const safeDate = body.exam_date || safeStart.slice(0, 10);

      const exam = await createOrUpdateExam({
        id: body.id,
        exam_code: body.exam_code,
        institution_id: getScopedInstitutionId(user, body.institution_id) ?? user.institution_id,
        exam_name: body.exam_name,
        exam_date: safeDate,
        start_time: safeStart,
        end_time: safeEnd,
        submission_window_mins: Number(body.submission_window_mins ?? 5),
        status,
        schedule_mode: scheduleMode,
        available_from: scheduleMode === 'flexible' ? body.available_from || safeStart : body.available_from ?? null,
        available_until: scheduleMode === 'flexible' ? body.available_until || safeEnd : body.available_until ?? null,
        duration_minutes:
          body.duration_minutes !== undefined && body.duration_minutes !== null && Number(body.duration_minutes) > 0
            ? Number(body.duration_minutes)
            : null,
        cutoff_policy: body.cutoff_policy === 'full_duration' ? 'full_duration' : 'hard_cutoff',
        require_entire_screen: body.require_entire_screen !== undefined ? Boolean(body.require_entire_screen) : true,
        allow_mobile_exams: body.allow_mobile_exams !== undefined ? Boolean(body.allow_mobile_exams) : true,
        record_proctoring:
          body.record_proctoring !== undefined ? Boolean(body.record_proctoring) : scheduleMode === 'flexible',
        qp_drive_file_id: body.qp_drive_file_id ?? null,
        qp_structure: Array.isArray(body.qp_structure) ? body.qp_structure : [],
        qp_structure_mode: body.qp_structure_mode === 'per_set' ? 'per_set' : 'shared',
        exam_mode: body.exam_mode === 'cbt' ? 'cbt' : 'paper',
        disable_copy_paste: body.disable_copy_paste !== undefined ? Boolean(body.disable_copy_paste) : true,
        class_id: body.class_id ?? null,
        subject_id: body.subject_id ?? null,
        class_name: body.class_name ?? null,
        subject_name: body.subject_name ?? null,
        created_by: user.id,
        examiner_id: body.examiner_id || user.id,
        multi_examiner_enabled: Boolean(body.multi_examiner_enabled),
        assigned_student_ids: Array.isArray(body.assigned_student_ids) ? body.assigned_student_ids : [],
        question_sets: Array.isArray(body.question_sets) ? body.question_sets : undefined,
        groups: Array.isArray(body.groups) ? body.groups : undefined,
      });

      const hydrated = (await getExamById(exam.id, user)) || exam;
      res.json(hydrated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save exam' });
    }
  });

  app.get('/api/exams/:id/delete-preview', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed || !access.isCreatorOrAdmin) {
        res.status(403).json({ error: 'Only the exam creator or administrator can delete this exam' });
        return;
      }
      const preview = await getExamDeletePreview(examId);
      if (!preview) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      res.json(preview);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load exam deletion preview' });
    }
  });

  app.delete('/api/exams/:id', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed || !access.isCreatorOrAdmin) {
        res.status(403).json({ error: 'Only the exam creator or administrator can delete this exam' });
        return;
      }
      const preview = await getExamDeletePreview(examId);
      if (preview && (preview.submissions_count > 0 || preview.is_ongoing)) {
        const confirmCode =
          typeof req.query.confirm_code === 'string'
            ? req.query.confirm_code.trim()
            : typeof (req.body as { confirm_code?: string } | undefined)?.confirm_code === 'string'
              ? String((req.body as { confirm_code?: string }).confirm_code).trim()
              : '';
        if (confirmCode !== preview.exam_code) {
          res.status(400).json({ error: `Enter exact exam code (${preview.exam_code}) to confirm deletion` });
          return;
        }
      }
      const result = await deleteExamWithCascade(examId);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete exam' });
    }
  });

  app.post('/api/exams/:id/reshuffle-sets', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed || !access.isCreatorOrAdmin) {
        res.status(403).json({ error: 'Only the exam creator or admin can reshuffle question paper sets' });
        return;
      }
      const updated = await reshuffleExamQuestionSets(examId);
      res.json((await getExamById(updated.id, user)) || updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to reshuffle sets' });
    }
  });

  app.post('/api/exams/:id/return-all', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed || !access.isCreatorOrAdmin) {
        res.status(403).json({ error: 'Only the exam creator or admin can return all groups' });
        return;
      }
      const exam = await markExamResultsReturned(examId);
      for (const sid of exam.assigned_student_ids) {
        broadcastToUser(sid, { type: 'exam:results_returned', examId });
      }
      res.json((await getExamById(examId, user)) || exam);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to return results' });
    }
  });

  app.post('/api/exams/:id/return-group', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'Not authorized to return results for this exam' });
        return;
      }
      const { group_id } = (req.body || {}) as { group_id?: string };
      let targetGroupIds: string[] = [];
      if (group_id) {
        const isAllowedGroup = access.isCreatorOrAdmin || access.myGroups.some((g) => g.id === group_id);
        if (!isAllowedGroup) {
          res.status(403).json({ error: 'You are not assigned to this examiner group' });
          return;
        }
        targetGroupIds = [group_id];
      } else {
        targetGroupIds = access.myGroups.map((g) => g.id);
      }
      if (targetGroupIds.length === 0) {
        res.status(400).json({ error: 'No examiner group specified to return' });
        return;
      }

      const { exam, returnedStudentIds } = await markExamGroupResultsReturned(examId, targetGroupIds);
      for (const sid of returnedStudentIds) {
        broadcastToUser(sid, { type: 'exam:results_returned', examId, groupIds: targetGroupIds });
      }
      res.json({
        exam: (await getExamById(examId, user)) || exam,
        returnedStudentIds,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to return group results' });
    }
  });

  app.get('/api/exams/:id/submissions', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'You are not assigned to this exam' });
        return;
      }
      const submissions = await listSubmissionsForExam(examId);
      const scoped =
        !access.isCreatorOrAdmin && access.myGroupStudentIds
          ? submissions.filter((s) => access.myGroupStudentIds!.has(s.student_id))
          : submissions;
      res.json(scoped);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load submissions' });
    }
  });

  app.post('/api/exams/:id/late-override', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'You are not assigned to this exam' });
        return;
      }

      const { student_id, allowed, deadline, reason } = req.body as {
        student_id?: string;
        allowed?: boolean;
        deadline?: string | null;
        reason?: string | null;
      };
      if (!student_id || !access.exam.assigned_student_ids.includes(student_id)) {
        res.status(400).json({ error: 'Valid assigned student_id is required' });
        return;
      }
      if (!access.isCreatorOrAdmin && access.myGroupStudentIds && !access.myGroupStudentIds.has(student_id)) {
        res.status(403).json({ error: 'You can only manage late submission overrides for students in your assigned group' });
        return;
      }

      const assignment = await setLateSubmissionOverride({
        examId,
        studentId: student_id,
        teacherId: user.id,
        allowed: Boolean(allowed),
        deadline: deadline ?? null,
        reason: reason ?? null,
      });

      broadcastToUser(student_id, {
        type: 'exam:late_override',
        examId,
        studentId: student_id,
        assignment,
      });
      broadcastToRoles(
        ['teacher', 'admin', 'institution_admin'],
        {
          type: 'exam:late_override',
          examId,
          studentId: student_id,
          assignment,
        },
        examId,
      );

      res.json({ assignment });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update late submission override' });
    }
  });

  app.get('/api/student/submissions', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const studentId = req.authUser!.id;
      const [subs, exams] = await Promise.all([
        listStudentSubmissions(studentId),
        listExams({ student_id: studentId, requester: req.authUser! }),
      ]);

      const examMap = new Map(exams.map((e) => [e.id, e]));
      const sanitized = subs.map((s) => {
        const ex = examMap.get(s.exam_id);
        const returned = Boolean(ex?.results_returned || s.result_returned || ex?.student_assignment?.result_returned);
        if (returned) return { ...s, result_returned: true };
        return {
          ...s,
          checked_sheet_file_id: null,
          question_marks: {},
          question_remarks: {},
          evaluator_name: undefined,
          total_marks: null,
          result_returned: false,
        };
      });

      res.json(sanitized);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load student submissions' });
    }
  });

  app.post('/api/exams/:id/proctor-events', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (rejectAlumniStudent(req.authUser!, res)) return;
      const examId = String(req.params.id);
      const studentId = req.authUser!.id;
      const exam = await getExamById(examId);
      if (!exam || !exam.assigned_student_ids.includes(studentId)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }

      const { events, status, client_platform, proctor_mode } = req.body as {
        events?: ProctorLogEvent[];
        status?: SubmissionStatus;
        client_platform?: ClientPlatform | null;
        proctor_mode?: ProctorMode | null;
      };

      const updated = await appendProctorEvents(
        examId,
        studentId,
        Array.isArray(events) ? events : [],
        status,
        {
          client_platform: client_platform === 'mobile' || client_platform === 'desktop' ? client_platform : undefined,
          proctor_mode:
            proctor_mode === 'mobile_fullscreen_cam_mic' || proctor_mode === 'desktop_screen_cam_mic'
              ? proctor_mode
              : undefined,
        },
      );
      broadcastToRoles(
        ['teacher', 'admin', 'institution_admin'],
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
        const access = await getTeacherExamAccess(examId, user);
        if (!access.allowed) {
          res.status(403).json({ error: 'You are not assigned to this exam' });
          return;
        }
        if (!body.studentId || !exam.assigned_student_ids.includes(body.studentId)) {
          res.status(403).json({ error: 'Student is not assigned to this exam' });
          return;
        }
        if (!access.isCreatorOrAdmin && access.myGroupStudentIds && !access.myGroupStudentIds.has(body.studentId)) {
          res.status(403).json({ error: 'Student is outside your assigned examiner group' });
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
            ['teacher', 'admin', 'institution_admin'],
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
      let allowedGroupStudentIds: Set<string> | null = null;
      if (user.role === 'student') {
        if (!exam.assigned_student_ids.includes(user.id)) {
          res.status(403).json({ error: 'Not assigned to this exam' });
          return;
        }
        studentId = user.id;
      } else {
        const access = await getTeacherExamAccess(examId, user);
        if (!access.allowed) {
          res.status(403).json({ error: 'You are not assigned to this exam' });
          return;
        }
        if (!access.isCreatorOrAdmin && access.myGroupStudentIds) {
          allowedGroupStudentIds = access.myGroupStudentIds;
        }
        if (typeof req.query.student_id === 'string' && req.query.student_id.trim().length > 0) {
          studentId = req.query.student_id.trim();
          if (!exam.assigned_student_ids.includes(studentId)) {
            res.status(403).json({ error: 'Student is not assigned to this exam' });
            return;
          }
          if (allowedGroupStudentIds && !allowedGroupStudentIds.has(studentId)) {
            res.status(403).json({ error: 'Student is outside your assigned examiner group' });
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

      const scopedSignals = allowedGroupStudentIds
        ? signals.filter((s) => allowedGroupStudentIds!.has(s.studentId))
        : signals;

      res.json({
        serverTime: Date.now(),
        signals: scopedSignals,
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
      let allowedGroupStudentIds: Set<string> | null = null;
      if (user.role === 'student') {
        if (!exam.assigned_student_ids.includes(user.id)) {
          res.status(403).json({ error: 'Not assigned to this exam' });
          return;
        }
        studentId = user.id;
      } else {
        const access = await getTeacherExamAccess(examId, user);
        if (!access.allowed) {
          res.status(403).json({ error: 'You are not assigned to this exam' });
          return;
        }
        if (!access.isCreatorOrAdmin && access.myGroupStudentIds) {
          allowedGroupStudentIds = access.myGroupStudentIds;
        }
        if (typeof req.query.student_id === 'string' && req.query.student_id.trim()) {
          studentId = req.query.student_id.trim();
          if (allowedGroupStudentIds && !allowedGroupStudentIds.has(studentId)) {
            res.status(403).json({ error: 'Student is outside your assigned examiner group' });
            return;
          }
        }
      }

      const warnings = await listProctorWarnings(examId, studentId);
      const scopedWarnings = allowedGroupStudentIds
        ? warnings.filter((w) => allowedGroupStudentIds!.has(w.student_id))
        : warnings;
      res.json(scopedWarnings);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load warnings' });
    }
  });

  app.post('/api/exams/:examId/warnings', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.examId);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'You are not assigned to this exam' });
        return;
      }
      const exam = access.exam;

      const { student_id, message, severity } = req.body as {
        student_id?: string;
        message?: string;
        severity?: ProctorWarningSeverity;
      };

      if (!student_id || !exam.assigned_student_ids.includes(student_id)) {
        res.status(400).json({ error: 'Valid assigned student_id is required' });
        return;
      }
      if (!access.isCreatorOrAdmin && access.myGroupStudentIds && !access.myGroupStudentIds.has(student_id)) {
        res.status(403).json({ error: 'Student is outside your assigned examiner group' });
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
      broadcastToRoles(['teacher', 'admin', 'institution_admin'], { type: 'proctor:warning', examId, studentId: student_id, warning }, examId);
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

        broadcastToRoles(['teacher', 'admin', 'institution_admin'], { type: 'proctor:warning_ack', examId, studentId, warning }, examId);
        res.json({ warning });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to acknowledge warning' });
      }
    },
  );

  app.post('/api/exams/:id/start-attempt', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (rejectAlumniStudent(req.authUser!, res)) return;
      const examId = String(req.params.id);
      const studentId = req.authUser!.id;
      const exam = await getExamById(examId, req.authUser!);
      if (!exam || exam.status === 'draft' || !exam.assigned_student_ids.includes(studentId)) {
        res.status(403).json({ error: 'Not assigned to this exam or exam is not published' });
        return;
      }
      const { client_platform, proctor_mode } = (req.body || {}) as {
        client_platform?: ClientPlatform;
        proctor_mode?: ProctorMode;
      };
      if (client_platform === 'mobile' && exam.allow_mobile_exams === false) {
        res.status(403).json({ error: 'This examination requires a desktop or laptop browser with screen sharing' });
        return;
      }
      const started = await startStudentExamAttempt(exam, studentId);
      if (client_platform || proctor_mode) {
        started.submission = await appendProctorEvents(examId, studentId, [], started.submission.status, {
          client_platform: client_platform === 'mobile' || client_platform === 'desktop' ? client_platform : undefined,
          proctor_mode:
            proctor_mode === 'mobile_fullscreen_cam_mic' || proctor_mode === 'desktop_screen_cam_mic'
              ? proctor_mode
              : undefined,
        });
      }
      broadcastToRoles(
        ['teacher', 'admin', 'institution_admin'],
        { type: 'submission:updated', examId, studentId, submission: started.submission },
        examId,
      );
      const refreshedExam = (await getExamById(examId, req.authUser!)) || exam;
      res.json({ ...started, exam: refreshedExam });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start exam attempt' });
    }
  });

  app.post('/api/exams/:id/proctor-recordings/chunk', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (rejectAlumniStudent(req.authUser!, res)) return;
      const examId = String(req.params.id);
      const studentId = req.authUser!.id;
      const exam = await getExamById(examId, req.authUser!);
      if (!exam || exam.status === 'draft' || !exam.assigned_student_ids.includes(studentId)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }

      const { chunk_index, start_offset_sec, duration_sec, mime_type, base64_data, file_size_bytes } = (req.body || {}) as {
        chunk_index?: number;
        start_offset_sec?: number;
        duration_sec?: number;
        mime_type?: string;
        base64_data?: string;
        file_size_bytes?: number;
      };

      if (chunk_index === undefined || chunk_index === null || !base64_data) {
        res.status(400).json({ error: 'chunk_index and base64_data are required' });
        return;
      }

      const idx = Math.max(0, Math.floor(Number(chunk_index)));
      const uploaded = await uploadProctorChunk({
        examCode: exam.exam_code,
        studentId,
        chunkIndex: idx,
        mimeType: mime_type || 'video/webm',
        base64Data: base64_data,
      });

      const approxBytes =
        typeof file_size_bytes === 'number' && Number.isFinite(file_size_bytes)
          ? Math.max(0, Math.round(file_size_bytes))
          : Math.round((base64_data.length * 3) / 4);

      const saved = await saveProctorRecordingChunk({
        institutionId: exam.institution_id,
        examId,
        studentId,
        chunkIndex: idx,
        driveFileId: uploaded.fileId,
        fileUrl: uploaded.viewUrl,
        startOffsetSec: Math.max(0, Number(start_offset_sec || 0)),
        durationSec: Math.max(0, Number(duration_sec || 0)),
        fileSizeBytes: approxBytes,
      });

      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save proctoring recording chunk' });
    }
  });

  app.get('/api/exams/:id/proctor-recordings/:studentId', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const studentId = String(req.params.studentId);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'You are not assigned to this exam' });
        return;
      }
      if (!access.isCreatorOrAdmin && access.myGroupStudentIds && !access.myGroupStudentIds.has(studentId)) {
        res.status(403).json({ error: 'This student belongs to a different examiner group' });
        return;
      }

      const chunks = await listProctorRecordingsForStudent(examId, studentId);
      res.json(chunks);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load proctoring recordings' });
    }
  });

  app.post('/api/exams/:id/submit', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (rejectAlumniStudent(req.authUser!, res)) return;
      const examId = String(req.params.id);
      const studentId = req.authUser!.id;
      const exam = await getExamById(examId, req.authUser!);
      if (!exam || exam.status === 'draft' || !exam.assigned_student_ids.includes(studentId)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }

      const now = Date.now();
      const esa = exam.student_assignment || (await getStudentExamAssignment(examId, studentId));
      const win = resolveStudentExamWindow(exam, esa, null, now);
      if (now < win.windowStartMs) {
        res.status(403).json({ error: 'Exam has not started yet' });
        return;
      }

      let isLateSubmission = false;
      if (now > win.effectiveCloseMs) {
        if (!win.lateOverrideActive) {
          res.status(403).json({ error: 'Submission window has closed; exam marked Unattempted' });
          return;
        }
        isLateSubmission = true;
      }

      const { answer_sheet_file_id } = req.body as { answer_sheet_file_id?: string };
      if (!answer_sheet_file_id?.trim()) {
        res.status(400).json({ error: 'Answer sheet file ID is required' });
        return;
      }

      const sub = await saveStudentAnswerSubmission(examId, studentId, answer_sheet_file_id.trim(), isLateSubmission);
      broadcastToRoles(['teacher', 'admin', 'institution_admin'], { type: 'submission:updated', examId, studentId, submission: sub }, examId);
      if (isLateSubmission) {
        const refreshedEsa = await getStudentExamAssignment(examId, studentId);
        broadcastToUser(studentId, { type: 'exam:late_override', examId, studentId, assignment: refreshedEsa });
      }
      res.json(sub);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to submit answer sheet' });
    }
  });

  app.post('/api/exams/:id/evaluate', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'You are not assigned to grade this exam' });
        return;
      }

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
      if (!access.isCreatorOrAdmin && access.myGroupStudentIds && !access.myGroupStudentIds.has(student_id)) {
        res.status(403).json({ error: 'This student belongs to a different examiner group' });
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

      broadcastToRoles(['teacher', 'admin', 'institution_admin'], { type: 'submission:updated', examId, studentId: student_id, submission: saved }, examId);
      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save evaluation' });
    }
  });

  // --- Computer-Based Test (CBT) Module ---

  app.get('/api/exams/:id/cbt-blueprint', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'You are not assigned to this exam' });
        return;
      }
      const sections = await getCbtBlueprint(examId);
      res.json({ exam: access.exam, sections });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load CBT blueprint' });
    }
  });

  app.put('/api/exams/:id/cbt-blueprint', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed || !access.isCreatorOrAdmin) {
        res.status(403).json({ error: 'Only the exam creator or admin can modify CBT questions' });
        return;
      }
      if (access.exam.exam_mode !== 'cbt') {
        res.status(400).json({ error: 'Exam is not set to CBT mode' });
        return;
      }
      const { sections } = req.body as { sections?: SaveCbtSectionInput[] };
      const savedSections = await saveCbtBlueprint({
        exam: access.exam,
        userId: user.id,
        sections: Array.isArray(sections) ? sections : [],
      });
      const updatedExam = (await getExamById(examId, user)) || access.exam;
      res.json({ exam: updatedExam, sections: savedSections });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save CBT blueprint' });
    }
  });

  app.get('/api/cbt/bank', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const instId =
        user.role === 'admin' && typeof req.query.institution_id === 'string' && req.query.institution_id.trim()
          ? req.query.institution_id.trim()
          : user.institution_id;

      const sourceRaw = typeof req.query.source === 'string' ? req.query.source : 'all';
      const source: 'bank' | 'past' | 'all' =
        sourceRaw === 'bank' || sourceRaw === 'past' ? sourceRaw : 'all';

      const items = await listCbtBankQuestions({
        institution_id: instId,
        source,
        class_name: typeof req.query.class_name === 'string' ? req.query.class_name : undefined,
        subject_name: typeof req.query.subject_name === 'string' ? req.query.subject_name : undefined,
        question_type: typeof req.query.question_type === 'string' ? req.query.question_type : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        exclude_exam_id: typeof req.query.exclude_exam_id === 'string' ? req.query.exclude_exam_id : undefined,
      });
      res.json(items);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load question bank' });
    }
  });

  app.delete('/api/cbt/bank/:questionId', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      await removeQuestionFromBank(String(req.params.questionId), req.authUser!);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to remove question from bank' });
    }
  });

  app.get('/api/exams/:id/cbt-session', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const studentId = req.authUser!.id;
      const exam = await getExamById(examId, req.authUser!);
      if (!exam || exam.status === 'draft' || !exam.assigned_student_ids.includes(studentId)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }
      if (exam.exam_mode !== 'cbt') {
        res.status(400).json({ error: 'Exam is not configured in CBT mode' });
        return;
      }

      const now = Date.now();
      const esa = exam.student_assignment || (await getStudentExamAssignment(examId, studentId));
      const subs = await listStudentSubmissions(studentId);
      const existingSub = subs.find((s) => s.exam_id === examId) || null;
      const alreadySubmitted = existingSub?.status === 'submitted';
      if (!alreadySubmitted && rejectAlumniStudent(req.authUser!, res)) return;
      const win = resolveStudentExamWindow(exam, esa, existingSub, now);

      if (now < win.windowStartMs) {
        res.status(403).json({ error: 'Exam has not started yet' });
        return;
      }

      if (!alreadySubmitted && !exam.results_returned && !win.canEnterRoom && !win.canSubmit) {
        res.status(403).json({ error: 'Submission window has closed for this exam' });
        return;
      }

      const session = await getOrInitializeStudentCbtSession(exam, studentId);
      res.json(session);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to initialize CBT session' });
    }
  });

  app.put('/api/exams/:id/cbt-responses/:questionId', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (rejectAlumniStudent(req.authUser!, res)) return;
      const examId = String(req.params.id);
      const questionId = String(req.params.questionId);
      const studentId = req.authUser!.id;
      const exam = await getExamById(examId, req.authUser!);
      if (!exam || exam.status === 'draft' || !exam.assigned_student_ids.includes(studentId)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }
      if (exam.exam_mode !== 'cbt') {
        res.status(400).json({ error: 'Exam is not configured in CBT mode' });
        return;
      }

      const now = Date.now();
      const esa = exam.student_assignment || (await getStudentExamAssignment(examId, studentId));
      const win = resolveStudentExamWindow(exam, esa, null, now);
      if (now < win.windowStartMs) {
        res.status(403).json({ error: 'Exam has not started yet' });
        return;
      }
      if (now > win.effectiveCloseMs && !win.lateOverrideActive) {
        res.status(403).json({ error: 'Submission window has closed; answers are locked' });
        return;
      }

      const body = (req.body || {}) as {
        response_json?: CbtStudentResponsePayload;
        answer_html?: string | null;
        audio_file_id?: string | null;
        audio_file_url?: string | null;
        audio_file_name?: string | null;
        audio_duration_sec?: number | null;
        screen_rec_file_id?: string | null;
        screen_rec_file_url?: string | null;
        screen_rec_file_name?: string | null;
        screen_rec_duration_sec?: number | null;
        marked_for_review?: boolean;
      };

      const saved = await saveStudentCbtResponse({
        exam,
        studentId,
        questionId,
        ...body,
      });
      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save CBT response' });
    }
  });

  app.post('/api/exams/:id/cbt-submit', requireAuth, requireRole('student'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (rejectAlumniStudent(req.authUser!, res)) return;
      const examId = String(req.params.id);
      const studentId = req.authUser!.id;
      const exam = await getExamById(examId, req.authUser!);
      if (!exam || exam.status === 'draft' || !exam.assigned_student_ids.includes(studentId)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }
      if (exam.exam_mode !== 'cbt') {
        res.status(400).json({ error: 'Exam is not configured in CBT mode' });
        return;
      }

      const now = Date.now();
      const esa = exam.student_assignment || (await getStudentExamAssignment(examId, studentId));
      const win = resolveStudentExamWindow(exam, esa, null, now);
      if (now < win.windowStartMs) {
        res.status(403).json({ error: 'Exam has not started yet' });
        return;
      }

      let isLateSubmission = false;
      const cbtGraceMs = 90_000;
      if (now > win.effectiveCloseMs + cbtGraceMs) {
        if (!win.lateOverrideActive) {
          res.status(403).json({ error: 'Submission window has closed; exam marked Unattempted' });
          return;
        }
        isLateSubmission = true;
      } else if (now > win.effectiveCloseMs && win.lateOverrideActive) {
        isLateSubmission = true;
      }

      const sub = await submitAndAutoGradeCbtExam({ exam, studentId, isLateSubmission });
      broadcastToRoles(['teacher', 'admin', 'institution_admin'], { type: 'submission:updated', examId, studentId, submission: sub }, examId);
      if (isLateSubmission) {
        const refreshedEsa = await getStudentExamAssignment(examId, studentId);
        broadcastToUser(studentId, { type: 'exam:late_override', examId, studentId, assignment: refreshedEsa });
      }
      res.json(sub);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to submit CBT exam' });
    }
  });

  app.get('/api/exams/:id/cbt-review/:studentId', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const studentId = String(req.params.studentId);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'You are not assigned to this exam' });
        return;
      }
      if (!access.exam.assigned_student_ids.includes(studentId)) {
        res.status(404).json({ error: 'Student is not assigned to this exam' });
        return;
      }
      if (!access.isCreatorOrAdmin && access.myGroupStudentIds && !access.myGroupStudentIds.has(studentId)) {
        res.status(403).json({ error: 'This student belongs to a different examiner group' });
        return;
      }

      const review = await getCbtReviewForStudent(access.exam, studentId);
      res.json(review);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load CBT review' });
    }
  });

  app.post('/api/exams/:id/cbt-review/:studentId', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const studentId = String(req.params.studentId);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'You are not assigned to grade this exam' });
        return;
      }
      if (!access.exam.assigned_student_ids.includes(studentId)) {
        res.status(404).json({ error: 'Student is not assigned to this exam' });
        return;
      }
      if (!access.isCreatorOrAdmin && access.myGroupStudentIds && !access.myGroupStudentIds.has(studentId)) {
        res.status(403).json({ error: 'This student belongs to a different examiner group' });
        return;
      }

      const { grades, checked_sheet_file_id } = (req.body || {}) as {
        grades?: Array<{
          question_id: string;
          manual_marks_awarded: number | null;
          teacher_remarks?: string | null;
        }>;
        checked_sheet_file_id?: string | null;
      };

      const cleanGrades = Array.isArray(grades)
        ? grades.map((g) => ({
            question_id: String(g.question_id),
            manual_marks_awarded:
              g.manual_marks_awarded !== null &&
              g.manual_marks_awarded !== undefined &&
              Number.isFinite(Number(g.manual_marks_awarded))
                ? Number(g.manual_marks_awarded)
                : null,
            teacher_remarks: g.teacher_remarks ? String(g.teacher_remarks) : null,
          }))
        : [];

      const saved = await saveCbtReviewGrades({
        exam: access.exam,
        studentId,
        evaluatorName: user.full_name,
        grades: cleanGrades,
        checkedSheetFileId: checked_sheet_file_id ? String(checked_sheet_file_id) : null,
      });

      broadcastToRoles(['teacher', 'admin', 'institution_admin'], { type: 'submission:updated', examId, studentId, submission: saved }, examId);
      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save CBT review grades' });
    }
  });

  app.post('/api/exams/:id/cbt-evaluated-pdf', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'You are not assigned to this exam' });
        return;
      }

      const { student_id, checked_sheet_file_id } = (req.body || {}) as {
        student_id?: string;
        checked_sheet_file_id?: string;
      };
      if (!student_id || !checked_sheet_file_id?.trim()) {
        res.status(400).json({ error: 'student_id and checked_sheet_file_id are required' });
        return;
      }
      if (!access.isCreatorOrAdmin && access.myGroupStudentIds && !access.myGroupStudentIds.has(student_id)) {
        res.status(403).json({ error: 'This student belongs to a different examiner group' });
        return;
      }

      await attachCbtEvaluatedPdf({
        examId,
        studentId: student_id,
        checkedSheetFileId: checked_sheet_file_id.trim(),
      });
      res.json({ ok: true, checked_sheet_file_id: checked_sheet_file_id.trim() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to attach CBT Q&A PDF' });
    }
  });

  // --- Doubts Chat ---

  app.get('/api/exams/:id/doubts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      if (user.role === 'student') {
        const exam = await getExamById(examId);
        if (!exam) {
          res.status(404).json({ error: 'Exam not found' });
          return;
        }
        if (!exam.assigned_student_ids.includes(user.id)) {
          res.status(403).json({ error: 'Not assigned to this exam' });
          return;
        }
        const list = await listDoubts(examId, user.id);
        res.json(list);
        return;
      }

      const access = await getTeacherExamAccess(examId, user);
      if (!access.exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: 'You are not assigned to this exam' });
        return;
      }
      const reqStudentId = typeof req.query.student_id === 'string' && req.query.student_id.trim() ? req.query.student_id.trim() : undefined;
      if (reqStudentId && !access.isCreatorOrAdmin && access.myGroupStudentIds && !access.myGroupStudentIds.has(reqStudentId)) {
        res.status(403).json({ error: 'Student belongs to another examiner group' });
        return;
      }
      const list = await listDoubts(examId, reqStudentId);
      const filtered =
        !access.isCreatorOrAdmin && access.myGroupStudentIds
          ? list.filter((d) => access.myGroupStudentIds!.has(d.student_id))
          : list;
      res.json(filtered);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load doubts' });
    }
  });

  app.post('/api/exams/:id/doubts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const examId = String(req.params.id);
      const user = req.authUser!;
      let exam = await getExamById(examId, user);
      if (!exam) {
        res.status(404).json({ error: 'Exam not found' });
        return;
      }
      if (user.role === 'student' && !exam.assigned_student_ids.includes(user.id)) {
        res.status(403).json({ error: 'Not assigned to this exam' });
        return;
      }

      let groupScope: Set<string> | null = null;
      if (user.role !== 'student') {
        const access = await getTeacherExamAccess(examId, user);
        if (!access.allowed) {
          res.status(403).json({ error: 'You are not assigned to this exam' });
          return;
        }
        exam = access.exam || exam;
        if (!access.isCreatorOrAdmin) groupScope = access.myGroupStudentIds;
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
      if (groupScope && !groupScope.has(targetStudentId)) {
        res.status(403).json({ error: 'You can only reply to students in your assigned examiner group' });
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
      if (exam.multi_examiner_enabled) {
        const esa = await getStudentExamAssignment(examId, targetStudentId);
        const fullExam = await getExamById(examId);
        const grp = (fullExam?.groups || []).find((g) => g.id === esa?.group_id);
        const targetTeachers = new Set<string>([
          ...(fullExam?.created_by ? [fullExam.created_by] : []),
          ...(fullExam?.examiner_id ? [fullExam.examiner_id] : []),
          ...(grp?.examiner_ids || []),
        ]);
        for (const tid of targetTeachers) {
          broadcastToUser(tid, { type: 'doubt:new', message: msg });
        }
        broadcastToRoles(['admin', 'institution_admin'], { type: 'doubt:new', message: msg }, examId);
      } else {
        broadcastToRoles(['teacher', 'admin', 'institution_admin'], { type: 'doubt:new', message: msg }, examId);
      }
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

  app.delete('/api/files/:fileId', requireAuth, requireRole('admin', 'institution_admin', 'teacher'), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await deleteFileFromDrive(String(req.params.fileId));
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'File deletion failed' });
    }
  });

  app.get('/api/files/:fileId/base64', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const fileId = String(req.params.fileId);
      if (req.authUser!.role === 'student') {
        const ok = await isStudentAllowedDriveFile(fileId, req.authUser!.id);
        if (!ok) {
          res.status(403).json({ error: 'Question paper is locked or assigned to another paper set' });
          return;
        }
      }
      const file = await getFileBase64FromDrive(fileId);
      res.json(file);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'File not found' });
    }
  });

  app.get('/api/files/:fileId/raw', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const fileId = String(req.params.fileId);
      if (req.authUser!.role === 'student') {
        const ok = await isStudentAllowedDriveFile(fileId, req.authUser!.id);
        if (!ok) {
          res.status(403).json({ error: 'Question paper is locked or assigned to another paper set' });
          return;
        }
      }
      const file = await getFileBase64FromDrive(fileId);
      const buf = Buffer.from(file.base64Data, 'base64');
      const total = buf.length;
      res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
      res.setHeader('Accept-Ranges', 'bytes');
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', `attachment; filename="${file.fileName.replace(/"/g, '')}"`);
      }

      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=/.test(rangeHeader) && total > 0) {
        const parts = rangeHeader.replace(/^bytes=/, '').split('-');
        const start = parts[0] ? Number.parseInt(parts[0], 10) : 0;
        const end = parts[1] ? Math.min(Number.parseInt(parts[1], 10), total - 1) : total - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
          return;
        }
        const chunk = buf.subarray(start, end + 1);
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(chunk.length));
        res.send(chunk);
        return;
      }

      res.setHeader('Content-Length', String(total));
      res.send(buf);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'File not found' });
    }
  });

  return app;
}
