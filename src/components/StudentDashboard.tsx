import React, { useEffect, useState } from 'react';
import {
  Clock,
  Calendar,
  LogOut,
  ArrowRight,
  Eye,
  CheckCircle2,
  Lock,
  X,
  GraduationCap,
} from 'lucide-react';
import { apiFetch, loadActiveRouteState, saveActiveRouteState } from '../lib/api.ts';
import { resolveStudentExamWindow } from '../lib/examTiming.ts';
import { wsClient } from '../lib/wsClient.ts';
import { BrandLogo } from './BrandLogo.tsx';
import { PdfViewer } from './PdfViewer.tsx';
import { StudentExamRoom } from './StudentExamRoom.tsx';
import type { Exam, Submission, UserProfile } from '../types.ts';

interface StudentDashboardProps {
  currentUser: UserProfile;
  onLogout: () => void;
}

function isLateOverrideActive(ex: Exam, now: number): boolean {
  const sa = ex.student_assignment;
  if (!sa?.late_submission_allowed) return false;
  if (!sa.late_submission_deadline) return true;
  const deadlineMs = Date.parse(sa.late_submission_deadline);
  return Number.isFinite(deadlineMs) && now <= deadlineMs;
}

function formatLateRemaining(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) return `${h}h ${m}m left`;
  if (m > 0) return `${m}m ${s}s left`;
  return `${s}s left`;
}

