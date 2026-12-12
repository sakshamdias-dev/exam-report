import type { Exam, ExamStudentAssignment, Submission } from '../types.ts';

export interface ResolvedExamSchedule {
  isFlexible: boolean;
  windowStartMs: number;
  windowEndMs: number;
  durationMins: number;
  submissionWindowMins: number;
}

export interface ResolvedStudentWindow {
  isFlexible: boolean;
  windowStartMs: number;
  windowEndMs: number;
  effectiveEndMs: number;
  effectiveCloseMs: number;
  durationMins: number;
  submissionWindowMins: number;
  attemptStarted: boolean;
  lateOverrideActive: boolean;
  canEnterRoom: boolean;
  canSubmit: boolean;
  canAccessQp: boolean;
  phase: 'upcoming' | 'ongoing' | 'closed';
}

export function resolveExamSchedule(exam: Pick<
  Exam,
  'start_time' | 'end_time' | 'submission_window_mins' | 'schedule_mode' | 'available_from' | 'available_until' | 'duration_minutes' | 'exam_mode'
>): ResolvedExamSchedule {
  const isFlexible = exam.schedule_mode === 'flexible';
  const rawStart = isFlexible && exam.available_from ? Date.parse(exam.available_from) : Date.parse(exam.start_time);
  const rawEnd = isFlexible && exam.available_until ? Date.parse(exam.available_until) : Date.parse(exam.end_time);
  const windowStartMs = Number.isFinite(rawStart) ? rawStart : Date.parse(exam.start_time);
  const windowEndMs = Number.isFinite(rawEnd) ? rawEnd : Date.parse(exam.end_time);

  const fallbackDur = Math.max(5, Math.round(Math.max(60_000, Date.parse(exam.end_time) - Date.parse(exam.start_time)) / 60_000));
  const durationMins =
    exam.duration_minutes && Number.isFinite(Number(exam.duration_minutes)) && Number(exam.duration_minutes) > 0
      ? Math.round(Number(exam.duration_minutes))
      : fallbackDur;

  const submissionWindowMins =
    exam.exam_mode === 'cbt'
      ? 1
      : Math.max(1, Number(exam.submission_window_mins || 5));

  return {
    isFlexible,
    windowStartMs,
    windowEndMs,
    durationMins,
    submissionWindowMins,
  };
}

