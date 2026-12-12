import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  Flag,
  LayoutGrid,
  Lock,
  Mic,
  Monitor,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  Square,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {
  apiFetch,
  fileToBase64,
  getAuthorizedFileUrl,
  uploadFileWithProgress,
} from '../lib/api.ts';
import { stripHtmlToPlainText } from '../lib/htmlSanitize.ts';
import { wsClient } from '../lib/wsClient.ts';
import { MathHtml } from './MathHtml.tsx';
import { PdfViewer } from './PdfViewer.tsx';
import { RichTextEditor } from './RichTextEditor.tsx';
import type {
  CbtQuestionType,
  CbtResponseRecord,
  CbtStudentResponsePayload,
  CbtStudentSessionPayload,
  CbtStudentSessionQuestion,
  Exam,
  Submission,
  UserProfile,
} from '../types.ts';

interface CbtStudentExamRoomProps {
  exam: Exam;
  currentUser: UserProfile;
  isExamEnded: boolean;
  isLateSubmissionMode: boolean;
  isWindowClosed: boolean;
  remainingMs: number;
  initialSubmission?: Submission;
  onSubmissionUpdated: (sub: Submission) => void;
  onBeforeFinalSubmit?: () => Promise<void>;
  onExitRoom: (sub?: Submission) => void;
}

const QUESTION_TYPE_LABELS: Record<CbtQuestionType, string> = {
  mcq_single: 'Single Choice',
  mcq_multi: 'Multiple Select',
  true_false: 'True / False',
  match: 'Match the Following',
  fill_blank: 'Fill in the Blank',
  short_answer: 'Short Answer',
  long_answer: 'Long Answer',
};

const MAX_MEDIA_BYTES = 10 * 1024 * 1024; // 10 MB