export const StudentDashboard: React.FC<StudentDashboardProps> = ({
  currentUser,
  onLogout,
}) => {
  const [exams, setExams] = useState<Exam[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeExam, setActiveExamState] = useState<Exam | null>(null);
  const [viewingCheckedSub, setViewingCheckedSub] = useState<{ exam: Exam; sub: Submission } | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());

  const setActiveExam = (ex: Exam | null) => {
    setActiveExamState(ex);
    saveActiveRouteState(currentUser.id, { activeExamId: ex ? ex.id : null });
  };

  const isAlumni = currentUser.academic_status === 'alumni';

  const instBrand = currentUser.institution;
  const instDisplayName =
    instBrand?.short_name?.trim() ||
    instBrand?.name?.trim() ||
    currentUser.institution_name ||
    'Examination Centre';

  async function loadDashboard() {
    setLoading(true);
    setError(null);
    try {
      const [examList, subList] = await Promise.all([
        apiFetch<Exam[]>('/api/exams?limit=100'),
        apiFetch<Submission[]>('/api/student/submissions'),
      ]);
      setExams(examList);
      setSubmissions(subList);

      const savedExamId = loadActiveRouteState(currentUser.id).activeExamId;
      if (savedExamId && !activeExam) {
        const match = examList.find((e) => e.id === savedExamId);
        if (match) {
          const matchedSub = subList.find((s) => s.exam_id === match.id);
          const win = resolveStudentExamWindow(match, match.student_assignment, matchedSub, Date.now());
          if (win.canEnterRoom || (match.exam_mode === 'cbt' && matchedSub?.status === 'submitted')) {
            setActiveExamState(match);
          } else {
            saveActiveRouteState(currentUser.id, { activeExamId: null });
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load exams');
    } finally {
      setLoading(false);
    }
  }

  const hasActiveLateOverride = exams.some((ex) => isLateOverrideActive(ex, nowMs));

  useEffect(() => {
    loadDashboard();
    const unsub = wsClient.subscribe((evt) => {
      if (evt.type === 'exam:results_returned' || evt.type === 'exam:late_override' || evt.type === 'exam:updated') {
        loadDashboard();
      }
    });
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    const tickMs = hasActiveLateOverride ? 5_000 : 15_000;
    const timer = window.setInterval(() => setNowMs(Date.now()), tickMs);
    return () => clearInterval(timer);
  }, [hasActiveLateOverride]);

  if (activeExam) {
    const existingSub = submissions.find((s) => s.exam_id === activeExam.id);
    return (
      <StudentExamRoom
        exam={activeExam}
        currentUser={currentUser}
        initialSubmission={existingSub}
        onExitRoom={() => {
          setActiveExam(null);
          loadDashboard();
        }}
      />
    );
  }

  const subByExam = new Map(submissions.map((s) => [s.exam_id, s]));

  const ongoing: Exam[] = [];
  const upcoming: Exam[] = [];
  const past: Exam[] = [];

  for (const ex of exams) {
    const sub = subByExam.get(ex.id);
    const win = resolveStudentExamWindow(ex, ex.student_assignment, sub, nowMs);
    if (win.phase === 'upcoming') {
      upcoming.push(ex);
    } else if (win.phase === 'ongoing' && !(win.isFlexible && sub?.status === 'submitted')) {
      ongoing.push(ex);
    } else {
      past.push(ex);
    }
  }

  const renderExamCard = (ex: Exam, category: 'ongoing' | 'upcoming' | 'past') => {
    const sub = subByExam.get(ex.id);
    const isSubmitted = sub?.status === 'submitted' || Boolean(sub?.answer_sheet_file_id);
    const win = resolveStudentExamWindow(ex, ex.student_assignment, sub, nowMs);
    const inSubWindow =
      category === 'ongoing' &&
      (!win.isFlexible || win.attemptStarted) &&
      nowMs >= win.effectiveEndMs &&
      nowMs <= win.effectiveCloseMs;
    const lateActive =
      category === 'past' &&
      !isSubmitted &&
      win.lateOverrideActive;
    const lateDeadlineStr = ex.student_assignment?.late_submission_deadline;
    const lateDeadlineMs = lateDeadlineStr ? Date.parse(lateDeadlineStr) : null;
    const canViewResults = Boolean(ex.results_returned || sub?.result_returned || ex.student_assignment?.result_returned);
    const setLabel = category !== 'upcoming' ? ex.student_assignment?.set_label || sub?.set_label || null : null;
    const isCbt = ex.exam_mode === 'cbt';

    return (
      <div
        key={ex.id}
        className={`bg-white border rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ec-card-interactive ec-fade-slide-in ${
          lateActive ? 'border-amber-300 bg-amber-50/30' : 'border-slate-200'
        }`}
      >
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-mono font-semibold text-[var(--ec-secondary-text)]">{ex.exam_code}</span>
            {isCbt && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-[var(--ec-primary-text)] tabular-nums">
                  CBT{ex.cbt_question_count ? ` · ${ex.cbt_question_count} Qs` : ''}
                  {ex.cbt_total_marks ? ` · ${ex.cbt_total_marks} Marks` : ''}
                </span>
              </>
            )}
            {(ex.class_name || ex.subject_name) && (
              <>
                <span aria-hidden="true">·</span>
                <span>{[ex.class_name, ex.subject_name].filter(Boolean).join(' · ')}</span>
              </>
            )}
            {setLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-[var(--ec-primary-text)]">{setLabel}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            {win.isFlexible ? (
              <>
                <span className="font-semibold text-[var(--ec-accent-text)]">
                  Flexible Window · {win.durationMins} min
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5" />
                  {new Date(win.windowStartMs).toLocaleDateString()} – {new Date(win.windowEndMs).toLocaleDateString()}
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  Available until{' '}
                  {new Date(win.windowEndMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </>
            ) : (
              <>
                <span className="tabular-nums flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5" />
                  {ex.exam_date}
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  {new Date(ex.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} –{' '}
                  {new Date(ex.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
                <span aria-hidden="true">·</span>
                <span>+{ex.submission_window_mins}m submission window</span>
              </>
            )}
          </div>

          <h3 className="text-lg font-bold text-[var(--ec-secondary-text)] truncate">{ex.exam_name}</h3>

          {category === 'past' && (
            <div className="text-xs font-medium space-y-0.5">
              {lateActive ? (
                <>
                  <p className="text-amber-800 font-semibold">
                    {isCbt ? 'Late CBT Submission Open' : 'Late Submission Open (Submission-Only Mode)'} ·{' '}
                    <span className="tabular-nums">
                      {lateDeadlineMs
                        ? `${formatLateRemaining(lateDeadlineMs - nowMs)} (until ${new Date(lateDeadlineMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
                        : 'Open until closed by examiner'}
                    </span>
                  </p>
                  {ex.student_assignment?.late_override_reason && (
                    <p className="text-slate-600">Note: {ex.student_assignment.late_override_reason}</p>
                  )}
                </>
              ) : !isSubmitted ? (
                <span className="text-red-600">Status: Unattempted</span>
              ) : canViewResults && sub ? (
                <span className="text-emerald-700 font-semibold tabular-nums">
                  Evaluated{sub.is_late_submission ? ' (Late Submission)' : ''} · Total Marks: {sub.total_marks ?? '—'}
                  {isCbt && ex.cbt_total_marks ? ` / ${ex.cbt_total_marks}` : ''}
                </span>
              ) : (
                <span className="text-slate-600">
                  Submitted{sub?.is_late_submission ? ' (Late Submission)' : ''} · Evaluation Pending Release
                </span>
              )}
            </div>
          )}

          {category === 'ongoing' && (
            <p className="text-xs font-medium text-[var(--ec-accent-text)]">
              {win.isFlexible ? (
                !win.attemptStarted ? (
                  `Anytime Window Open · Starts ${win.durationMins}-min personal timer on entry (${
                    ex.cutoff_policy === 'full_duration'
                      ? 'Full duration guaranteed'
                      : 'Ends by window close'
                  })`
                ) : isCbt ? (
                  isSubmitted ? (
                    'CBT Submitted (Responses locked)'
                  ) : inSubWindow ? (
                    'Personal Timer Ended — Auto-Submit Window Active'
                  ) : (
                    `Personal Timer Running · ${formatLateRemaining(win.effectiveEndMs - nowMs)}`
                  )
                ) : inSubWindow ? (
                  'Personal Submission Window Active — Enter to upload your Answer Booklet'
                ) : (
                  `Personal Attempt Running · ${formatLateRemaining(win.effectiveEndMs - nowMs)}`
                )
              ) : isCbt ? (
                isSubmitted ? (
                  'CBT Submitted (Responses locked)'
                ) : inSubWindow ? (
                  'Exam Time Ended — Auto-Submit Window Active'
                ) : sub?.status === 'in_progress' ? (
                  'CBT In Progress — Resume to continue'
                ) : (
                  'CBT Exam Live Now'
                )
              ) : inSubWindow ? (
                'Submission Window Active — Enter to upload your Answer Booklet'
              ) : isSubmitted ? (
                'Answer Booklet Submitted (You may re-enter until window closes)'
              ) : (
                'Exam Live Now'
              )}
            </p>
          )}
        </div>

        <div className="shrink-0 flex items-center gap-2">
          {category === 'ongoing' && (
            isAlumni ? (
              <span className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-500 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5" />
                <span>Archive Read-Only</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setActiveExam(ex)}
                className="min-h-[44px] w-full sm:w-auto px-5 py-2 rounded-lg ec-btn-gradient-primary ec-btn-tactile text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <span>
                  {isCbt
                    ? isSubmitted
                      ? 'View CBT Receipt'
                      : win.attemptStarted || sub?.status === 'in_progress'
                        ? 'Resume CBT'
                        : 'Start CBT Exam'
                    : inSubWindow
                      ? 'Open Submission Room'
                      : win.isFlexible && !win.attemptStarted
                        ? 'Start Exam'
                        : win.isFlexible && win.attemptStarted
                          ? 'Resume Exam'
                          : 'Enter Exam Room'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )
          )}

          {category === 'upcoming' && (
            <span className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              <span>Scheduled</span>
            </span>
          )}

          {category === 'past' && (
            <>
              {lateActive && !isAlumni ? (
                <button
                  type="button"
                  onClick={() => setActiveExam(ex)}
                  className="min-h-[44px] w-full sm:w-auto px-5 py-2 rounded-lg bg-[var(--ec-accent)] hover:opacity-95 text-[var(--ec-on-accent)] text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap ec-btn-tactile"
                >
                  <span>{isCbt ? 'Open Late CBT' : 'Open Late Submission'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              ) : canViewResults && sub?.checked_sheet_file_id ? (
                <button
                  type="button"
                  onClick={() => setViewingCheckedSub({ exam: ex, sub })}
                  className="min-h-[42px] px-4 py-2 rounded-lg bg-[var(--ec-tab-active-bg)] hover:opacity-90 text-[var(--ec-tab-active-text)] text-xs font-semibold flex items-center gap-1.5"
                >
                  <Eye className="w-4 h-4" />
                  <span>{isCbt ? 'View Evaluated Q&A PDF' : 'View Checked Booklet'}</span>
                </button>
              ) : isSubmitted ? (
                <span className="min-h-[38px] px-3.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-xs font-medium flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{sub?.is_late_submission ? 'Late Submitted' : 'Submitted'}</span>
                </span>
              ) : (
                <span className="min-h-[38px] px-3.5 rounded-lg border border-slate-200 text-slate-500 text-xs font-medium flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5" />
                  <span>Closed</span>
                </span>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#F8F9FA] flex flex-col">
      {/* Minimalist Top Bar (no navigation menu) */}
      <header className="sticky top-0 z-30 bg-[var(--ec-header-bg)]/95 ec-glass-header text-[var(--ec-header-text)] border-b border-[var(--ec-header-border)] px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandLogo branding={instBrand} />
          <div className="min-w-0">
            <span className="font-display font-bold text-base sm:text-lg text-[var(--ec-header-text)] block leading-tight truncate">
              {instDisplayName}
            </span>
            {instBrand?.short_name && instBrand?.name && instBrand.short_name !== instBrand.name && (
              <span className="hidden sm:block text-[11px] text-[var(--ec-header-muted)] leading-tight truncate max-w-[260px]">
                {instBrand.name}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden sm:inline text-sm text-[var(--ec-header-muted)] truncate max-w-[240px]">
            {currentUser.full_name} · {currentUser.candidate_or_staff_id || 'Student'}
          </span>
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300/80 bg-white/95 hover:bg-white text-sm font-medium text-slate-800 flex items-center gap-2 ec-btn-tactile"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-4xl mx-auto w-full space-y-8">
        <div>
          <h1 className="text-2xl font-bold text-[var(--ec-secondary-text)] tracking-tight">My Examinations</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            {currentUser.class_name ? `${currentUser.class_name} · ` : ''}
            Sorted latest to oldest. Switching devices will sign out your previous session.
          </p>
        </div>

        {isAlumni && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 flex items-start gap-3 text-sm text-amber-950">
            <GraduationCap className="w-5 h-5 text-[var(--ec-accent-text)] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Alumni — Read-Only Archive</p>
              <p className="text-xs text-amber-900 mt-0.5">
                Your cohort has graduated to Alumni status. Past examination scores and evaluated answer booklets remain available here for reference, while active exam participation is closed.
              </p>
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
        )}

        {loading ? (
          <div className="space-y-3">
            <div className="h-24 border border-slate-200 rounded-xl ec-shimmer" />
            <div className="h-24 border border-slate-200 rounded-xl ec-shimmer" />
          </div>
        ) : exams.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
            No examinations have been assigned to your account yet.
          </div>
        ) : (
          <>
            {ongoing.length > 0 && (
              <section className="space-y-3">
                <h2 className="font-display font-bold text-base text-[var(--ec-accent-text)] flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-[var(--ec-accent)] ec-live-pulse shrink-0" />
                  <span>Ongoing Exams</span>
                </h2>
                <div className="space-y-3">{ongoing.map((ex) => renderExamCard(ex, 'ongoing'))}</div>
              </section>
            )}

            <section className="space-y-3">
              <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">Upcoming Exams</h2>
              {upcoming.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-500">
                  No upcoming exams scheduled.
                </div>
              ) : (
                <div className="space-y-3">{upcoming.map((ex) => renderExamCard(ex, 'upcoming'))}</div>
              )}
            </section>

            <section className="space-y-3">
              <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">Past Exams</h2>
              {past.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-500">
                  No past exams on record.
                </div>
              ) : (
                <div className="space-y-3">{past.map((ex) => renderExamCard(ex, 'past'))}</div>
              )}
            </section>
          </>
        )}
      </main>

      {instBrand?.tagline && (
        <footer className="border-t border-slate-200 bg-white py-3 px-4 text-center text-xs text-slate-500">
          {instBrand.tagline}
        </footer>
      )}

      {/* Checked Answer Sheet Viewer */}
      {viewingCheckedSub && viewingCheckedSub.sub.checked_sheet_file_id && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center sm:p-4">
          <div className="bg-white w-full h-full sm:h-[90vh] sm:max-w-4xl sm:rounded-xl flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                  Checked Answer Booklet · {viewingCheckedSub.exam.exam_name}
                </h2>
                <p className="text-xs text-slate-500">
                  Total Awarded Marks: {viewingCheckedSub.sub.total_marks}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingCheckedSub(null)}
                className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 p-3 overflow-hidden">
              <PdfViewer
                fileId={viewingCheckedSub.sub.checked_sheet_file_id}
                title={`${viewingCheckedSub.exam.exam_code} Checked Booklet`}
                allowDownload
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