export function resolveStudentExamWindow(
  exam: Pick<
    Exam,
    | 'start_time'
    | 'end_time'
    | 'submission_window_mins'
    | 'schedule_mode'
    | 'available_from'
    | 'available_until'
    | 'duration_minutes'
    | 'cutoff_policy'
    | 'exam_mode'
    | 'student_assignment'
  >,
  assignment?: Pick<
    ExamStudentAssignment,
    | 'attempt_started_at'
    | 'personal_end_time'
    | 'personal_submission_deadline'
    | 'late_submission_allowed'
    | 'late_submission_deadline'
  > | null,
  submission?: Pick<Submission, 'status'> | null,
  nowMs = Date.now(),
): ResolvedStudentWindow {
  const sched = resolveExamSchedule(exam);
  const sa = assignment || exam.student_assignment || null;

  const attemptStarted = Boolean(sa?.attempt_started_at);
  const personalEndMs = sa?.personal_end_time ? Date.parse(sa.personal_end_time) : NaN;
  const personalDeadlineMs = sa?.personal_submission_deadline ? Date.parse(sa.personal_submission_deadline) : NaN;

  let effectiveEndMs = sched.windowEndMs;
  let effectiveCloseMs = sched.windowEndMs + sched.submissionWindowMins * 60_000;

  if (sched.isFlexible) {
    if (attemptStarted && Number.isFinite(personalEndMs)) {
      effectiveEndMs = personalEndMs;
      effectiveCloseMs = Number.isFinite(personalDeadlineMs)
        ? personalDeadlineMs
        : personalEndMs + sched.submissionWindowMins * 60_000;
    } else {
      // Not started yet — window closes at available_until
      effectiveEndMs = sched.windowEndMs;
      effectiveCloseMs = sched.windowEndMs;
    }
  }

  const lateExpiryMs = sa?.late_submission_deadline ? Date.parse(sa.late_submission_deadline) : null;
  const lateOverrideActive = Boolean(
    sa?.late_submission_allowed &&
      submission?.status !== 'submitted' &&
      (!lateExpiryMs || nowMs <= lateExpiryMs),
  );

  const alreadySubmitted = submission?.status === 'submitted';

  if (nowMs < sched.windowStartMs) {
    return {
      ...sched,
      effectiveEndMs,
      effectiveCloseMs,
      attemptStarted,
      lateOverrideActive,
      canEnterRoom: false,
      canSubmit: false,
      canAccessQp: false,
      phase: 'upcoming',
    };
  }

  if (sched.isFlexible) {
    const canStartNew = !attemptStarted && nowMs >= sched.windowStartMs && nowMs <= sched.windowEndMs;
    const withinAttemptSubmit = attemptStarted && nowMs <= effectiveCloseMs;
    const withinAttemptQp = attemptStarted && nowMs <= effectiveEndMs;
    const canEnterRoom = !alreadySubmitted && (canStartNew || withinAttemptSubmit || lateOverrideActive);
    const canSubmit = !alreadySubmitted && (canStartNew || withinAttemptSubmit || lateOverrideActive);
    const canAccessQp = !alreadySubmitted && withinAttemptQp;

    return {
      ...sched,
      effectiveEndMs,
      effectiveCloseMs,
      attemptStarted,
      lateOverrideActive,
      canEnterRoom,
      canSubmit,
      canAccessQp,
      phase: canEnterRoom || alreadySubmitted && nowMs <= sched.windowEndMs ? 'ongoing' : 'closed',
    };
  }

  // Fixed window
  const withinQp = nowMs >= sched.windowStartMs && nowMs <= sched.windowEndMs;
  const withinSubWindow = nowMs >= sched.windowStartMs && nowMs <= effectiveCloseMs;
  const canEnterRoom = !alreadySubmitted && (withinSubWindow || lateOverrideActive);
  const canSubmit = !alreadySubmitted && (withinSubWindow || lateOverrideActive);

  return {
    ...sched,
    effectiveEndMs,
    effectiveCloseMs,
    attemptStarted,
    lateOverrideActive,
    canEnterRoom,
    canSubmit,
    canAccessQp: !alreadySubmitted && withinQp,
    phase: withinSubWindow || lateOverrideActive ? 'ongoing' : 'closed',
  };
}

export function computeFlexibleAttemptDeadlines(
  exam: Pick<
    Exam,
    'start_time' | 'end_time' | 'available_from' | 'available_until' | 'duration_minutes' | 'cutoff_policy' | 'submission_window_mins' | 'exam_mode'
  >,
  startedAtMs: number,
): {
  attemptStartedAtIso: string;
  personalEndTimeIso: string;
  personalSubmissionDeadlineIso: string;
} {
  const sched = resolveExamSchedule({ ...exam, schedule_mode: 'flexible' });
  const rawEndMs = startedAtMs + sched.durationMins * 60_000;
  const personalEndMs =
    exam.cutoff_policy === 'full_duration' ? rawEndMs : Math.min(rawEndMs, sched.windowEndMs);
  const subWindowMs = exam.exam_mode === 'cbt' ? 60_000 : Math.max(1, Number(exam.submission_window_mins || 5)) * 60_000;
  const personalSubDeadlineMs = personalEndMs + subWindowMs;

  return {
    attemptStartedAtIso: new Date(startedAtMs).toISOString(),
    personalEndTimeIso: new Date(personalEndMs).toISOString(),
    personalSubmissionDeadlineIso: new Date(personalSubDeadlineMs).toISOString(),
  };
}