function formatDuration(sec?: number | null): string {
  if (!sec || sec <= 0) return '0:00';
  const total = Math.round(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function emptyResponseRecord(examId: string, studentId: string, questionId: string): CbtResponseRecord {
  return {
    exam_id: examId,
    student_id: studentId,
    question_id: questionId,
    response_json: {},
    answer_html: null,
    audio_file_id: null,
    audio_file_url: null,
    audio_file_name: null,
    audio_duration_sec: null,
    screen_rec_file_id: null,
    screen_rec_file_url: null,
    screen_rec_file_name: null,
    screen_rec_duration_sec: null,
    marked_for_review: false,
    auto_marks_awarded: null,
    manual_marks_awarded: null,
    teacher_remarks: null,
    needs_manual_review: false,
  };
}

function isQuestionAnswered(q: CbtStudentSessionQuestion, r?: CbtResponseRecord): boolean {
  if (!r) return false;
  const payload = r.response_json || {};
  switch (q.question_type) {
    case 'mcq_single':
      return Boolean(payload.option_id);
    case 'mcq_multi':
      return Array.isArray(payload.option_ids) && payload.option_ids.length > 0;
    case 'true_false':
      return payload.boolean_val === true || payload.boolean_val === false;
    case 'match':
      return Boolean(
        payload.match_map &&
          Object.values(payload.match_map).some((val) => typeof val === 'string' && val.trim().length > 0),
      );
    case 'fill_blank':
      return Boolean(payload.blank_text && payload.blank_text.trim().length > 0);
    case 'short_answer':
    case 'long_answer':
      return Boolean(
        stripHtmlToPlainText(r.answer_html || '').trim().length > 0 ||
          r.audio_file_id ||
          r.screen_rec_file_id,
      );
    default:
      return false;
  }
}

export const CbtStudentExamRoom: React.FC<CbtStudentExamRoomProps> = ({
  exam,
  currentUser,
  isExamEnded,
  isLateSubmissionMode,
  isWindowClosed,
  remainingMs,
  initialSubmission,
  onSubmissionUpdated,
  onBeforeFinalSubmit,
  onExitRoom,
}) => {
  const backupStorageKey = `ec_cbt_backup_${exam.id}_${currentUser.id}`;
  const disableCopyPaste = exam.disable_copy_paste !== false;

  const [session, setSession] = useState<CbtStudentSessionPayload | null>(null);
  const [responses, setResponses] = useState<Record<string, CbtResponseRecord>>({});
  const [submission, setSubmission] = useState<Submission | undefined>(initialSubmission);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  // Palette visibility
  const [desktopPaletteOpen, setDesktopPaletteOpen] = useState(true);
  const [mobilePaletteOpen, setMobilePaletteOpen] = useState(false);

  // Save & Submit states
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [viewingEvaluatedPdf, setViewingEvaluatedPdf] = useState(false);

  // Copy/paste block toast
  const [antiCheatToast, setAntiCheatToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Subjective media recording state
  const [recMode, setRecMode] = useState<'none' | 'audio' | 'screen'>('none');
  const [recQuestionId, setRecQuestionId] = useState<string | null>(null);
  const [recElapsedSec, setRecElapsedSec] = useState(0);
  const [uploadingMediaType, setUploadingMediaType] = useState<'audio' | 'screen' | null>(null);
  const [uploadPercent, setUploadPercent] = useState<number>(0);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamsRef = useRef<MediaStream[]>([]);
  const recChunksRef = useRef<Blob[]>([]);
  const recStartedMsRef = useRef<number>(0);
  const recTickTimerRef = useRef<number | null>(null);

  // Dirty tracking for debounced auto-save
  const responsesRef = useRef<Record<string, CbtResponseRecord>>({});
  const dirtyIdsRef = useRef<Set<string>>(new Set());
  const debounceTimerRef = useRef<number | null>(null);
  const autoSubmitTriggeredRef = useRef(false);

  useEffect(() => {
    responsesRef.current = responses;
  }, [responses]);

  const isSubmitted = submission?.status === 'submitted';

  const triggerAntiCheatToast = useCallback((msg = 'Copy, paste, and right-click are disabled during this CBT exam.') => {
    setAntiCheatToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setAntiCheatToast(null), 2600);
  }, []);

  const persistLocalBackup = useCallback(
    (map: Record<string, CbtResponseRecord>) => {
      try {
        window.localStorage.setItem(backupStorageKey, JSON.stringify(map));
      } catch {
        // ignore quota errors
      }
    },
    [backupStorageKey],
  );

  // Load CBT session once
  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);

    apiFetch<CbtStudentSessionPayload>(`/api/exams/${encodeURIComponent(exam.id)}/cbt-session`)
      .then((payload) => {
        if (!active) return;
        const map: Record<string, CbtResponseRecord> = {};
        for (const q of payload.questions) {
          map[q.id] = emptyResponseRecord(exam.id, currentUser.id, q.id);
        }
        for (const r of payload.responses) {
          map[r.question_id] = {
            ...emptyResponseRecord(exam.id, currentUser.id, r.question_id),
            ...r,
          };
        }

        // Restore newer local draft backup if exam is still open
        if (payload.submission?.status !== 'submitted') {
          try {
            const raw = window.localStorage.getItem(backupStorageKey);
            if (raw) {
              const cached = JSON.parse(raw) as Record<string, CbtResponseRecord>;
              for (const q of payload.questions) {
                const localItem = cached?.[q.id];
                const serverItem = map[q.id];
                if (!localItem || !localItem.updated_at) continue;
                const localTs = Date.parse(localItem.updated_at);
                const serverTs = serverItem?.updated_at ? Date.parse(serverItem.updated_at) : 0;
                if (Number.isFinite(localTs) && localTs > serverTs) {
                  map[q.id] = {
                    ...serverItem,
                    ...localItem,
                    response_json: {
                      ...localItem.response_json,
                      // Always preserve server-locked option/right orders
                      ...(serverItem?.response_json?.option_order
                        ? { option_order: serverItem.response_json.option_order }
                        : {}),
                      ...(serverItem?.response_json?.right_order
                        ? { right_order: serverItem.response_json.right_order }
                        : {}),
                    },
                  };
                  dirtyIdsRef.current.add(q.id);
                }
              }
            }
          } catch {
            // ignore corrupted local cache
          }
        }

        setSession(payload);
        setResponses(map);
        responsesRef.current = map;
        if (payload.submission) {
          setSubmission(payload.submission);
          onSubmissionUpdated(payload.submission);
        }
      })
      .catch((err) => {
        if (active) {
          setLoadError(err instanceof Error ? err.message : 'Unable to initialize CBT exam session.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [exam.id, currentUser.id, backupStorageKey]);

  const saveSingleQuestion = useCallback(
    async (questionId: string, overrideRecord?: CbtResponseRecord): Promise<boolean> => {
      if (isSubmitted) return true;
      const rec = overrideRecord || responsesRef.current[questionId];
      if (!rec) return true;
      setSaveState('saving');
      try {
        const saved = await apiFetch<CbtResponseRecord>(
          `/api/exams/${encodeURIComponent(exam.id)}/cbt-responses/${encodeURIComponent(questionId)}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              response_json: rec.response_json,
              answer_html: rec.answer_html,
              audio_file_id: rec.audio_file_id,
              audio_file_url: rec.audio_file_url,
              audio_file_name: rec.audio_file_name,
              audio_duration_sec: rec.audio_duration_sec,
              screen_rec_file_id: rec.screen_rec_file_id,
              screen_rec_file_url: rec.screen_rec_file_url,
              screen_rec_file_name: rec.screen_rec_file_name,
              screen_rec_duration_sec: rec.screen_rec_duration_sec,
              marked_for_review: rec.marked_for_review,
            }),
          },
        );
        dirtyIdsRef.current.delete(questionId);
        setResponses((prev) => {
          const cur = prev[questionId];
          // Avoid overwriting newer local edits made while network request was in flight
          if (cur && cur.updated_at && saved.updated_at && Date.parse(cur.updated_at) > Date.parse(saved.updated_at)) {
            return prev;
          }
          const next = { ...prev, [questionId]: saved };
          persistLocalBackup(next);
          return next;
        });
        setSaveState('saved');
        setLastSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
        return true;
      } catch {
        setSaveState('error');
        return false;
      }
    },
    [exam.id, isSubmitted, persistLocalBackup],
  );

  const flushDirtyResponses = useCallback(async () => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const ids = Array.from(dirtyIdsRef.current);
    if (ids.length === 0) return;
    await Promise.all(ids.map((qid) => saveSingleQuestion(qid)));
  }, [saveSingleQuestion]);

  const scheduleAutoSave = useCallback(
    (questionId: string) => {
      dirtyIdsRef.current.add(questionId);
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        void flushDirtyResponses();
      }, 3500);
    },
    [flushDirtyResponses],
  );

  // Flush any restored local dirty answers right after load
  useEffect(() => {
    if (!loading && session && dirtyIdsRef.current.size > 0 && !isSubmitted) {
      void flushDirtyResponses();
    }
  }, [loading, session, isSubmitted, flushDirtyResponses]);

  const updateQuestionLocal = useCallback(
    (questionId: string, updater: (cur: CbtResponseRecord) => CbtResponseRecord, saveImmediately = false) => {
      if (isSubmitted) return;
      const nowIso = new Date().toISOString();
      const base = responsesRef.current[questionId] || emptyResponseRecord(exam.id, currentUser.id, questionId);
      const updated = { ...updater(base), updated_at: nowIso };
      const nextMap = { ...responsesRef.current, [questionId]: updated };
      responsesRef.current = nextMap;
      setResponses(nextMap);
      persistLocalBackup(nextMap);

      if (saveImmediately) {
        dirtyIdsRef.current.delete(questionId);
        void saveSingleQuestion(questionId, updated);
      } else {
        scheduleAutoSave(questionId);
      }
    },
    [exam.id, currentUser.id, isSubmitted, persistLocalBackup, saveSingleQuestion, scheduleAutoSave],
  );

  const handleFinalSubmit = useCallback(
    async (isAuto = false) => {
      if (submitting || isSubmitted) return;
      setSubmitting(true);
      setSubmitError(null);
      try {
        await flushDirtyResponses();
        if (onBeforeFinalSubmit) {
          await onBeforeFinalSubmit().catch(() => {});
        }
        const savedSub = await apiFetch<Submission>(`/api/exams/${encodeURIComponent(exam.id)}/cbt-submit`, {
          method: 'POST',
        });
        setSubmission(savedSub);
        onSubmissionUpdated(savedSub);
        setConfirmSubmitOpen(false);
        try {
          window.localStorage.removeItem(backupStorageKey);
        } catch {
          // ignore
        }
        wsClient.broadcastFallback({
          type: 'submission:updated',
          targetRoles: ['teacher', 'admin'],
          examId: exam.id,
          studentId: currentUser.id,
          submission: savedSub,
        });
      } catch (err) {
        setSubmitError(
          err instanceof Error
            ? err.message
            : isAuto
              ? 'Auto-submit encountered an error. Click Submit CBT Exam immediately.'
              : 'Failed to submit CBT exam.',
        );
      } finally {
        setSubmitting(false);
      }
    },
    [
      submitting,
      isSubmitted,
      flushDirtyResponses,
      onBeforeFinalSubmit,
      exam.id,
      onSubmissionUpdated,
      backupStorageKey,
      currentUser.id,
    ],
  );

  // Stop any running media recorder cleanly on unmount
  const stopActiveStreams = useCallback(() => {
    if (recTickTimerRef.current) {
      window.clearInterval(recTickTimerRef.current);
      recTickTimerRef.current = null;
    }
    mediaStreamsRef.current.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    mediaStreamsRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopActiveStreams();
    };
  }, [stopActiveStreams]);

  // Auto-submit when timer hits 00:00 (standard end_time when not in late mode, or just before late deadline)
  useEffect(() => {
    if (loading || !session || isSubmitted || isWindowClosed || autoSubmitTriggeredRef.current) return;
    const shouldAutoSubmitNormal = !isLateSubmissionMode && isExamEnded;
    const shouldAutoSubmitLate = isLateSubmissionMode && remainingMs > 0 && remainingMs <= 2500;
    if (shouldAutoSubmitNormal || shouldAutoSubmitLate) {
      autoSubmitTriggeredRef.current = true;
      void handleFinalSubmit(true);
    }
  }, [
    loading,
    session,
    isSubmitted,
    isWindowClosed,
    isLateSubmissionMode,
    isExamEnded,
    remainingMs,
    handleFinalSubmit,
  ]);

  // Recording helpers for subjective answers
  async function startSubjectiveRecording(questionId: string, mode: 'audio' | 'screen') {
    if (recMode !== 'none' || isSubmitted || uploadingMediaType) return;
    setMediaError(null);
    try {
      const streams: MediaStream[] = [];
      let combinedStream: MediaStream;
      let options: MediaRecorderOptions;

      if (mode === 'audio') {
        const mic = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        streams.push(mic);
        combinedStream = mic;
        options = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 }
          : MediaRecorder.isTypeSupported('audio/webm')
            ? { mimeType: 'audio/webm', audioBitsPerSecond: 32000 }
            : {};
      } else {
        if (!navigator.mediaDevices.getDisplayMedia) {
          setMediaError('Screen recording is not supported in this browser.');
          return;
        }
        const screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 12, max: 15 }, width: { max: 1280 }, height: { max: 720 } },
          audio: false,
        });
        streams.push(screenStream);
        let micStream: MediaStream | null = null;
        try {
          micStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true },
          });
          streams.push(micStream);
        } catch {
          // optional mic audio
        }
        const tracks = [
          ...screenStream.getVideoTracks(),
          ...(micStream ? micStream.getAudioTracks() : []),
        ];
        combinedStream = new MediaStream(tracks);
        options = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
          ? { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 450000, audioBitsPerSecond: 32000 }
          : MediaRecorder.isTypeSupported('video/webm')
            ? { mimeType: 'video/webm', videoBitsPerSecond: 450000 }
            : {};

        const vidTrack = screenStream.getVideoTracks()[0];
        if (vidTrack) {
          vidTrack.onended = () => {
            if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
              mediaRecorderRef.current.stop();
            }
          };
        }
      }

      mediaStreamsRef.current = streams;
      recChunksRef.current = [];
      const recorder = new MediaRecorder(combinedStream, options);
      mediaRecorderRef.current = recorder;
      recStartedMsRef.current = Date.now();
      setRecElapsedSec(0);
      setRecQuestionId(questionId);
      setRecMode(mode);

      recTickTimerRef.current = window.setInterval(() => {
        setRecElapsedSec(Math.floor((Date.now() - recStartedMsRef.current) / 1000));
      }, 500);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        const durationSec = Math.max(1, Math.round((Date.now() - recStartedMsRef.current) / 1000));
        stopActiveStreams();
        setRecMode('none');
        setRecQuestionId(null);

        const mimeType = recorder.mimeType || (mode === 'audio' ? 'audio/webm' : 'video/webm');
        const blob = new Blob(recChunksRef.current, { type: mimeType });
        recChunksRef.current = [];
        if (blob.size === 0) return;

        if (blob.size > MAX_MEDIA_BYTES) {
          setMediaError('Recording exceeds the 10 MB limit. Please record a shorter explanation.');
          return;
        }

        const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
        const qIdx = (session?.questions.findIndex((item) => item.id === questionId) ?? 0) + 1;
        const fileName =
          mode === 'audio'
            ? `${currentUser.candidate_or_staff_id || currentUser.id}_Q${qIdx}_voice.${ext}`
            : `${currentUser.candidate_or_staff_id || currentUser.id}_Q${qIdx}_screen.${ext}`;

        setUploadingMediaType(mode);
        setUploadPercent(5);
        try {
          const base64Data = await fileToBase64(blob);
          const uploaded = await uploadFileWithProgress({
            fileName,
            mimeType,
            base64Data,
            folderPath: `exams/${exam.exam_code}/CBT_Responses/${currentUser.id}`,
            onProgress: (pct) => setUploadPercent(pct),
          });

          updateQuestionLocal(
            questionId,
            (cur) =>
              mode === 'audio'
                ? {
                    ...cur,
                    audio_file_id: uploaded.fileId,
                    audio_file_url: uploaded.viewUrl || uploaded.directUrl,
                    audio_file_name: fileName,
                    audio_duration_sec: durationSec,
                  }
                : {
                    ...cur,
                    screen_rec_file_id: uploaded.fileId,
                    screen_rec_file_url: uploaded.viewUrl || uploaded.directUrl,
                    screen_rec_file_name: fileName,
                    screen_rec_duration_sec: durationSec,
                  },
            true,
          );
        } catch (err) {
          setMediaError(err instanceof Error ? err.message : 'Failed to upload recording');
        } finally {
          setUploadingMediaType(null);
          setUploadPercent(0);
        }
      };

      recorder.start(1000);
    } catch (err) {
      stopActiveStreams();
      setRecMode('none');
      setRecQuestionId(null);
      setMediaError(
        err instanceof Error
          ? err.message
          : mode === 'audio'
            ? 'Microphone permission denied.'
            : 'Screen recording permission denied.',
      );
    }
  }

  function stopSubjectiveRecording() {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  }

  // Computed counts for palette & confirmation modal
  const summaryCounts = useMemo(() => {
    const qs = session?.questions || [];
    let answered = 0;
    let marked = 0;
    let answeredAndMarked = 0;
    let unanswered = 0;
    for (const q of qs) {
      const r = responses[q.id];
      const isAns = isQuestionAnswered(q, r);
      const isMark = Boolean(r?.marked_for_review);
      if (isAns && isMark) answeredAndMarked += 1;
      else if (isAns) answered += 1;
      else if (isMark) marked += 1;
      else unanswered += 1;
    }
    return { total: qs.length, answered, marked, answeredAndMarked, unanswered };
  }, [session?.questions, responses]);

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 space-y-4">
        <div className="h-8 w-56 rounded-lg ec-shimmer" />
        <div className="h-44 w-full rounded-xl ec-shimmer" />
        <div className="h-24 w-full rounded-xl ec-shimmer" />
      </div>
    );
  }

  if (loadError || !session) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-center space-y-3">
        <ShieldAlert className="w-9 h-9 text-red-600 mx-auto" />
        <h2 className="font-display font-bold text-lg text-slate-900">Unable to Open CBT Session</h2>
        <p className="text-sm text-red-700">{loadError || 'CBT exam blueprint could not be loaded.'}</p>
        <button
          type="button"
          onClick={() => onExitRoom(submission)}
          className="min-h-[42px] px-5 rounded-lg bg-[var(--ec-primary)] text-[var(--ec-on-primary)] text-sm font-semibold"
        >
          Return to Dashboard
        </button>
      </div>
    );
  }

  if (session.questions.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
        <p className="text-sm text-slate-600">No CBT questions have been published for this examination yet.</p>
        <button
          type="button"
          onClick={() => onExitRoom(submission)}
          className="min-h-[42px] px-5 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700"
        >
          Return to Dashboard
        </button>
      </div>
    );
  }

  // Submitted Read-Only Screen
  if (isSubmitted) {
    const canViewScore = Boolean(exam.results_returned || submission?.result_returned);
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 max-w-2xl mx-auto space-y-5">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-display font-bold text-xl text-[var(--ec-secondary-text)]">
              CBT Examination Submitted
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Your responses are locked and recorded
              {submission?.submitted_at
                ? ` at ${new Date(submission.submitted_at).toLocaleString([], {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}`
                : ''}
              .
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-4 text-sm">
          <div>
            <p className="text-xs text-slate-500">Questions Answered</p>
            <p className="font-bold text-slate-900 tabular-nums">
              {summaryCounts.answered + summaryCounts.answeredAndMarked} / {summaryCounts.total}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Maximum Marks</p>
            <p className="font-bold text-slate-900 tabular-nums">{session.total_possible_marks}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Result Status</p>
            <p className="font-bold text-[var(--ec-primary-text)] tabular-nums">
              {canViewScore && submission?.total_marks !== null && submission?.total_marks !== undefined
                ? `${submission.total_marks} / ${session.total_possible_marks}`
                : 'Evaluation Pending Release'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {canViewScore && submission?.checked_sheet_file_id && (
            <button
              type="button"
              onClick={() => setViewingEvaluatedPdf(true)}
              className="min-h-[44px] px-5 rounded-lg bg-[var(--ec-tab-active-bg)] text-[var(--ec-tab-active-text)] text-sm font-semibold flex items-center gap-2"
            >
              <Eye className="w-4 h-4" />
              <span>View Evaluated Q&amp;A PDF</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onExitRoom(submission)}
            className="min-h-[44px] px-5 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-sm font-semibold"
          >
            Return to Dashboard
          </button>
        </div>

        {viewingEvaluatedPdf && submission?.checked_sheet_file_id && (
          <div className="fixed inset-0 z-50 bg-slate-900/65 flex items-center justify-center sm:p-4">
            <div className="bg-white w-full h-full sm:h-[90vh] sm:max-w-4xl sm:rounded-xl flex flex-col overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h3 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                    Evaluated Q&amp;A Report · {exam.exam_name}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Total Score: {submission.total_marks ?? '—'} / {session.total_possible_marks}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setViewingEvaluatedPdf(false)}
                  className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="flex-1 p-3 overflow-hidden">
                <PdfViewer
                  fileId={submission.checked_sheet_file_id}
                  title={`${exam.exam_code} Evaluated Q&A`}
                  allowDownload
                />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  const safeIndex = Math.min(Math.max(0, activeIndex), session.questions.length - 1);
  const currentQuestion = session.questions[safeIndex];
  const currentResponse =
    responses[currentQuestion.id] || emptyResponseRecord(exam.id, currentUser.id, currentQuestion.id);

  const qMediaSrc = currentQuestion.media_file_id
    ? getAuthorizedFileUrl(currentQuestion.media_file_id)
    : currentQuestion.media_url || null;

  const isRecordingHere = recMode !== 'none' && recQuestionId === currentQuestion.id;

  // Anti-copy/paste event interceptors
  const antiCheatProps: React.HTMLAttributes<HTMLDivElement> = disableCopyPaste
    ? {
        onCopy: (e) => {
          e.preventDefault();
          triggerAntiCheatToast();
        },
        onCut: (e) => {
          e.preventDefault();
          triggerAntiCheatToast();
        },
        onPaste: (e) => {
          e.preventDefault();
          triggerAntiCheatToast();
        },
        onContextMenu: (e) => {
          e.preventDefault();
          triggerAntiCheatToast();
        },
        onDrop: (e) => {
          e.preventDefault();
          triggerAntiCheatToast();
        },
        onDragStart: (e) => {
          e.preventDefault();
        },
        onKeyDown: (e) => {
          if ((e.ctrlKey || e.metaKey) && ['c', 'v', 'x', 'a'].includes(e.key.toLowerCase())) {
            const target = e.target as HTMLElement | null;
            const isSelectAllInInput =
              e.key.toLowerCase() === 'a' &&
              target &&
              (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
            if (!isSelectAllInInput) {
              e.preventDefault();
              triggerAntiCheatToast();
            }
          }
        },
      }
    : {};

  function goToQuestion(idx: number) {
    if (idx < 0 || idx >= session!.questions.length) return;
    if (dirtyIdsRef.current.has(currentQuestion.id)) {
      void saveSingleQuestion(currentQuestion.id);
    }
    setActiveIndex(idx);
    setMobilePaletteOpen(false);
  }

  function handleClearCurrentResponse() {
    updateQuestionLocal(
      currentQuestion.id,
      (cur) => ({
        ...cur,
        response_json: {
          ...(cur.response_json?.option_order ? { option_order: cur.response_json.option_order } : {}),
          ...(cur.response_json?.right_order ? { right_order: cur.response_json.right_order } : {}),
        },
        answer_html: null,
      }),
      true,
    );
  }

  function handleSaveAndNext() {
    void saveSingleQuestion(currentQuestion.id);
    if (safeIndex < session!.questions.length - 1) {
      setActiveIndex(safeIndex + 1);
    } else {
      setConfirmSubmitOpen(true);
    }
  }

  function renderPaletteContent() {
    return (
      <div className="space-y-4">
        {/* Legend */}
        <div className="grid grid-cols-2 gap-1.5 text-[11px] bg-slate-50 border border-slate-200 rounded-lg p-2.5">
          <div className="flex items-center gap-1.5 text-emerald-800 font-medium">
            <span className="w-5 h-5 rounded bg-emerald-600 text-white text-[10px] font-bold flex items-center justify-center">
              ✓
            </span>
            <span>Answered ({summaryCounts.answered})</span>
          </div>
          <div className="flex items-center gap-1.5 text-amber-800 font-medium">
            <span className="w-5 h-5 rounded bg-amber-500 text-white text-[10px] font-bold flex items-center justify-center">
              ⚑
            </span>
            <span>Review ({summaryCounts.marked})</span>
          </div>
          <div className="flex items-center gap-1.5 text-indigo-800 font-medium">
            <span className="w-5 h-5 rounded bg-indigo-600 text-white text-[10px] font-bold flex items-center justify-center">
              !✓
            </span>
            <span>Ans + Rev ({summaryCounts.answeredAndMarked})</span>
          </div>
          <div className="flex items-center gap-1.5 text-slate-600 font-medium">
            <span className="w-5 h-5 rounded border border-slate-300 bg-white text-slate-600 text-[10px] font-bold flex items-center justify-center">
              ○
            </span>
            <span>Unanswered ({summaryCounts.unanswered})</span>
          </div>
        </div>

        {/* Section-grouped buttons */}
        <div className="space-y-3 max-h-[55vh] overflow-y-auto pr-1">
          {session!.sections.map((sec) => {
            const secQuestions = session!.questions
              .map((q, idx) => ({ q, idx }))
              .filter((item) => item.q.section_id === sec.id);
            if (secQuestions.length === 0) return null;
            return (
              <div key={sec.id} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-[var(--ec-secondary-text)] truncate">{sec.section_title}</span>
                  <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
                    +{sec.marks_per_question}m{sec.negative_marks > 0 ? ` / -${sec.negative_marks}` : ''}
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {secQuestions.map(({ q, idx }) => {
                    const r = responses[q.id];
                    const isAns = isQuestionAnswered(q, r);
                    const isMark = Boolean(r?.marked_for_review);
                    const isCurrent = idx === safeIndex;

                    let styleClass = 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50';
                    let symbol = '○';
                    let statusTitle = 'Not Answered';
                    if (isAns && isMark) {
                      styleClass = 'bg-indigo-600 text-white border border-indigo-700';
                      symbol = '!✓';
                      statusTitle = 'Answered & Marked for Review';
                    } else if (isAns) {
                      styleClass = 'bg-emerald-600 text-white border border-emerald-700';
                      symbol = '✓';
                      statusTitle = 'Answered';
                    } else if (isMark) {
                      styleClass = 'bg-amber-500 text-white border border-amber-600';
                      symbol = '⚑';
                      statusTitle = 'Marked for Review';
                    }

                    return (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => goToQuestion(idx)}
                        aria-current={isCurrent ? 'step' : undefined}
                        title={`Q${idx + 1}: ${statusTitle}`}
                        className={`min-h-[40px] rounded-lg text-xs font-bold tabular-nums flex flex-col items-center justify-center leading-tight transition-all ${styleClass} ${
                          isCurrent ? 'ring-2 ring-offset-1 ring-[var(--ec-primary)]' : ''
                        }`}
                      >
                        <span>{idx + 1}</span>
                        <span className="text-[9px] opacity-90 font-normal">{symbol}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => {
            setMobilePaletteOpen(false);
            setConfirmSubmitOpen(true);
          }}
          className="w-full min-h-[44px] rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-sm font-semibold flex items-center justify-center gap-2"
        >
          <Send className="w-4 h-4" />
          <span>Submit CBT Exam</span>
        </button>
      </div>
    );
  }

  return (
    <div {...antiCheatProps} className="space-y-4">
      {/* Top Status Strip */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="font-bold text-[var(--ec-secondary-text)] tabular-nums">
            Question {safeIndex + 1} of {session.questions.length}
          </span>
          <span className="text-slate-300">|</span>
          <span className="font-medium text-slate-700">{currentQuestion.section_title}</span>
          <span className="text-slate-300">|</span>
          <span className="text-slate-600 tabular-nums">
            Max Marks: <strong>{session.total_possible_marks}</strong>
          </span>
          {disableCopyPaste && (
            <span className="inline-flex items-center gap-1 text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5 font-medium">
              <Lock className="w-3 h-3" />
              <span>Copy/Paste Locked</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2.5 text-xs">
          {saveState === 'saving' && <span className="text-slate-500">Saving draft...</span>}
          {saveState === 'saved' && (
            <span className="text-emerald-700 font-medium tabular-nums">Saved {lastSavedAt || 'just now'}</span>
          )}
          {saveState === 'error' && (
            <span className="text-red-600 font-medium">Offline backup saved locally</span>
          )}

          <button
            type="button"
            onClick={() => setDesktopPaletteOpen((v) => !v)}
            className="hidden lg:inline-flex min-h-[36px] px-3 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 font-semibold items-center gap-1.5"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span>{desktopPaletteOpen ? 'Hide Palette' : 'Show Palette'}</span>
          </button>

          <button
            type="button"
            onClick={() => setMobilePaletteOpen(true)}
            className="lg:hidden min-h-[38px] px-3 rounded-lg border border-slate-300 text-slate-700 bg-white font-semibold flex items-center gap-1.5"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span className="tabular-nums">
              Palette ({summaryCounts.answered + summaryCounts.answeredAndMarked}/{summaryCounts.total})
            </span>
          </button>
        </div>
      </div>

      {antiCheatToast && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-900 flex items-center gap-2">
          <Lock className="w-4 h-4 shrink-0 text-amber-700" />
          <span>{antiCheatToast}</span>
        </div>
      )}

      {submitError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 flex items-center justify-between gap-3">
          <span>{submitError}</span>
          <button
            type="button"
            onClick={() => void handleFinalSubmit(false)}
            className="min-h-[34px] px-3 rounded-lg bg-red-600 text-white font-semibold shrink-0"
          >
            Retry Submit
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="flex flex-col lg:flex-row gap-5 items-start">
        {/* Question Card */}
        <div className="flex-1 w-full bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-5">
          {/* Question Meta Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-display font-bold text-base text-[var(--ec-secondary-text)] tabular-nums">
                Q{safeIndex + 1}
              </span>
              <span className="text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                {QUESTION_TYPE_LABELS[currentQuestion.question_type]}
              </span>
              <span className="text-xs font-semibold text-emerald-700 tabular-nums">
                +{currentQuestion.marks_per_question} Marks
              </span>
              {currentQuestion.negative_marks > 0 && (
                <span className="text-xs font-semibold text-red-600 tabular-nums">
                  −{currentQuestion.negative_marks} Negative
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() =>
                updateQuestionLocal(
                  currentQuestion.id,
                  (cur) => ({ ...cur, marked_for_review: !cur.marked_for_review }),
                  true,
                )
              }
              className={`min-h-[38px] px-3 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                currentResponse.marked_for_review
                  ? 'border-amber-500 bg-amber-50 text-amber-800'
                  : 'border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Flag className="w-3.5 h-3.5" />
              <span>{currentResponse.marked_for_review ? 'Marked for Review' : 'Mark for Review'}</span>
            </button>
          </div>

          {/* Prompt */}
          <div className={disableCopyPaste ? 'select-none' : ''}>
            <MathHtml
              html={currentQuestion.prompt_html}
              className="text-[15px] sm:text-base text-slate-900 leading-relaxed"
            />
          </div>

          {/* Optional Question Media */}
          {qMediaSrc && (
            <div className="border border-slate-200 rounded-xl p-3 bg-slate-50">
              {currentQuestion.media_type === 'video' ? (
                <video
                  src={qMediaSrc}
                  controls
                  controlsList="nodownload"
                  className="max-h-[340px] w-full rounded-lg bg-black"
                />
              ) : (
                <img
                  src={qMediaSrc}
                  alt={`Question ${safeIndex + 1} illustration`}
                  className="max-h-[360px] w-auto mx-auto rounded-lg object-contain"
                />
              )}
            </div>
          )}

          {/* Answer Input by Question Type */}
          <div className="space-y-3">
            {/* MCQ Single */}
            {currentQuestion.question_type === 'mcq_single' && (
              <div className={`space-y-2.5 ${disableCopyPaste ? 'select-none' : ''}`}>
                {currentQuestion.options.map((opt, oIdx) => {
                  const selected = currentResponse.response_json?.option_id === opt.id;
                  const letter = String.fromCharCode(65 + oIdx);
                  const optImgSrc = opt.image_file_id
                    ? getAuthorizedFileUrl(opt.image_file_id)
                    : opt.image_url || null;
                  return (
                    <label
                      key={opt.id}
                      className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors min-h-[52px] ${
                        selected
                          ? 'border-[var(--ec-primary)] bg-[var(--ec-primary-soft)]'
                          : 'border-slate-200 hover:border-slate-300 bg-white'
                      }`}
                    >
                      <input
                        type="radio"
                        name={`q_${currentQuestion.id}`}
                        checked={selected}
                        onChange={() =>
                          updateQuestionLocal(currentQuestion.id, (cur) => ({
                            ...cur,
                            response_json: { ...cur.response_json, option_id: opt.id },
                          }))
                        }
                        className="mt-1 w-4 h-4 accent-[var(--ec-primary)] shrink-0"
                      />
                      <span className="text-xs font-bold text-slate-500 mt-0.5 shrink-0">{letter}.</span>
                      <div className="flex-1 min-w-0 space-y-2">
                        {opt.html && <MathHtml html={opt.html} className="text-sm text-slate-900" />}
                        {optImgSrc && (
                          <img
                            src={optImgSrc}
                            alt={`Option ${letter} figure`}
                            className="max-h-40 rounded-lg border border-slate-200 bg-white object-contain"
                          />
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            {/* MCQ Multi */}
            {currentQuestion.question_type === 'mcq_multi' && (
              <div className={`space-y-2.5 ${disableCopyPaste ? 'select-none' : ''}`}>
                <p className="text-xs font-medium text-slate-500">Select all correct options:</p>
                {currentQuestion.options.map((opt, oIdx) => {
                  const selectedIds = currentResponse.response_json?.option_ids || [];
                  const selected = selectedIds.includes(opt.id);
                  const letter = String.fromCharCode(65 + oIdx);
                  const optImgSrc = opt.image_file_id
                    ? getAuthorizedFileUrl(opt.image_file_id)
                    : opt.image_url || null;
                  return (
                    <label
                      key={opt.id}
                      className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors min-h-[52px] ${
                        selected
                          ? 'border-[var(--ec-primary)] bg-[var(--ec-primary-soft)]'
                          : 'border-slate-200 hover:border-slate-300 bg-white'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={(e) => {
                          const nextIds = e.target.checked
                            ? Array.from(new Set([...selectedIds, opt.id]))
                            : selectedIds.filter((id) => id !== opt.id);
                          updateQuestionLocal(currentQuestion.id, (cur) => ({
                            ...cur,
                            response_json: { ...cur.response_json, option_ids: nextIds },
                          }));
                        }}
                        className="mt-1 w-4 h-4 accent-[var(--ec-primary)] shrink-0"
                      />
                      <span className="text-xs font-bold text-slate-500 mt-0.5 shrink-0">{letter}.</span>
                      <div className="flex-1 min-w-0 space-y-2">
                        {opt.html && <MathHtml html={opt.html} className="text-sm text-slate-900" />}
                        {optImgSrc && (
                          <img
                            src={optImgSrc}
                            alt={`Option ${letter} figure`}
                            className="max-h-40 rounded-lg border border-slate-200 bg-white object-contain"
                          />
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            {/* True / False */}
            {currentQuestion.question_type === 'true_false' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  { val: true, label: 'True' },
                  { val: false, label: 'False' },
                ].map((choice) => {
                  const selected = currentResponse.response_json?.boolean_val === choice.val;
                  return (
                    <button
                      key={String(choice.val)}
                      type="button"
                      onClick={() =>
                        updateQuestionLocal(currentQuestion.id, (cur) => ({
                          ...cur,
                          response_json: { ...cur.response_json, boolean_val: choice.val },
                        }))
                      }
                      className={`min-h-[54px] px-4 rounded-xl border text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                        selected
                          ? 'border-[var(--ec-primary)] bg-[var(--ec-primary-soft)] text-[var(--ec-primary-text)]'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <span>{choice.label}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Match the Following */}
            {currentQuestion.question_type === 'match' && (
              <div className={`space-y-4 ${disableCopyPaste ? 'select-none' : ''}`}>
                <div className="space-y-2.5">
                  {currentQuestion.options.map((leftItem, lIdx) => {
                    const rightOptions = currentQuestion.match_right_options || [];
                    const selectedRightId = currentResponse.response_json?.match_map?.[leftItem.id] || '';
                    const selectedRightObj = rightOptions.find((ro) => ro.id === selectedRightId);
                    return (
                      <div
                        key={leftItem.id}
                        className="border border-slate-200 rounded-xl p-3.5 bg-slate-50/70 grid grid-cols-1 md:grid-cols-12 gap-3 items-center"
                      >
                        <div className="md:col-span-5 flex items-start gap-2">
                          <span className="text-xs font-bold text-slate-500 mt-0.5 shrink-0">{lIdx + 1}.</span>
                          <MathHtml html={leftItem.html} className="text-sm text-slate-900" />
                        </div>

                        <div className="md:col-span-7 space-y-1.5">
                          <select
                            value={selectedRightId}
                            onChange={(e) => {
                              const val = e.target.value;
                              updateQuestionLocal(currentQuestion.id, (cur) => ({
                                ...cur,
                                response_json: {
                                  ...cur.response_json,
                                  match_map: {
                                    ...(cur.response_json?.match_map || {}),
                                    [leftItem.id]: val,
                                  },
                                },
                              }));
                            }}
                            className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900"
                          >
                            <option value="">-- Select matching option --</option>
                            {rightOptions.map((ro, rIdx) => {
                              const label = `${String.fromCharCode(65 + rIdx)}. ${stripHtmlToPlainText(ro.html).slice(0, 90) || `Option ${rIdx + 1}`}`;
                              return (
                                <option key={ro.id} value={ro.id}>
                                  {label}
                                </option>
                              );
                            })}
                          </select>
                          {selectedRightObj && (
                            <div className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700">
                              <MathHtml html={selectedRightObj.html} />
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {(currentQuestion.match_right_options?.length || 0) > 0 && (
                  <div className="border border-slate-200 rounded-xl p-3.5 bg-white space-y-2">
                    <p className="text-xs font-semibold text-slate-600">Column B Reference Options</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(currentQuestion.match_right_options || []).map((ro, rIdx) => (
                        <div key={ro.id} className="flex items-start gap-2 text-xs text-slate-800 bg-slate-50 rounded-lg px-2.5 py-2">
                          <span className="font-bold text-slate-500 shrink-0">{String.fromCharCode(65 + rIdx)}.</span>
                          <MathHtml html={ro.html} className="min-w-0 flex-1" />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Fill in the Blank */}
            {currentQuestion.question_type === 'fill_blank' && (
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5">Your Answer</label>
                <input
                  type="text"
                  value={currentResponse.response_json?.blank_text || ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateQuestionLocal(currentQuestion.id, (cur) => ({
                      ...cur,
                      response_json: { ...cur.response_json, blank_text: val },
                    }));
                  }}
                  placeholder="Type your exact answer here..."
                  className="w-full min-h-[46px] px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[var(--ec-primary)]"
                />
              </div>
            )}

            {/* Short / Long Subjective Answer */}
            {(currentQuestion.question_type === 'short_answer' || currentQuestion.question_type === 'long_answer') && (
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                    Written Response (Rich Text &amp; Mathematical Equations Supported)
                  </label>
                  <RichTextEditor
                    value={currentResponse.answer_html || ''}
                    onChange={(html) =>
                      updateQuestionLocal(currentQuestion.id, (cur) => ({
                        ...cur,
                        answer_html: html,
                      }))
                    }
                    disableCopyPaste={disableCopyPaste}
                    placeholder="Write your answer here. Click fx Insert Math to add equations or matrices..."
                    minHeightClass={currentQuestion.question_type === 'long_answer' ? 'min-h-[240px]' : 'min-h-[150px]'}
                  />
                </div>

                {/* Optional Audio / Screen Explanation Attachments */}
                <div className="border border-slate-200 rounded-xl p-3.5 bg-slate-50 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-700">
                        Optional Explanation Recordings (Voice Note / Screen Recording)
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Max 10 MB per recording. Saved directly with your answer for teacher review.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isRecordingHere ? (
                        <button
                          type="button"
                          onClick={stopSubjectiveRecording}
                          className="min-h-[40px] px-3.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold flex items-center gap-1.5 animate-pulse"
                        >
                          <Square className="w-3.5 h-3.5" />
                          <span className="tabular-nums">
                            Stop {recMode === 'audio' ? 'Voice' : 'Screen'} ({formatDuration(recElapsedSec)})
                          </span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={recMode !== 'none' || Boolean(uploadingMediaType)}
                            onClick={() => void startSubjectiveRecording(currentQuestion.id, 'audio')}
                            className="min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <Mic className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                            <span>{currentResponse.audio_file_id ? 'Re-record Voice Note' : 'Record Voice Note'}</span>
                          </button>

                          <button
                            type="button"
                            disabled={recMode !== 'none' || Boolean(uploadingMediaType)}
                            onClick={() => void startSubjectiveRecording(currentQuestion.id, 'screen')}
                            className="min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <Monitor className="w-3.5 h-3.5 text-[var(--ec-accent-text)]" />
                            <span>
                              {currentResponse.screen_rec_file_id ? 'Re-record Screen' : 'Record Screen'}
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {uploadingMediaType && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs text-slate-600">
                        <span>Uploading {uploadingMediaType === 'audio' ? 'voice note' : 'screen recording'}...</span>
                        <span className="tabular-nums font-semibold">{uploadPercent}%</span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-200 overflow-hidden">
                        <div
                          className="h-full bg-[var(--ec-primary)] transition-all"
                          style={{ width: `${uploadPercent}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {mediaError && <p className="text-xs text-red-600">{mediaError}</p>}

                  {/* Voice Note Preview */}
                  {currentResponse.audio_file_id && (
                    <div className="bg-white border border-slate-200 rounded-lg p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <Mic className="w-4 h-4 text-[var(--ec-primary-text)] shrink-0" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-800 truncate">
                            {currentResponse.audio_file_name || 'Voice Note'}
                          </p>
                          {currentResponse.audio_duration_sec ? (
                            <p className="text-[11px] text-slate-500 tabular-nums">
                              Duration: {formatDuration(currentResponse.audio_duration_sec)}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <audio
                          controls
                          src={getAuthorizedFileUrl(currentResponse.audio_file_id)}
                          className="h-9 max-w-[230px]"
                        />
                        <button
                          type="button"
                          aria-label="Remove voice note"
                          onClick={() =>
                            updateQuestionLocal(
                              currentQuestion.id,
                              (cur) => ({
                                ...cur,
                                audio_file_id: null,
                                audio_file_url: null,
                                audio_file_name: null,
                                audio_duration_sec: null,
                              }),
                              true,
                            )
                          }
                          className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 text-red-600 hover:bg-red-50 flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Screen Recording Preview */}
                  {currentResponse.screen_rec_file_id && (
                    <div className="bg-white border border-slate-200 rounded-lg p-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Video className="w-4 h-4 text-[var(--ec-accent-text)] shrink-0" />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-800 truncate">
                              {currentResponse.screen_rec_file_name || 'Screen Recording'}
                            </p>
                            {currentResponse.screen_rec_duration_sec ? (
                              <p className="text-[11px] text-slate-500 tabular-nums">
                                Duration: {formatDuration(currentResponse.screen_rec_duration_sec)}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label="Remove screen recording"
                          onClick={() =>
                            updateQuestionLocal(
                              currentQuestion.id,
                              (cur) => ({
                                ...cur,
                                screen_rec_file_id: null,
                                screen_rec_file_url: null,
                                screen_rec_file_name: null,
                                screen_rec_duration_sec: null,
                              }),
                              true,
                            )
                          }
                          className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 text-red-600 hover:bg-red-50 flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <video
                        controls
                        src={getAuthorizedFileUrl(currentResponse.screen_rec_file_id)}
                        className="max-h-[240px] w-full rounded bg-black"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Navigation Footer */}
          <div className="border-t border-slate-200 pt-4 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safeIndex === 0}
                onClick={() => goToQuestion(safeIndex - 1)}
                className="min-h-[42px] px-3.5 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-1"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Previous</span>
              </button>

              <button
                type="button"
                onClick={handleClearCurrentResponse}
                className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-xs font-medium text-slate-600 hover:bg-slate-50 flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear Response</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSaveAndNext}
                className="min-h-[42px] px-4 rounded-lg bg-[var(--ec-tab-active-bg)] hover:opacity-95 text-[var(--ec-tab-active-text)] text-sm font-semibold flex items-center gap-1.5"
              >
                <Save className="w-4 h-4" />
                <span>
                  {safeIndex < session.questions.length - 1 ? 'Save & Next' : 'Save & Review Submit'}
                </span>
                {safeIndex < session.questions.length - 1 && <ChevronRight className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>

        {/* Desktop Sticky Palette */}
        {desktopPaletteOpen && (
          <aside className="hidden lg:block w-72 shrink-0 bg-white border border-slate-200 rounded-xl p-4 sticky top-20">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-display font-bold text-sm text-[var(--ec-secondary-text)]">Question Palette</h3>
              <span className="text-xs text-slate-500 tabular-nums">
                {summaryCounts.answered + summaryCounts.answeredAndMarked}/{summaryCounts.total}
              </span>
            </div>
            {renderPaletteContent()}
          </aside>
        )}
      </div>

      {/* Mobile Bottom Drawer Palette */}
      {mobilePaletteOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-end lg:hidden">
          <div className="bg-white w-full rounded-t-2xl p-4 max-h-[85vh] overflow-y-auto space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h3 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">Question Palette</h3>
              <button
                type="button"
                onClick={() => setMobilePaletteOpen(false)}
                className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderPaletteContent()}
          </div>
        </div>
      )}

      {/* Final Submit Confirmation Modal */}
      {confirmSubmitOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/65 flex items-center justify-center p-4"
        >
          <div className="bg-white w-full max-w-md rounded-2xl border border-slate-200 shadow-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display font-bold text-lg text-[var(--ec-secondary-text)]">
                  Submit CBT Examination?
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Once submitted, all answers are locked and cannot be edited.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmSubmitOpen(false)}
                className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5 bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-center">
              <div>
                <p className="text-lg font-bold text-emerald-700 tabular-nums">
                  {summaryCounts.answered + summaryCounts.answeredAndMarked}
                </p>
                <p className="text-[11px] text-slate-600">Answered</p>
              </div>
              <div>
                <p className="text-lg font-bold text-amber-700 tabular-nums">
                  {summaryCounts.marked + summaryCounts.answeredAndMarked}
                </p>
                <p className="text-[11px] text-slate-600">Marked</p>
              </div>
              <div>
                <p className="text-lg font-bold text-slate-700 tabular-nums">{summaryCounts.unanswered}</p>
                <p className="text-[11px] text-slate-600">Unanswered</p>
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs text-slate-600">
              <Clock className="w-4 h-4 text-[var(--ec-accent-text)] shrink-0" />
              <span>
                Time remaining: <strong className="tabular-nums">{formatDuration(Math.floor(remainingMs / 1000))}</strong>
              </span>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmSubmitOpen(false)}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700"
              >
                Continue Reviewing
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleFinalSubmit(false)}
                className="min-h-[42px] px-5 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-sm font-semibold disabled:opacity-60"
              >
                {submitting ? 'Submitting...' : 'Confirm & Submit'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
