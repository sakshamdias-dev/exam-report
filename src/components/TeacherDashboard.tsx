import React, { useEffect, useRef, useState } from 'react';
import {
  PlusCircle,
  ClipboardList,
  MessageSquare,
  Video,
  Menu,
  X,
  LogOut,
  Upload,
  Eye,
  Edit3,
  FileCheck,
  Download,
  Send,
  Plus,
  Trash2,
  Monitor,
  Camera,
  Mic,
  Volume2,
  VolumeX,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Users,
  AlertTriangle,
  Bell,
  Shuffle,
  Clock,
  Lock,
  Laptop,
  FileText,
  Shield,
  Film,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import {
  apiFetch,
  fetchFileBase64Cached,
  fetchInstitutionRegistry,
  fileToBase64,
  getAuthorizedFileUrl,
  loadActiveRouteState,
  saveActiveRouteState,
  uploadFileWithProgress,
} from '../lib/api.ts';
import {
  compressQuestionPaperPdf,
  formatBytesReadable,
  type PdfCompressionPreset,
} from '../lib/pdfCompressor.ts';
import { generateCbtEvaluatedQaPdf } from '../lib/pdfTools.ts';
import { wsClient } from '../lib/wsClient.ts';
import {
  getRtcConfig,
  pollExamSignals,
  sendExamSignal,
  type ProctorCapabilities,
  type TrackRole,
  type WebRtcSignalPayload,
} from '../lib/webrtc.ts';
import { BrandLogo } from './BrandLogo.tsx';
import {
  CbtExamBuilder,
  createDefaultCbtSection,
  mapBlueprintToDraft,
  type CbtSectionDraft,
} from './CbtExamBuilder.tsx';
import { CbtExamWizardModal } from './CbtExamWizardModal.tsx';
import { CbtReviewModal } from './CbtReviewModal.tsx';
import { DeleteExamModal } from './DeleteExamModal.tsx';
import { DoubtsChat } from './DoubtsChat.tsx';
import { OnlineExamChecker } from './OnlineExamChecker.tsx';
import { PdfViewer } from './PdfViewer.tsx';
import { ProctorRecordingPlayerModal } from './ProctorRecordingPlayerModal.tsx';
import type {
  CbtReviewPayload,
  CbtSectionBlueprint,
  CutoffPolicy,
  Exam,
  ExamGroup,
  ExamMode,
  ExamQuestionSet,
  ExamStudentAssignment,
  InstitutionRegistryPayload,
  ProctorWarning,
  ProctorWarningSeverity,
  QPQuestionPart,
  QPStructureMode,
  ScheduleMode,
  StudentGroup,
  Submission,
  UserProfile,
} from '../types.ts';

interface TeacherDashboardProps {
  currentUser: UserProfile;
  onLogout: () => void;
}

type TeacherTab = 'create' | 'exams' | 'doubts' | 'proctor';

function toLocalDateInput(iso?: string): string {
  if (!iso) return new Date().toISOString().slice(0, 10);
  return iso.slice(0, 10);
}

function toLocalTimeInput(iso?: string): string {
  if (!iso) return '09:00';
  const d = new Date(iso);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function toLocalDatetimeInput(iso?: string | null, offsetHours = 0): string {
  const d = iso ? new Date(iso) : new Date(Date.now() + offsetHours * 3600_000);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const WARNING_PRESETS = [
  'Keep your face visible in the camera',
  'Tab switching detected — stay on the exam screen',
  'Unauthorized material or person detected',
  'Microphone/screen share must remain active',
];

export const TeacherDashboard: React.FC<TeacherDashboardProps> = ({
  currentUser,
  onLogout,
}) => {
  const savedRoute = loadActiveRouteState(currentUser.id);
  const [activeTab, setActiveTabState] = useState<TeacherTab>(() => {
    const t = savedRoute.teacherTab;
    return t === 'create' || t === 'exams' || t === 'doubts' || t === 'proctor' ? t : 'exams';
  });
  const setActiveTab = (tab: TeacherTab) => {
    setActiveTabState(tab);
    saveActiveRouteState(currentUser.id, { teacherTab: tab });
  };
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [exams, setExams] = useState<Exam[]>([]);
  const [teachers, setTeachers] = useState<UserProfile[]>([]);
  const [students, setStudents] = useState<UserProfile[]>([]);
  const [groups, setGroups] = useState<StudentGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Exam filtering & pagination
  const [examPage, setExamPage] = useState(0);
  const [viewClassFilter, setViewClassFilter] = useState('all');
  const [viewSubjectFilter, setViewSubjectFilter] = useState('all');
  const EXAMS_PER_PAGE = 8;

  // Fullscreen CBT Exam Wizard Modal
  const [cbtWizardOpen, setCbtWizardOpen] = useState(false);
  const [cbtWizardExam, setCbtWizardExam] = useState<Exam | null>(null);

  // Create / Edit Exam Form
  const [editingExamId, setEditingExamId] = useState<string | null>(null);
  const [examMode, setExamMode] = useState<ExamMode>('paper');
  const [disableCopyPaste, setDisableCopyPaste] = useState<boolean>(true);
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>('fixed');
  const [availableFrom, setAvailableFrom] = useState<string>(() => toLocalDatetimeInput(null, 0));
  const [availableUntil, setAvailableUntil] = useState<string>(() => toLocalDatetimeInput(null, 48));
  const [durationMinutes, setDurationMinutes] = useState<string>('60');
  const [cutoffPolicy, setCutoffPolicy] = useState<CutoffPolicy>('hard_cutoff');
  const [requireEntireScreen, setRequireEntireScreen] = useState<boolean>(true);
  const [recordProctoring, setRecordProctoring] = useState<boolean>(true);
  const [allowMobileExams, setAllowMobileExams] = useState<boolean>(true);
  const [registry, setRegistry] = useState<InstitutionRegistryPayload | null>(null);
  const [customSubjectMode, setCustomSubjectMode] = useState(false);
  const [cbtSections, setCbtSections] = useState<CbtSectionDraft[]>(() => [createDefaultCbtSection(0)]);
  const [loadingCbtBlueprint, setLoadingCbtBlueprint] = useState(false);
  const [examCode, setExamCode] = useState(`EXM-${Math.floor(1000 + Math.random() * 9000)}`);
  const [examName, setExamName] = useState('');
  const [examClassName, setExamClassName] = useState('');
  const [examSubjectName, setExamSubjectName] = useState('');
  const [examDate, setExamDate] = useState(new Date().toISOString().slice(0, 10));
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('10:00');
  const [subWindowMins, setSubWindowMins] = useState('5');
  const [qpFileId, setQpFileId] = useState<string | null>(null);
  const [questionSets, setQuestionSets] = useState<ExamQuestionSet[]>([]);
  const [qpStructureMode, setQpStructureMode] = useState<QPStructureMode>('shared');
  const [activeStructSetIdx, setActiveStructSetIdx] = useState(0);
  const [uploadingQp, setUploadingQp] = useState(false);
  const [uploadingSetIdx, setUploadingSetIdx] = useState<number | null>(null);
  const [qpPreset, setQpPreset] = useState<PdfCompressionPreset>('balanced');
  const [pendingQpFile, setPendingQpFile] = useState<{
    file: File;
    replaceIndex?: number;
    preset: PdfCompressionPreset;
    autoEnabledBalanced: boolean;
    optimizing: boolean;
    uploading: boolean;
    progressPercent: number;
    progressLabel: string;
    result?: {
      blobUrl: string;
      base64Data: string;
      fileName: string;
      originalBytes: number;
      compressedBytes: number;
      savedPercent: number;
      pageCount: number;
      keptOriginal: boolean;
    };
  } | null>(null);
  const [previewCompressedModalOpen, setPreviewCompressedModalOpen] = useState(false);
  const [qpStructure, setQpStructure] = useState<QPQuestionPart[]>([]);
  const [examinerId, setExaminerId] = useState(currentUser.id);
  const [multiExaminerEnabled, setMultiExaminerEnabled] = useState(false);
  const [examGroups, setExamGroups] = useState<ExamGroup[]>([]);
  const [splitGroupCount, setSplitGroupCount] = useState(2);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [classFilter, setClassFilter] = useState('all');
  const [newGroupName, setNewGroupName] = useState('');
  const [savingExam, setSavingExam] = useState(false);
  const [reshufflingExamId, setReshufflingExamId] = useState<string | null>(null);
  const [deleteExamTarget, setDeleteExamTarget] = useState<Exam | null>(null);

  // View QP modal
  const [previewQpExam, setPreviewQpExam] = useState<Exam | null>(null);
  const [previewQpSetId, setPreviewQpSetId] = useState<string>('');

  // View Submissions modal
  const [submissionsExam, setSubmissionsExam] = useState<Exam | null>(null);
  const [submissionsList, setSubmissionsList] = useState<Submission[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [returningAll, setReturningAll] = useState(false);
  const [returningGroup, setReturningGroup] = useState(false);
  const [cbtBatchProgress, setCbtBatchProgress] = useState<{ percent: number; label: string } | null>(null);
  const [subsViewAllGroups, setSubsViewAllGroups] = useState(false);
  const [viewingAnswerSub, setViewingAnswerSub] = useState<Submission | null>(null);
  const [onlineCheckingSub, setOnlineCheckingSub] = useState<Submission | null>(null);
  const [cbtReviewStudentId, setCbtReviewStudentId] = useState<string | null>(null);
  const [recordingPlayerTarget, setRecordingPlayerTarget] = useState<{
    exam: Exam;
    studentId: string;
    studentName: string;
    candidateId?: string | null;
    submission?: Submission | null;
  } | null>(null);

  // Late Submission Override modal
  const [lateOverrideTarget, setLateOverrideTarget] = useState<{
    exam: Exam;
    studentId: string;
    studentName: string;
    candidateId?: string | null;
    assignment?: ExamStudentAssignment | null;
  } | null>(null);
  const [lateMode, setLateMode] = useState<'preset' | 'custom' | 'manual'>('preset');
  const [latePresetMins, setLatePresetMins] = useState(10);
  const [lateCustomDatetime, setLateCustomDatetime] = useState('');
  const [lateReason, setLateReason] = useState('');
  const [savingLateOverride, setSavingLateOverride] = useState(false);

  // Offline Check modal
  const [offlineSub, setOfflineSub] = useState<Submission | null>(null);
  const [offlineMarks, setOfflineMarks] = useState('');
  const [offlineFileId, setOfflineFileId] = useState<string | null>(null);
  const [uploadingOffline, setUploadingOffline] = useState(false);
  const [savingOffline, setSavingOffline] = useState(false);

  // Doubts Tab
  const [doubtsExamId, setDoubtsExamIdState] = useState(() => savedRoute.doubtsExamId || '');
  const setDoubtsExamId = (id: string) => {
    setDoubtsExamIdState(id);
    saveActiveRouteState(currentUser.id, { doubtsExamId: id });
  };
  const [doubtsStudentId, setDoubtsStudentId] = useState('');
  const [doubtsViewAllGroups, setDoubtsViewAllGroups] = useState(false);

  // Proctor Tab
  const [proctorExamId, setProctorExamIdState] = useState(() => savedRoute.proctorExamId || '');
  const setProctorExamId = (id: string) => {
    setProctorExamIdState(id);
    saveActiveRouteState(currentUser.id, { proctorExamId: id });
  };
  const [proctorStudentId, setProctorStudentId] = useState('');
  const [proctorViewAllGroups, setProctorViewAllGroups] = useState(false);
  const [proctorSubs, setProctorSubs] = useState<Submission[]>([]);
  const [proctorWarnings, setProctorWarnings] = useState<ProctorWarning[]>([]);
  const [warningMessage, setWarningMessage] = useState('');
  const [warningSeverity, setWarningSeverity] = useState<ProctorWarningSeverity>('info');
  const [sendingWarning, setSendingWarning] = useState(false);
  const [camStream, setCamStream] = useState<MediaStream | null>(null);
  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [proctorStatus, setProctorStatus] = useState<'idle' | 'awaiting' | 'connecting' | 'connected' | 'disconnected'>('idle');
  const [studentCaps, setStudentCaps] = useState<ProctorCapabilities | null>(null);
  const [proctorNonce, setProctorNonce] = useState(0);

  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const micAudioRef = useRef<HTMLAudioElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);

  const teacherClassAssignments = currentUser.class_assignments || [];
  const teacherAssignedClassNames = Array.from(
    new Set(
      [
        ...teacherClassAssignments.map((a) => a.class_id.trim()),
        currentUser.class_name?.trim() || '',
      ].filter(Boolean),
    ),
  ).sort((a, b) => a.localeCompare(b));

  async function loadData() {
    setLoading(true);
    setError(null);
    try {
      const [examList, teacherList, studentList, groupList, registryPayload] = await Promise.all([
        apiFetch<Exam[]>('/api/exams?limit=200'),
        apiFetch<UserProfile[]>('/api/users?role=teacher&limit=200'),
        apiFetch<UserProfile[]>('/api/users?role=student&limit=300'),
        apiFetch<StudentGroup[]>('/api/student-groups'),
        fetchInstitutionRegistry(currentUser.institution_id).catch(() => null),
      ]);
      setExams(examList);
      setTeachers(teacherList);
      setStudents(studentList);
      setGroups(groupList);
      if (registryPayload) setRegistry(registryPayload);

      setSubmissionsExam((prev) => (prev ? examList.find((e) => e.id === prev.id) || prev : null));
      setPreviewQpExam((prev) => (prev ? examList.find((e) => e.id === prev.id) || prev : null));

      if (!editingExamId && selectedStudentIds.length === 0 && studentList.length > 0) {
        const defaultCls = teacherAssignedClassNames[0] || '';
        if (defaultCls) {
          const matching = studentList.filter(
            (s) => (s.class_name || '').trim().toLowerCase() === defaultCls.toLowerCase(),
          );
          setExamClassName(defaultCls);
          setClassFilter(defaultCls);
          setSelectedStudentIds(
            matching.length > 0 ? matching.map((s) => s.id) : studentList.map((s) => s.id),
          );
          const mappedSub =
            teacherClassAssignments.find(
              (a) => a.class_id.trim().toLowerCase() === defaultCls.toLowerCase() && a.subject_id,
            )?.subject_id || '';
          if (mappedSub) setExamSubjectName(mappedSub);
        } else {
          setSelectedStudentIds(studentList.map((s) => s.id));
        }
      }
      if ((!doubtsExamId || !examList.some((e) => e.id === doubtsExamId)) && examList.length > 0) {
        setDoubtsExamId(examList[0].id);
      }
      if ((!proctorExamId || !examList.some((e) => e.id === proctorExamId)) && examList.length > 0) {
        setProctorExamId(examList[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load teacher workspace');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    const blobUrl = pendingQpFile?.result?.blobUrl;
    return () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [pendingQpFile?.result?.blobUrl]);

  // Live proctoring telemetry, late overrides, and submission updates
  useEffect(() => {
    const unsub = wsClient.subscribe((evt) => {
      if (evt.type === 'proctor:update' || evt.type === 'submission:updated') {
        const sub = evt.submission as Submission | undefined;
        if (!sub) return;
        setSubmissionsList((prev) =>
          prev.map((item) => (item.student_id === sub.student_id ? { ...item, ...sub } : item)),
        );
        setProctorSubs((prev) =>
          prev.map((item) => (item.student_id === sub.student_id ? { ...item, ...sub } : item)),
        );
      } else if (evt.type === 'exam:late_override' && evt.assignment && evt.examId && evt.studentId) {
        const assignment = evt.assignment as ExamStudentAssignment;
        const examId = String(evt.examId);
        const studentId = String(evt.studentId);
        const applyAssignment = (ex: Exam): Exam => {
          if (ex.id !== examId) return ex;
          const prevList = ex.student_assignments || [];
          const has = prevList.some((a) => a.student_id === studentId);
          const nextList = has
            ? prevList.map((a) => (a.student_id === studentId ? { ...a, ...assignment } : a))
            : [...prevList, assignment];
          return { ...ex, student_assignments: nextList };
        };
        setExams((prev) => prev.map(applyAssignment));
        setSubmissionsExam((prev) => (prev ? applyAssignment(prev) : null));
      } else if (evt.type === 'exam:results_returned') {
        void loadData();
      }
    });
    return () => unsub();
  }, []);

  // Load & live-refresh submissions for Proctor Exam tab
  useEffect(() => {
    if (activeTab !== 'proctor' || !proctorExamId) return;
    wsClient.joinExamRoom(proctorExamId);

    const fetchSubs = () => {
      apiFetch<Submission[]>(`/api/exams/${encodeURIComponent(proctorExamId)}/submissions`)
        .then((list) => {
          setProctorSubs(list);
          if (list.length > 0 && !list.some((s) => s.student_id === proctorStudentId)) {
            setProctorStudentId(list[0].student_id);
          }
        })
        .catch(() => {});
    };

    fetchSubs();
    const timer = window.setInterval(() => {
      if (!wsClient.isNativeWsOpen()) {
        fetchSubs();
      }
    }, 8000);
    return () => clearInterval(timer);
  }, [activeTab, proctorExamId]);

  // Load & subscribe to proctoring warnings for the selected candidate
  useEffect(() => {
    if (activeTab !== 'proctor' || !proctorExamId || !proctorStudentId) {
      setProctorWarnings([]);
      return;
    }

    let active = true;
    const loadWarnings = () => {
      apiFetch<ProctorWarning[]>(
        `/api/exams/${encodeURIComponent(proctorExamId)}/warnings?student_id=${encodeURIComponent(proctorStudentId)}`,
      )
        .then((list) => {
          if (active) setProctorWarnings(list);
        })
        .catch(() => {});
    };

    loadWarnings();

    const unsub = wsClient.subscribe((evt) => {
      if (
        (evt.type === 'proctor:warning' || evt.type === 'proctor:warning_ack') &&
        evt.warning
      ) {
        const w = evt.warning as ProctorWarning;
        if (w.exam_id === proctorExamId && w.student_id === proctorStudentId) {
          setProctorWarnings((prev) => {
            const exists = prev.some((x) => x.id === w.id);
            return exists ? prev.map((x) => (x.id === w.id ? w : x)) : [...prev, w];
          });
        }
      }
    });

    const pollTimer = window.setInterval(() => {
      if (!wsClient.isNativeWsOpen()) loadWarnings();
    }, 6000);

    return () => {
      active = false;
      clearInterval(pollTimer);
      unsub();
    };
  }, [activeTab, proctorExamId, proctorStudentId]);

  async function handleSendProctorWarning(e?: React.FormEvent, overrideText?: string) {
    if (e) e.preventDefault();
    const msg = (overrideText ?? warningMessage).trim();
    if (!msg || !proctorExamId || !proctorStudentId || sendingWarning) return;

    setSendingWarning(true);
    setError(null);
    try {
      const created = await apiFetch<ProctorWarning>(
        `/api/exams/${encodeURIComponent(proctorExamId)}/warnings`,
        {
          method: 'POST',
          body: JSON.stringify({
            student_id: proctorStudentId,
            message: msg,
            severity: warningSeverity,
          }),
        },
      );
      setProctorWarnings((prev) => (prev.some((w) => w.id === created.id) ? prev : [...prev, created]));
      if (!overrideText) setWarningMessage('');
      wsClient.broadcastFallback({
        type: 'proctor:warning',
        targetUserId: proctorStudentId,
        examId: proctorExamId,
        studentId: proctorStudentId,
        warning: created,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send proctoring warning');
    } finally {
      setSendingWarning(false);
    }
  }

  // Attach MediaStreams to <video> and <audio> elements cleanly
  useEffect(() => {
    const el = camVideoRef.current;
    if (!el) return;
    el.srcObject = camStream;
    if (camStream) {
      el.play().catch(() => {});
    }
  }, [camStream, activeTab, proctorStudentId]);

  useEffect(() => {
    const el = screenVideoRef.current;
    if (!el) return;
    el.srcObject = screenStream;
    if (screenStream) {
      el.play().catch(() => {});
    }
  }, [screenStream, activeTab, proctorStudentId]);

  useEffect(() => {
    const el = micAudioRef.current;
    if (!el) return;
    el.srcObject = micStream;
    el.muted = micMuted;
    if (micStream) {
      el.play()
        .then(() => setAudioBlocked(false))
        .catch(() => setAudioBlocked(true));
    } else {
      setAudioBlocked(false);
    }
  }, [micStream, micMuted, activeTab, proctorStudentId]);

  // WebRTC receiver setup when teacher selects a student to proctor
  useEffect(() => {
    if (activeTab !== 'proctor' || !proctorExamId || !proctorStudentId) {
      if (pcRef.current) {
        pcRef.current.close();
        pcRef.current = null;
      }
      setCamStream(null);
      setMicStream(null);
      setScreenStream(null);
      setStudentCaps(null);
      setProctorStatus('idle');
      return;
    }

    let active = true;
    setCamStream(null);
    setMicStream(null);
    setScreenStream(null);
    setStudentCaps(null);
    setProctorStatus('awaiting');

    const streamSessionId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}_${Math.random().toString(36).slice(2)}`;

    const pc = new RTCPeerConnection(getRtcConfig());
    pcRef.current = pc;

    const pendingCandidates: RTCIceCandidateInit[] = [];
    const seenSignalIds = new Set<string>();
    let midRoles: Record<string, TrackRole> = {};
    let streamIds: { cam: string | null; screen: string | null } | null = null;
    let receivedAnyTrack = false;
    let offerReceived = false;
    let fallbackVideoCount = 0;

    const markSeen = (sigId?: unknown): boolean => {
      if (typeof sigId !== 'string' || !sigId) return true;
      if (seenSignalIds.has(sigId)) return false;
      seenSignalIds.add(sigId);
      if (seenSignalIds.size > 400) {
        const first = seenSignalIds.values().next().value;
        if (first) seenSignalIds.delete(first);
      }
      return true;
    };

    pc.ontrack = (event) => {
      receivedAnyTrack = true;
      const track = event.track;
      const mid = event.transceiver?.mid || '';
      const rawStreamId = event.streams?.[0]?.id || '';

      let role: TrackRole | undefined = mid ? midRoles[mid] : undefined;
      if (!role) {
        if (track.kind === 'audio') {
          role = 'mic';
        } else if (streamIds?.screen && rawStreamId === streamIds.screen) {
          role = 'screen';
        } else if (streamIds?.cam && rawStreamId === streamIds.cam) {
          role = 'cam';
        } else {
          role = fallbackVideoCount === 0 ? 'cam' : 'screen';
          fallbackVideoCount += 1;
        }
      }

      const wrapped = new MediaStream([track]);
      if (role === 'mic') {
        setMicStream(wrapped);
        track.onended = () => setMicStream(null);
      } else if (role === 'screen') {
        setScreenStream(wrapped);
        track.onended = () => setScreenStream(null);
      } else {
        setCamStream(wrapped);
        track.onended = () => setCamStream(null);
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendExamSignal({
          examId: proctorExamId,
          studentId: proctorStudentId,
          targetUserId: proctorStudentId,
          signalType: 'webrtc:signal',
          signal: { candidate: event.candidate.toJSON() },
        });
      }
    };

    const syncState = () => {
      const conn = pc.connectionState;
      const ice = pc.iceConnectionState;
      if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
        setProctorStatus('connected');
      } else if (conn === 'connecting' || ice === 'checking') {
        setProctorStatus('connecting');
      } else if (
        conn === 'failed' ||
        conn === 'disconnected' ||
        conn === 'closed' ||
        ice === 'failed' ||
        ice === 'disconnected' ||
        ice === 'closed'
      ) {
        setProctorStatus('disconnected');
      }
    };
    pc.onconnectionstatechange = syncState;
    pc.oniceconnectionstatechange = syncState;

    const sendStreamRequest = () => {
      sendExamSignal({
        examId: proctorExamId,
        studentId: proctorStudentId,
        targetUserId: proctorStudentId,
        signalType: 'webrtc:signal',
        signal: { requestStream: true, requestSessionId: streamSessionId },
      });
    };

    const handleStudentReady = (
      studentId: string,
      examId: unknown,
      capabilities: unknown,
      sigId?: unknown,
    ) => {
      if (!active) return;
      if (!markSeen(sigId)) return;
      if (studentId !== proctorStudentId || (examId && examId !== proctorExamId)) return;
      if (capabilities && typeof capabilities === 'object') {
        setStudentCaps(capabilities as ProctorCapabilities);
      }
      if (
        !offerReceived ||
        !receivedAnyTrack ||
        pc.connectionState === 'failed' ||
        pc.connectionState === 'disconnected'
      ) {
        sendStreamRequest();
      }
    };

    const handleSignalPayload = async (
      fromUserId: string,
      sig: WebRtcSignalPayload,
      sigId?: unknown,
    ) => {
      if (!active || fromUserId !== proctorStudentId) return;
      if (!markSeen(sigId)) return;

      const incomingCandidates: RTCIceCandidateInit[] = [
        ...(sig.candidate ? [sig.candidate] : []),
        ...(Array.isArray(sig.candidates) ? sig.candidates : []),
      ];

      try {
        if (sig.sdp) {
          offerReceived = true;
          if (sig.midRoles) midRoles = sig.midRoles;
          if (sig.streamIds) streamIds = sig.streamIds;
          if (sig.capabilities) setStudentCaps(sig.capabilities);
          setProctorStatus('connecting');

          await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
          while (pendingCandidates.length > 0) {
            const cand = pendingCandidates.shift();
            if (cand) {
              await pc.addIceCandidate(new RTCIceCandidate(cand));
            }
          }

          if (sig.sdp.type === 'offer') {
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            sendExamSignal({
              examId: proctorExamId,
              studentId: proctorStudentId,
              targetUserId: proctorStudentId,
              signalType: 'webrtc:signal',
              signal: {
                sdp: pc.localDescription ? pc.localDescription.toJSON() : answer,
              },
            });
          }
        }
        for (const cand of incomingCandidates) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          } else {
            pendingCandidates.push(cand);
          }
        }
      } catch {
        // ignore transient WebRTC errors
      }
    };

    const unsubSignal = wsClient.subscribe((evt) => {
      if (evt.type === 'webrtc:student_ready') {
        handleStudentReady(
          String(evt.studentId || ''),
          evt.examId,
          evt.capabilities,
          evt._sigId,
        );
        return;
      }
      if (evt.type !== 'webrtc:signal') return;
      const fromUserId = String(evt.fromUserId || '');
      const sig = (evt.signal || {}) as WebRtcSignalPayload;
      void handleSignalPayload(fromUserId, sig, evt._sigId);
    });

    // Request live WebRTC stream from the student and retry periodically until offer arrives
    sendStreamRequest();
    let retries = 0;
    const retryInterval = window.setInterval(() => {
      if (!active || offerReceived || receivedAnyTrack || retries >= 25) {
        clearInterval(retryInterval);
        return;
      }
      retries += 1;
      sendStreamRequest();
    }, 5000);

    // Guaranteed HTTPS REST signaling poll when native /ws socket is unavailable (e.g. Vercel serverless)
    let sinceMs = 0;
    let pollInFlight = false;
    const runRestPoll = async () => {
      if (!active || pollInFlight || wsClient.isNativeWsOpen()) return;
      pollInFlight = true;
      try {
        const res = await pollExamSignals({
          examId: proctorExamId,
          studentId: proctorStudentId,
          sinceMs,
        });
        let maxTs = sinceMs;
        for (const item of res.signals) {
          if (item.ts > maxTs) maxTs = item.ts;
          if (item.signalType === 'webrtc:student_ready') {
            handleStudentReady(item.studentId, item.examId, item.payload?.capabilities, item.id);
          } else if (item.signalType === 'webrtc:signal' && item.fromUserId === proctorStudentId) {
            await handleSignalPayload(item.fromUserId, item.payload, item.id);
          }
        }
        if (maxTs > 0) {
          sinceMs = Math.max(0, maxTs - 1500);
        } else if (res.serverTime > 0 && sinceMs === 0) {
          sinceMs = Math.max(0, res.serverTime - 5000);
        }
      } catch {
        // ignore transient poll errors
      } finally {
        pollInFlight = false;
      }
    };

    if (!wsClient.isNativeWsOpen()) {
      void runRestPoll();
    }
    const restPollInterval = window.setInterval(() => {
      void runRestPoll();
    }, 1000);

    return () => {
      active = false;
      clearInterval(retryInterval);
      clearInterval(restPollInterval);
      unsubSignal();
      sendExamSignal({
        examId: proctorExamId,
        studentId: proctorStudentId,
        targetUserId: proctorStudentId,
        signalType: 'webrtc:signal',
        signal: { closeStream: true, requestSessionId: streamSessionId },
      });
      pc.close();
      pcRef.current = null;
      setCamStream(null);
      setMicStream(null);
      setScreenStream(null);
    };
  }, [activeTab, proctorExamId, proctorStudentId, proctorNonce]);

  function nextSetLabel(existing: ExamQuestionSet[]): string {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (let i = 0; i < letters.length; i += 1) {
      const candidate = `Set ${letters[i]}`;
      if (!existing.some((s) => s.set_label.trim().toLowerCase() === candidate.toLowerCase())) {
        return candidate;
      }
    }
    return `Set ${existing.length + 1}`;
  }

  function applyExamClassSelection(cls: string) {
    setExamClassName(cls);
    if (cls.trim()) {
      setClassFilter(cls.trim());
      const matching = students
        .filter((s) => (s.class_name || '').trim().toLowerCase() === cls.trim().toLowerCase())
        .map((s) => s.id);
      setSelectedStudentIds(matching);
      const mappedSubject =
        teacherClassAssignments.find(
          (a) => a.class_id.trim().toLowerCase() === cls.trim().toLowerCase() && a.subject_id,
        )?.subject_id || '';
      if (mappedSubject) {
        setExamSubjectName(mappedSubject);
      }
    } else {
      setClassFilter('all');
      setSelectedStudentIds(students.map((s) => s.id));
    }
  }

  function resetCreateForm() {
    setEditingExamId(null);
    setExamMode('paper');
    setDisableCopyPaste(true);
    setCbtSections([createDefaultCbtSection(0)]);
    setExamCode(`EXM-${Math.floor(1000 + Math.random() * 9000)}`);
    setExamName('');
    const defaultCls = teacherAssignedClassNames[0] || '';
    setExamClassName(defaultCls);
    setClassFilter(defaultCls || 'all');
    const defaultSubj = defaultCls
      ? teacherClassAssignments.find(
          (a) => a.class_id.trim().toLowerCase() === defaultCls.toLowerCase() && a.subject_id,
        )?.subject_id || ''
      : '';
    setExamSubjectName(defaultSubj);
    setCustomSubjectMode(false);
    setExamDate(new Date().toISOString().slice(0, 10));
    setStartTime('09:00');
    setEndTime('10:00');
    setSubWindowMins('5');
    setScheduleMode('fixed');
    setAvailableFrom(toLocalDatetimeInput(null, 0));
    setAvailableUntil(toLocalDatetimeInput(null, 48));
    setDurationMinutes('60');
    setCutoffPolicy('hard_cutoff');
    setRequireEntireScreen(true);
    setRecordProctoring(true);
    setAllowMobileExams(true);
    setQpFileId(null);
    setQuestionSets([]);
    setQpStructureMode('shared');
    setActiveStructSetIdx(0);
    setQpStructure([]);
    setPendingQpFile((prev) => {
      if (prev?.result?.blobUrl) URL.revokeObjectURL(prev.result.blobUrl);
      return null;
    });
    setPreviewCompressedModalOpen(false);
    setExaminerId(currentUser.id);
    setMultiExaminerEnabled(false);
    setExamGroups([]);
    if (defaultCls) {
      const matching = students.filter(
        (s) => (s.class_name || '').trim().toLowerCase() === defaultCls.toLowerCase(),
      );
      setSelectedStudentIds(
        matching.length > 0 ? matching.map((s) => s.id) : students.map((s) => s.id),
      );
    } else {
      setSelectedStudentIds(students.map((s) => s.id));
    }
  }

  function openCbtWizard(examToEdit: Exam | null) {
    setCbtWizardExam(examToEdit);
    setCbtWizardOpen(true);
  }

  function startEditExam(ex: Exam) {
    if (ex.exam_mode === 'cbt') {
      openCbtWizard(ex);
      return;
    }
    setEditingExamId(ex.id);
    setExamMode('paper');
    setDisableCopyPaste(ex.disable_copy_paste !== false);
    setScheduleMode(ex.schedule_mode === 'flexible' ? 'flexible' : 'fixed');
    setAvailableFrom(toLocalDatetimeInput(ex.available_from || ex.start_time, 0));
    setAvailableUntil(toLocalDatetimeInput(ex.available_until || ex.end_time, 48));
    setDurationMinutes(String(ex.duration_minutes || 60));
    setCutoffPolicy(ex.cutoff_policy === 'full_duration' ? 'full_duration' : 'hard_cutoff');
    setRequireEntireScreen(ex.require_entire_screen !== false);
    setRecordProctoring(ex.record_proctoring !== false);
    setAllowMobileExams(ex.allow_mobile_exams !== false);
    setCbtSections([createDefaultCbtSection(0)]);
    setExamCode(ex.exam_code);
    setExamName(ex.exam_name);
    setExamClassName(ex.class_name || '');
    setExamSubjectName(ex.subject_name || '');
    setCustomSubjectMode(false);
    setClassFilter(ex.class_name || 'all');
    setPendingQpFile((prev) => {
      if (prev?.result?.blobUrl) URL.revokeObjectURL(prev.result.blobUrl);
      return null;
    });
    setPreviewCompressedModalOpen(false);
    setExamDate(toLocalDateInput(ex.exam_date));
    setStartTime(toLocalTimeInput(ex.start_time));
    setEndTime(toLocalTimeInput(ex.end_time));
    setSubWindowMins(String(ex.submission_window_mins ?? 5));
    setQpFileId(ex.qp_drive_file_id);
    const sets: ExamQuestionSet[] =
      ex.question_sets && ex.question_sets.length > 0
        ? ex.question_sets.map((s) => ({
            ...s,
            qp_structure: Array.isArray(s.qp_structure) ? s.qp_structure : [],
          }))
        : ex.qp_drive_file_id
          ? [
              {
                id: 'legacy-set-a',
                exam_id: ex.id,
                set_label: 'Set A',
                drive_file_id: ex.qp_drive_file_id,
                file_url: null,
                qp_structure: ex.qp_structure || [],
              },
            ]
          : [];
    setQuestionSets(sets);
    setQpStructureMode(ex.qp_structure_mode || 'shared');
    setActiveStructSetIdx(0);
    setQpStructure(ex.qp_structure || []);
    setExaminerId(ex.examiner_id || currentUser.id);
    setMultiExaminerEnabled(Boolean(ex.multi_examiner_enabled));
    setExamGroups(ex.groups || []);
    setSelectedStudentIds(ex.assigned_student_ids || []);
    setActiveTab('create');
  }

  async function runQpOptimization(
    file: File,
    preset: PdfCompressionPreset,
    autoEnabledBalanced: boolean,
    replaceIndex?: number,
  ) {
    setError(null);
    setPendingQpFile((prev) => {
      if (prev?.result?.blobUrl) URL.revokeObjectURL(prev.result.blobUrl);
      return {
        file,
        replaceIndex,
        preset,
        autoEnabledBalanced,
        optimizing: true,
        uploading: false,
        progressPercent: 5,
        progressLabel: 'Preparing PDF optimizer...',
      };
    });

    try {
      const compressed = await compressQuestionPaperPdf({
        file,
        preset,
        onProgress: (prog) => {
          setPendingQpFile((prev) =>
            prev && prev.file === file
              ? { ...prev, progressPercent: prog.percent, progressLabel: prog.phase }
              : prev,
          );
        },
      });
      const blobUrl = URL.createObjectURL(compressed.blob);
      setPendingQpFile((prev) => {
        if (!prev || prev.file !== file) {
          URL.revokeObjectURL(blobUrl);
          return prev;
        }
        return {
          ...prev,
          optimizing: false,
          progressPercent: 100,
          progressLabel: compressed.keptOriginal
            ? 'Kept original PDF ready for upload'
            : `Optimized ${compressed.pageCount} page(s) (-${compressed.savedPercent}%)`,
          result: {
            blobUrl,
            base64Data: compressed.base64Data,
            fileName: compressed.fileName,
            originalBytes: compressed.originalBytes,
            compressedBytes: compressed.compressedBytes,
            savedPercent: compressed.savedPercent,
            pageCount: compressed.pageCount,
            keptOriginal: compressed.keptOriginal,
          },
        };
      });
    } catch (err) {
      setPendingQpFile(null);
      setError(err instanceof Error ? err.message : 'PDF optimization failed');
    }
  }

  function handleAddQuestionSetPdf(e: React.ChangeEvent<HTMLInputElement>, replaceIndex?: number) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const isPdf = file.type.includes('pdf') || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      setError('Please choose a valid PDF file for the Question Paper.');
      return;
    }
    const autoEnabledBalanced = file.size > 2.5 * 1024 * 1024;
    const effectivePreset: PdfCompressionPreset = autoEnabledBalanced ? 'balanced' : qpPreset;
    if (autoEnabledBalanced && qpPreset !== 'balanced') {
      setQpPreset('balanced');
    }
    void runQpOptimization(file, effectivePreset, autoEnabledBalanced, replaceIndex);
  }

  async function confirmUploadPendingQp() {
    if (!pendingQpFile?.result || pendingQpFile.optimizing || pendingQpFile.uploading) return;
    const { replaceIndex, result } = pendingQpFile;
    if (typeof replaceIndex === 'number') {
      setUploadingSetIdx(replaceIndex);
    } else {
      setUploadingQp(true);
    }
    setPendingQpFile((prev) =>
      prev
        ? { ...prev, uploading: true, progressPercent: 5, progressLabel: 'Uploading optimized PDF to Drive...' }
        : prev,
    );
    setError(null);
    try {
      const existing = typeof replaceIndex === 'number' ? questionSets[replaceIndex] : undefined;
      const res = await uploadFileWithProgress({
        fileName: result.fileName,
        mimeType: 'application/pdf',
        base64Data: result.base64Data,
        folderPath: `exams/${examCode}/QuestionPapers`,
        updateFileId: existing?.drive_file_id || undefined,
        onProgress: (pct) => {
          setPendingQpFile((prev) =>
            prev
              ? { ...prev, progressPercent: pct, progressLabel: `Uploading to Drive (${pct}%)...` }
              : prev,
          );
        },
      });

      if (typeof replaceIndex === 'number') {
        setQuestionSets((prev) =>
          prev.map((item, idx) =>
            idx === replaceIndex
              ? { ...item, drive_file_id: res.fileId, file_url: res.directUrl || item.file_url || null }
              : item,
          ),
        );
        if (replaceIndex === 0) setQpFileId(res.fileId);
      } else {
        setQuestionSets((prev) => {
          const next = [
            ...prev,
            {
              id: `set_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              set_label: nextSetLabel(prev),
              drive_file_id: res.fileId,
              file_url: res.directUrl || null,
              qp_structure: qpStructure.map((q) => ({ ...q })),
            },
          ];
          if (next.length === 1) setQpFileId(res.fileId);
          return next;
        });
      }
      URL.revokeObjectURL(result.blobUrl);
      setPreviewCompressedModalOpen(false);
      setPendingQpFile(null);
      setNotice(
        `Uploaded ${result.fileName} (${formatBytesReadable(result.compressedBytes)}${
          result.savedPercent > 0 ? `, saved ${result.savedPercent}%` : ''
        }).`,
      );
    } catch (err) {
      setPendingQpFile((prev) => (prev ? { ...prev, uploading: false } : prev));
      setError(err instanceof Error ? err.message : 'Question Paper upload failed');
    } finally {
      setUploadingQp(false);
      setUploadingSetIdx(null);
    }
  }

  function discardPendingQp() {
    if (pendingQpFile?.result?.blobUrl) {
      URL.revokeObjectURL(pendingQpFile.result.blobUrl);
    }
    setPreviewCompressedModalOpen(false);
    setPendingQpFile(null);
  }

  function handleAutoSplitGroups(count: number) {
    if (selectedStudentIds.length === 0) return;
    const n = Math.max(2, Math.min(8, count));
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const nextGroups: ExamGroup[] = Array.from({ length: n }, (_, idx) => {
      const exIds = examGroups[idx]?.examiner_ids?.length
        ? examGroups[idx].examiner_ids
        : [teachers[idx % Math.max(1, teachers.length)]?.id || currentUser.id];
      return {
        id: `grp_${Date.now()}_${idx}`,
        group_name: `Group ${letters[idx] || idx + 1}`,
        examiner_id: exIds[0] || null,
        examiner_ids: exIds,
        student_ids: [],
        results_returned: false,
      };
    });
    selectedStudentIds.forEach((sid, idx) => {
      nextGroups[idx % n].student_ids.push(sid);
    });
    setExamGroups(nextGroups);
  }

  function handleSplitGroupsAlphabetically() {
    if (selectedStudentIds.length === 0) return;
    const studentMap = new Map(students.map((s) => [s.id, s]));
    const firstHalf: string[] = [];
    const secondHalf: string[] = [];
    for (const sid of selectedStudentIds) {
      const name = (studentMap.get(sid)?.full_name || '').trim().toUpperCase();
      const ch = name.charAt(0);
      if (!ch || ch <= 'M') firstHalf.push(sid);
      else secondHalf.push(sid);
    }
    const g1ExIds = examGroups[0]?.examiner_ids?.length
      ? examGroups[0].examiner_ids
      : [teachers[0]?.id || currentUser.id];
    const g2ExIds = examGroups[1]?.examiner_ids?.length
      ? examGroups[1].examiner_ids
      : [teachers[1]?.id || teachers[0]?.id || currentUser.id];
    setExamGroups([
      {
        id: `grp_am_${Date.now()}`,
        group_name: 'Group A-M',
        examiner_id: g1ExIds[0] || null,
        examiner_ids: g1ExIds,
        student_ids: firstHalf,
        results_returned: false,
      },
      {
        id: `grp_nz_${Date.now()}`,
        group_name: 'Group N-Z',
        examiner_id: g2ExIds[0] || null,
        examiner_ids: g2ExIds,
        student_ids: secondHalf,
        results_returned: false,
      },
    ]);
  }

  function assignStudentToExamGroup(targetGroupId: string, studentId: string, include: boolean) {
    setExamGroups((prev) =>
      prev.map((g) => {
        const without = g.student_ids.filter((id) => id !== studentId);
        if (g.id === targetGroupId && include) {
          return { ...g, student_ids: [...without, studentId] };
        }
        return { ...g, student_ids: without };
      }),
    );
  }

  function toggleExaminerInGroup(groupId: string, teacherId: string) {
    setExamGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g;
        const exists = g.examiner_ids.includes(teacherId);
        return {
          ...g,
          examiner_ids: exists
            ? g.examiner_ids.filter((id) => id !== teacherId)
            : [...g.examiner_ids, teacherId],
        };
      }),
    );
  }

  async function handleSaveExam(e: React.FormEvent) {
    e.preventDefault();
    if (pendingQpFile) {
      setError('Please click "Confirm & Upload to Drive" or discard the staged Question Paper PDF before saving.');
      return;
    }
    setSavingExam(true);
    setError(null);
    setNotice(null);

    try {
      if (multiExaminerEnabled) {
        if (examGroups.length === 0) {
          setError('Add or auto-split at least one Examiner Group when Multi-Examiner Mode is enabled.');
          setSavingExam(false);
          return;
        }
        const emptyExaminerGroup = examGroups.find((g) => g.examiner_ids.length === 0);
        if (emptyExaminerGroup) {
          setError(`Assign at least one examiner to "${emptyExaminerGroup.group_name}".`);
          setSavingExam(false);
          return;
        }
        const assignedToGroup = new Set(examGroups.flatMap((g) => g.student_ids));
        const unassigned = selectedStudentIds.filter((sid) => !assignedToGroup.has(sid));
        if (unassigned.length > 0) {
          setError(`${unassigned.length} selected student(s) are not assigned to any Examiner Group yet.`);
          setSavingExam(false);
          return;
        }
      }

      if (examMode === 'cbt') {
        if (cbtSections.length === 0) {
          setError('Add at least one CBT section with questions.');
          setSavingExam(false);
          return;
        }
        for (const sec of cbtSections) {
          if (sec.questions.length < sec.questions_to_pick) {
            setError(
              `"${sec.section_title}" needs at least ${sec.questions_to_pick} question(s) in its pool.`,
            );
            setSavingExam(false);
            return;
          }
          for (let qi = 0; qi < sec.questions.length; qi += 1) {
            const q = sec.questions[qi];
            const plain = q.prompt_html.replace(/<[^>]+>/g, '').trim();
            if (!plain && !q.prompt_html.includes('data-tex')) {
              setError(`Question ${qi + 1} in "${sec.section_title}" is missing prompt text.`);
              setSavingExam(false);
              return;
            }
          }
        }
      }

      let startIso: string;
      let endIso: string;
      let resolvedExamDate = examDate;
      let resolvedDurationMins: number | null = null;
      let availFromIso: string | null = null;
      let availUntilIso: string | null = null;

      if (scheduleMode === 'flexible') {
        const fromMs = Date.parse(availableFrom);
        const untilMs = Date.parse(availableUntil);
        const durMins = Math.max(5, Math.min(480, Math.round(Number(durationMinutes || 60))));
        if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs) || untilMs <= fromMs) {
          setError('Flexible Window "Available Until" must be later than "Available From".');
          setSavingExam(false);
          return;
        }
        availFromIso = new Date(fromMs).toISOString();
        availUntilIso = new Date(untilMs).toISOString();
        startIso = availFromIso;
        endIso = availUntilIso;
        resolvedExamDate = availableFrom.slice(0, 10) || examDate;
        resolvedDurationMins = durMins;
      } else {
        startIso = new Date(`${examDate}T${startTime}:00`).toISOString();
        endIso = new Date(`${examDate}T${endTime}:00`).toISOString();
        if (Date.parse(endIso) <= Date.parse(startIso)) {
          setError('End time must be after start time.');
          setSavingExam(false);
          return;
        }
        resolvedDurationMins = Math.max(5, Math.round((Date.parse(endIso) - Date.parse(startIso)) / 60_000));
      }

      const normalizedSets =
        examMode === 'paper'
          ? questionSets
              .filter((s) => s.drive_file_id)
              .map((s) => ({
                id: s.id,
                set_label: s.set_label.trim() || 'Set A',
                drive_file_id: s.drive_file_id,
                file_url: s.file_url ?? null,
                qp_structure: qpStructureMode === 'per_set' ? s.qp_structure || [] : [],
              }))
          : [];

      const primaryQpId = examMode === 'paper' ? normalizedSets[0]?.drive_file_id || qpFileId : null;

      const savedExam = await apiFetch<Exam>('/api/exams', {
        method: 'POST',
        body: JSON.stringify({
          id: editingExamId || undefined,
          exam_code: examCode,
          exam_name: examName,
          exam_mode: examMode,
          status: 'published',
          disable_copy_paste: disableCopyPaste,
          schedule_mode: scheduleMode,
          available_from: availFromIso,
          available_until: availUntilIso,
          duration_minutes: resolvedDurationMins,
          cutoff_policy: cutoffPolicy,
          require_entire_screen: requireEntireScreen,
          record_proctoring: recordProctoring,
          allow_mobile_exams: allowMobileExams,
          class_name: examClassName.trim() || null,
          subject_name: examSubjectName.trim() || null,
          exam_date: resolvedExamDate,
          start_time: startIso,
          end_time: endIso,
          submission_window_mins: Number(subWindowMins || 5),
          qp_drive_file_id: primaryQpId,
          qp_structure:
            examMode === 'paper'
              ? qpStructureMode === 'shared'
                ? qpStructure
                : normalizedSets[0]?.qp_structure || qpStructure
              : [],
          qp_structure_mode: qpStructureMode,
          question_sets: normalizedSets,
          examiner_id: examinerId,
          multi_examiner_enabled: multiExaminerEnabled,
          groups: multiExaminerEnabled ? examGroups : [],
          assigned_student_ids: selectedStudentIds,
        }),
      });

      if (examMode === 'cbt') {
        await apiFetch(`/api/exams/${encodeURIComponent(savedExam.id)}/cbt-blueprint`, {
          method: 'PUT',
          body: JSON.stringify({
            sections: cbtSections.map((sec, sIdx) => ({
              id: sec.id,
              section_title: sec.section_title,
              sort_order: sIdx,
              questions_to_pick: sec.questions_to_pick,
              marks_per_question: sec.marks_per_question,
              negative_marks: sec.negative_marks,
              questions: sec.questions.map((q, qIdx) => ({
                id: q.id,
                question_type: q.question_type,
                prompt_html: q.prompt_html,
                options_json: q.options_json,
                media_url: q.media_url,
                media_file_id: q.media_file_id,
                media_type: q.media_type,
                shuffle_options: q.shuffle_options,
                is_in_bank: q.is_in_bank,
                sort_order: qIdx,
                key: q.key,
              })),
            })),
          }),
        });
      }

      setNotice(editingExamId ? 'Examination updated successfully.' : 'Examination scheduled successfully.');
      resetCreateForm();
      setActiveTab('exams');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save exam');
    } finally {
      setSavingExam(false);
    }
  }

  async function handleReshuffleSets(exam: Exam) {
    setReshufflingExamId(exam.id);
    setError(null);
    try {
      const updated = await apiFetch<Exam>(`/api/exams/${encodeURIComponent(exam.id)}/reshuffle-sets`, {
        method: 'POST',
      });
      setExams((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
      setPreviewQpExam((prev) => (prev?.id === updated.id ? updated : prev));
      setNotice(`Reshuffled ${updated.question_sets?.length || 0} question paper sets evenly across ${updated.assigned_student_ids.length} students.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reshuffle question paper sets');
    } finally {
      setReshufflingExamId(null);
    }
  }

  async function handleCreateStudentGroup() {
    if (!newGroupName.trim() || selectedStudentIds.length === 0) return;
    try {
      const created = await apiFetch<StudentGroup>('/api/student-groups', {
        method: 'POST',
        body: JSON.stringify({
          group_name: newGroupName.trim(),
          student_ids: selectedStudentIds,
        }),
      });
      setGroups((prev) => [...prev, created]);
      setNewGroupName('');
      setNotice(`Saved student group "${created.group_name}"`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save student group');
    }
  }

  async function openViewSubmissions(ex: Exam) {
    setSubmissionsExam(ex);
    setSubsViewAllGroups(false);
    setLoadingSubs(true);
    setSubmissionsList([]);
    try {
      const list = await apiFetch<Submission[]>(`/api/exams/${encodeURIComponent(ex.id)}/submissions`);
      setSubmissionsList(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load submissions');
    } finally {
      setLoadingSubs(false);
    }
  }

  async function ensureCbtEvaluatedPdfsForScope(exam: Exam, targetSubs: Submission[]) {
    if (exam.exam_mode !== 'cbt') return;
    const pendingPdfSubs = targetSubs.filter(
      (s) => s.status === 'submitted' && !s.checked_sheet_file_id,
    );
    if (pendingPdfSubs.length === 0) return;

    setCbtBatchProgress({
      percent: 2,
      label: `Preparing evaluated Q&A booklets for ${pendingPdfSubs.length} candidate(s)...`,
    });

    try {
      let logoDataUrl: string | null = null;
      if (currentUser.institution?.logo_file_id) {
        try {
          const f = await fetchFileBase64Cached(currentUser.institution.logo_file_id);
          logoDataUrl = `data:${f.mimeType || 'image/png'};base64,${f.base64Data}`;
        } catch {
          logoDataUrl = null;
        }
      }

      const total = pendingPdfSubs.length;
      for (let i = 0; i < total; i += 1) {
        const sub = pendingPdfSubs[i];
        const sliceStart = Math.round((i / total) * 100);
        const sliceSpan = 100 / total;
        const studentLabel = sub.student_name || `Candidate ${i + 1}`;
        setCbtBatchProgress({
          percent: Math.max(3, sliceStart),
          label: `Loading answers for ${studentLabel} (${i + 1}/${total})...`,
        });

        const review = await apiFetch<CbtReviewPayload>(
          `/api/exams/${encodeURIComponent(exam.id)}/cbt-review/${encodeURIComponent(sub.student_id)}`,
        );
        const pdf = await generateCbtEvaluatedQaPdf({
          review,
          evaluatorName: currentUser.full_name,
          institutionName: currentUser.institution?.name || 'Examination Centre',
          institutionLogoDataUrl: logoDataUrl,
          onProgress: (pct, msg) => {
            setCbtBatchProgress({
              percent: Math.min(99, Math.round(sliceStart + sliceSpan * 0.65 * (pct / 100))),
              label: `${studentLabel} (${i + 1}/${total}): ${msg}`,
            });
          },
        });
        const uploaded = await uploadFileWithProgress({
          fileName: pdf.fileName,
          mimeType: 'application/pdf',
          base64Data: pdf.base64Data,
          folderPath: `exams/${exam.exam_code}/CBT_Evaluated_PDFs`,
          trackGlobalProgress: false,
          onProgress: (pct) => {
            setCbtBatchProgress({
              percent: Math.min(99, Math.round(sliceStart + sliceSpan * (0.65 + 0.35 * (pct / 100)))),
              label: `Uploading Q&A PDF for ${studentLabel} (${i + 1}/${total})...`,
            });
          },
        });
        await apiFetch(`/api/exams/${encodeURIComponent(exam.id)}/cbt-evaluated-pdf`, {
          method: 'POST',
          body: JSON.stringify({
            student_id: sub.student_id,
            checked_sheet_file_id: uploaded.fileId,
          }),
        });
        setSubmissionsList((prev) =>
          prev.map((item) =>
            item.student_id === sub.student_id
              ? { ...item, checked_sheet_file_id: uploaded.fileId, is_checked: true }
              : item,
          ),
        );
      }
      setCbtBatchProgress({ percent: 100, label: 'Releasing results to students...' });
    } finally {
      setCbtBatchProgress(null);
    }
  }

  async function handleReturnMyGroup() {
    if (!submissionsExam) return;
    setReturningGroup(true);
    try {
      const myGroupIds = submissionsExam.my_group_ids || [];
      const myGroupStudentIds = new Set(
        (submissionsExam.groups || [])
          .filter((g) => myGroupIds.includes(g.id))
          .flatMap((g) => g.student_ids),
      );
      await ensureCbtEvaluatedPdfsForScope(
        submissionsExam,
        submissionsList.filter((s) => myGroupStudentIds.has(s.student_id)),
      );

      const res = await apiFetch<{ exam: Exam; returnedStudentIds: string[] }>(
        `/api/exams/${encodeURIComponent(submissionsExam.id)}/return-group`,
        {
          method: 'POST',
          body: JSON.stringify({ group_ids: submissionsExam.my_group_ids || [] }),
        },
      );
      setSubmissionsExam(res.exam);
      setExams((prev) => prev.map((e) => (e.id === res.exam.id ? res.exam : e)));
      wsClient.broadcastFallback({
        type: 'exam:results_returned',
        examId: res.exam.id,
        groupIds: submissionsExam.my_group_ids || [],
      });
      setNotice(`Returned checked sheets & marks for ${res.returnedStudentIds.length} students in your group.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to return group results');
    } finally {
      setReturningGroup(false);
    }
  }

  async function handleReturnAll() {
    if (!submissionsExam) return;
    setReturningAll(true);
    try {
      await ensureCbtEvaluatedPdfsForScope(submissionsExam, submissionsList);

      const updatedExam = await apiFetch<Exam>(`/api/exams/${encodeURIComponent(submissionsExam.id)}/return-all`, {
        method: 'POST',
      });
      setSubmissionsExam(updatedExam);
      setExams((prev) => prev.map((e) => (e.id === updatedExam.id ? updatedExam : e)));
      wsClient.broadcastFallback({
        type: 'exam:results_returned',
        examId: updatedExam.id,
      });
      setNotice('Evaluated Q&A booklets and marks have been released to all assigned students.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to return results');
    } finally {
      setReturningAll(false);
    }
  }

  function openLateOverrideModal(
    exam: Exam,
    studentId: string,
    studentName: string,
    candidateId?: string | null,
  ) {
    const existing =
      (exam.student_assignments || []).find((a) => a.student_id === studentId) || null;
    setLateOverrideTarget({ exam, studentId, studentName, candidateId, assignment: existing });
    if (existing?.late_submission_allowed && !existing.late_submission_deadline) {
      setLateMode('manual');
    } else if (existing?.late_submission_deadline) {
      setLateMode('custom');
      const d = new Date(existing.late_submission_deadline);
      const localIso = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
      setLateCustomDatetime(localIso);
    } else {
      setLateMode('preset');
      setLatePresetMins(10);
      const d = new Date(Date.now() + 15 * 60_000);
      const localIso = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
      setLateCustomDatetime(localIso);
    }
    setLateReason(existing?.late_override_reason || '');
  }

  async function handleApplyLateOverride(allow: boolean) {
    if (!lateOverrideTarget) return;
    setSavingLateOverride(true);
    setError(null);
    try {
      let deadline: string | null = null;
      if (allow) {
        if (lateMode === 'preset') {
          deadline = new Date(Date.now() + latePresetMins * 60_000).toISOString();
        } else if (lateMode === 'custom') {
          if (!lateCustomDatetime) {
            setError('Choose a custom deadline date and time.');
            setSavingLateOverride(false);
            return;
          }
          deadline = new Date(lateCustomDatetime).toISOString();
        } else {
          deadline = null;
        }
      }

      const res = await apiFetch<{ assignment: ExamStudentAssignment }>(
        `/api/exams/${encodeURIComponent(lateOverrideTarget.exam.id)}/late-override`,
        {
          method: 'POST',
          body: JSON.stringify({
            student_id: lateOverrideTarget.studentId,
            allowed: allow,
            deadline,
            reason: allow ? lateReason.trim() || null : null,
          }),
        },
      );

      const updateExamAssignment = (ex: Exam): Exam => {
        if (ex.id !== lateOverrideTarget.exam.id) return ex;
        const list = ex.student_assignments || [];
        const has = list.some((a) => a.student_id === lateOverrideTarget.studentId);
        return {
          ...ex,
          student_assignments: has
            ? list.map((a) => (a.student_id === lateOverrideTarget.studentId ? res.assignment : a))
            : [...list, res.assignment],
        };
      };
      setExams((prev) => prev.map(updateExamAssignment));
      setSubmissionsExam((prev) => (prev ? updateExamAssignment(prev) : null));
      wsClient.broadcastFallback({
        type: 'exam:late_override',
        examId: lateOverrideTarget.exam.id,
        studentId: lateOverrideTarget.studentId,
        assignment: res.assignment,
      });
      setNotice(
        allow
          ? `Late submission unlocked for ${lateOverrideTarget.studentName}.`
          : `Late submission access revoked for ${lateOverrideTarget.studentName}.`,
      );
      setLateOverrideTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update late submission override');
    } finally {
      setSavingLateOverride(false);
    }
  }

  async function handleOfflinePdfUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !submissionsExam) return;
    setUploadingOffline(true);
    try {
      const base64Data = await fileToBase64(file);
      const res = await apiFetch<{ fileId: string }>('/api/files/upload', {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          mimeType: 'application/pdf',
          base64Data,
          folderPath: `checked/${submissionsExam.exam_code}`,
        }),
      });
      setOfflineFileId(res.fileId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload offline checked PDF');
    } finally {
      setUploadingOffline(false);
    }
  }

  async function handleSaveOfflineCheck(e: React.FormEvent) {
    e.preventDefault();
    if (!submissionsExam || !offlineSub || !offlineFileId) return;
    setSavingOffline(true);
    try {
      const saved = await apiFetch<Submission>(`/api/exams/${encodeURIComponent(submissionsExam.id)}/evaluate`, {
        method: 'POST',
        body: JSON.stringify({
          student_id: offlineSub.student_id,
          checked_sheet_file_id: offlineFileId,
          question_marks: {},
          total_marks: Number(offlineMarks || 0),
        }),
      });
      setSubmissionsList((prev) =>
        prev.map((s) => (s.student_id === saved.student_id ? { ...s, ...saved } : s)),
      );
      wsClient.broadcastFallback({
        type: 'submission:updated',
        targetRoles: ['teacher', 'admin'],
        examId: submissionsExam.id,
        studentId: saved.student_id,
        submission: saved,
      });
      setOfflineSub(null);
      setOfflineFileId(null);
      setOfflineMarks('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save offline check');
    } finally {
      setSavingOffline(false);
    }
  }

  const activeRegistryClasses = (registry?.classes || []).filter((c) => c.is_active);
  const activeRegistrySubjects = (registry?.subjects || []).filter((s) => s.is_active);

  const uniqueClasses = Array.from(
    new Set([
      ...activeRegistryClasses.map((c) => c.class_name),
      ...students.map((s) => s.class_name),
      ...teacherAssignedClassNames,
    ].filter(Boolean)),
  ).sort((a, b) => String(a).localeCompare(String(b))) as string[];

  const createExamClassOptions =
    currentUser.role !== 'admin' &&
    currentUser.role !== 'institution_admin' &&
    teacherAssignedClassNames.length > 0
      ? teacherAssignedClassNames
      : uniqueClasses;

  const subjectOptionsForExamClass = (() => {
    const names = new Set<string>();
    const clsLower = examClassName.trim().toLowerCase();
    const matchedRegClass = activeRegistryClasses.find(
      (c) => c.class_name.trim().toLowerCase() === clsLower,
    );
    if (matchedRegClass && registry?.mappings) {
      const mappedIds = new Set(
        registry.mappings
          .filter((m) => m.class_id === matchedRegClass.id)
          .map((m) => m.subject_id),
      );
      activeRegistrySubjects
        .filter((s) => mappedIds.size === 0 || mappedIds.has(s.id))
        .forEach((s) => names.add(s.subject_name));
    } else {
      activeRegistrySubjects.forEach((s) => names.add(s.subject_name));
    }
    teacherClassAssignments
      .filter((a) => !clsLower || a.class_id.trim().toLowerCase() === clsLower)
      .forEach((a) => {
        if (a.subject_id?.trim()) names.add(a.subject_id.trim());
      });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  })();

  const visibleStudents = students.filter((s) => classFilter === 'all' || s.class_name === classFilter);

  const examFilterClasses = Array.from(
    new Set(exams.map((e) => e.class_name?.trim()).filter(Boolean)),
  ) as string[];
  const examFilterSubjects = Array.from(
    new Set(exams.map((e) => e.subject_name?.trim()).filter(Boolean)),
  ) as string[];

  const filteredExams = exams.filter((ex) => {
    if (viewClassFilter !== 'all' && (ex.class_name || '').trim() !== viewClassFilter) return false;
    if (viewSubjectFilter !== 'all' && (ex.subject_name || '').trim() !== viewSubjectFilter) return false;
    return true;
  });

  const pagedExams = filteredExams.slice(examPage * EXAMS_PER_PAGE, (examPage + 1) * EXAMS_PER_PAGE);
  const totalExamPages = Math.max(1, Math.ceil(filteredExams.length / EXAMS_PER_PAGE));

  const getScopedGroupStudentSet = (ex: Exam | null, viewAll: boolean): Set<string> | null => {
    if (!ex || !ex.multi_examiner_enabled) return null;
    if ((ex.is_exam_creator || currentUser.role === 'admin') && viewAll) return null;
    if (ex.my_group_ids && ex.my_group_ids.length > 0 && ex.groups) {
      const ids = new Set<string>();
      for (const g of ex.groups) {
        if (ex.my_group_ids.includes(g.id)) {
          for (const sid of g.student_ids) ids.add(sid);
        }
      }
      return ids;
    }
    return null;
  };

  const selectedDoubtExam = exams.find((e) => e.id === doubtsExamId) || null;
  const doubtGroupScope = getScopedGroupStudentSet(selectedDoubtExam, doubtsViewAllGroups);
  const doubtStudents = selectedDoubtExam
    ? students.filter(
        (s) =>
          selectedDoubtExam.assigned_student_ids.includes(s.id) &&
          (!doubtGroupScope || doubtGroupScope.has(s.id)),
      )
    : [];

  const selectedProctorExam = exams.find((e) => e.id === proctorExamId) || null;
  const proctorGroupScope = getScopedGroupStudentSet(selectedProctorExam, proctorViewAllGroups);
  const visibleProctorSubs = proctorGroupScope
    ? proctorSubs.filter((s) => proctorGroupScope.has(s.student_id))
    : proctorSubs;

  const activeProctorSub = visibleProctorSubs.find((s) => s.student_id === proctorStudentId) || null;

  const navItems: Array<{ id: TeacherTab; label: string; icon: React.ReactNode }> = [
    { id: 'create', label: editingExamId ? 'Edit Exam' : 'Create Exam', icon: <PlusCircle className="w-4 h-4" /> },
    { id: 'exams', label: 'View Exams', icon: <ClipboardList className="w-4 h-4" /> },
    { id: 'doubts', label: 'Doubts', icon: <MessageSquare className="w-4 h-4" /> },
    { id: 'proctor', label: 'Proctor Exam', icon: <Video className="w-4 h-4" /> },
  ];

  const instBrand = currentUser.institution;
  const instDisplayName =
    instBrand?.short_name?.trim() ||
    instBrand?.name?.trim() ||
    currentUser.institution_name ||
    'Examination Centre';

  return (
    <div className="min-h-screen bg-[#F8F9FA] flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-30 bg-[var(--ec-header-bg)]/95 ec-glass-header text-[var(--ec-header-text)] border-b border-[var(--ec-header-border)] px-4 lg:px-6 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open teacher navigation"
            className="lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-slate-300/80 bg-white/95 text-slate-800 ec-btn-tactile"
          >
            <Menu className="w-5 h-5" />
          </button>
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
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <span className="hidden sm:inline text-sm text-[var(--ec-header-muted)] truncate max-w-[240px]">
            {currentUser.full_name} · Examiner
          </span>
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300/80 bg-white/95 hover:bg-white text-sm font-medium text-slate-800 flex items-center gap-2 whitespace-nowrap shrink-0 ec-btn-tactile"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <div className="flex-1 flex">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:flex-col w-64 bg-white border-r border-slate-200 p-4 gap-1 shrink-0">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.id === 'create' && activeTab !== 'create') {
                  resetCreateForm();
                }
                setActiveTab(item.id);
              }}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors whitespace-nowrap ec-btn-tactile ${
                activeTab === item.id
                  ? 'bg-[var(--ec-tab-active-bg)] text-[var(--ec-tab-active-text)] shadow-xs'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </aside>

        {/* Mobile Offcanvas Menu */}
        {drawerOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div className="fixed inset-0 bg-slate-900/40 ec-backdrop-fade" onClick={() => setDrawerOpen(false)} />
            <div className="relative w-72 max-w-[85vw] bg-white h-full border-r border-slate-200 flex flex-col z-10 overflow-hidden ec-drawer-slide">
              <div className="px-4 py-3.5 bg-[var(--ec-offcanvas-header-bg)] text-[var(--ec-offcanvas-header-text)] border-b border-[var(--ec-header-border)] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <BrandLogo branding={instBrand} sizeClass="w-7 h-7" />
                  <span className="font-display font-bold text-sm truncate">{instDisplayName}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-black/10 shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-4 flex flex-col gap-1.5 flex-1 overflow-y-auto">
                {navItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id === 'create' && activeTab !== 'create') resetCreateForm();
                      setActiveTab(item.id);
                      setDrawerOpen(false);
                    }}
                    className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 ${
                      activeTab === item.id
                        ? 'bg-[var(--ec-tab-active-bg)] text-[var(--ec-tab-active-text)]'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1280px] mx-auto w-full space-y-6">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center justify-between">
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)} className="text-xs underline ml-3">Dismiss</button>
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center justify-between">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)} className="text-xs underline ml-3">Dismiss</button>
            </div>
          )}

          {/* TAB 1: CREATE / EDIT EXAM */}
          {activeTab === 'create' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold text-[var(--ec-secondary-text)] tracking-tight">
                    {editingExamId ? 'Edit Examination' : 'Create Examination'}
                  </h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Configure exam timing, submission window, question paper PDF, marking structure, and candidates.
                  </p>
                </div>
                {editingExamId && (
                  <button
                    type="button"
                    onClick={resetCreateForm}
                    className="min-h-[40px] px-3.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700"
                  >
                    Switch to New Exam
                  </button>
                )}
              </div>

              <form onSubmit={handleSaveExam} className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Exam ID</label>
                    <input
                      type="text"
                      required
                      value={examCode}
                      onChange={(e) => setExamCode(e.target.value)}
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Exam Name</label>
                    <input
                      type="text"
                      required
                      value={examName}
                      onChange={(e) => setExamName(e.target.value)}
                      placeholder="Mid-Term Physics Paper I"
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                {/* Multi-Class & Subject Mapping */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">
                      Class / Batch
                    </label>
                    <select
                      value={examClassName}
                      onChange={(e) => applyExamClassSelection(e.target.value)}
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                    >
                      <option value="">All Institution Classes</option>
                      {createExamClassOptions.map((cls) => (
                        <option key={cls} value={cls}>
                          {cls}
                        </option>
                      ))}
                      {examClassName && !createExamClassOptions.includes(examClassName) && (
                        <option value={examClassName}>{examClassName}</option>
                      )}
                    </select>
                    <p className="text-[11px] text-slate-500 mt-1">
                      {teacherAssignedClassNames.length > 0
                        ? 'Populated from your assigned classes. Selecting a class auto-loads its students.'
                        : 'Select an active registry class to auto-select enrolled students.'}
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Subject / Course</label>
                    {subjectOptionsForExamClass.length > 0 && !customSubjectMode ? (
                      <select
                        value={
                          subjectOptionsForExamClass.includes(examSubjectName)
                            ? examSubjectName
                            : examSubjectName
                              ? '__custom__'
                              : ''
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__custom__') {
                            setCustomSubjectMode(true);
                          } else {
                            setExamSubjectName(val);
                          }
                        }}
                        className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                      >
                        <option value="">Select Subject...</option>
                        {subjectOptionsForExamClass.map((subj) => (
                          <option key={subj} value={subj}>
                            {subj}
                          </option>
                        ))}
                        {examSubjectName && !subjectOptionsForExamClass.includes(examSubjectName) && (
                          <option value={examSubjectName}>{examSubjectName}</option>
                        )}
                        <option value="__custom__">+ Custom Subject...</option>
                      </select>
                    ) : (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={examSubjectName}
                          onChange={(e) => setExamSubjectName(e.target.value)}
                          placeholder="e.g. Physics"
                          className="flex-1 min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                        {subjectOptionsForExamClass.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setCustomSubjectMode(false)}
                            className="min-h-[44px] px-3 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Registry
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Schedule Mode: Fixed Window vs Flexible Anytime Window */}
                <div className="border-t border-slate-200 pt-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display font-semibold text-sm text-[var(--ec-secondary-text)]">
                        Schedule &amp; Proctoring Policy
                      </h2>
                      <p className="text-xs text-slate-500">
                        Choose synchronized timing for all students or a flexible testing window.
                      </p>
                    </div>
                    <div className="inline-flex p-1 bg-slate-100 rounded-lg border border-slate-200 text-xs">
                      <button
                        type="button"
                        onClick={() => setScheduleMode('fixed')}
                        className={`px-3 py-1.5 rounded-md font-semibold transition-colors ${
                          scheduleMode === 'fixed'
                            ? 'bg-white text-[var(--ec-secondary-text)] shadow-xs'
                            : 'text-slate-600'
                        }`}
                      >
                        Fixed Date &amp; Time
                      </button>
                      <button
                        type="button"
                        onClick={() => setScheduleMode('flexible')}
                        className={`px-3 py-1.5 rounded-md font-semibold transition-colors ${
                          scheduleMode === 'flexible'
                            ? 'bg-white text-[var(--ec-secondary-text)] shadow-xs'
                            : 'text-slate-600'
                        }`}
                      >
                        Flexible Window
                      </button>
                    </div>
                  </div>

                  {scheduleMode === 'fixed' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1.5">Date of Exam</label>
                        <input
                          type="date"
                          required
                          value={examDate}
                          onChange={(e) => setExamDate(e.target.value)}
                          className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1.5">Start Time</label>
                        <input
                          type="time"
                          required
                          value={startTime}
                          onChange={(e) => setStartTime(e.target.value)}
                          className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1.5">End Time</label>
                        <input
                          type="time"
                          required
                          value={endTime}
                          onChange={(e) => setEndTime(e.target.value)}
                          className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1.5">
                          Submission Window (mins)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={120}
                          required
                          value={subWindowMins}
                          onChange={(e) => setSubWindowMins(e.target.value)}
                          className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Available From
                          </label>
                          <input
                            type="datetime-local"
                            required
                            value={availableFrom}
                            onChange={(e) => setAvailableFrom(e.target.value)}
                            className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Available Until
                          </label>
                          <input
                            type="datetime-local"
                            required
                            value={availableUntil}
                            onChange={(e) => setAvailableUntil(e.target.value)}
                            className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Attempt Duration (mins)
                          </label>
                          <input
                            type="number"
                            min={5}
                            max={480}
                            required
                            value={durationMinutes}
                            onChange={(e) => setDurationMinutes(e.target.value)}
                            className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Submission Grace (mins)
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={120}
                            required
                            value={subWindowMins}
                            onChange={(e) => setSubWindowMins(e.target.value)}
                            className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 text-xs">
                        <span className="font-semibold text-slate-700">Closing Cutoff Rule:</span>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="paper_cutoff_policy"
                            checked={cutoffPolicy === 'hard_cutoff'}
                            onChange={() => setCutoffPolicy('hard_cutoff')}
                            className="accent-[var(--ec-primary)]"
                          />
                          <span>Hard Cutoff (ends at Available Until if started late)</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="paper_cutoff_policy"
                            checked={cutoffPolicy === 'full_duration'}
                            onChange={() => setCutoffPolicy('full_duration')}
                            className="accent-[var(--ec-primary)]"
                          />
                          <span>Full Personal Duration if started before Available Until</span>
                        </label>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-3">
                    <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={requireEntireScreen}
                        onChange={(e) => setRequireEntireScreen(e.target.checked)}
                        className="w-4 h-4 accent-[var(--ec-primary)]"
                      />
                      <Shield className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                      <span>Require Strict Entire Screen Share</span>
                    </label>
                    <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={recordProctoring}
                        onChange={(e) => setRecordProctoring(e.target.checked)}
                        className="w-4 h-4 accent-[var(--ec-primary)]"
                      />
                      <Video className="w-3.5 h-3.5 text-[var(--ec-accent-text)]" />
                      <span>Record Proctoring Feed (Screen + Camera PiP + Audio)</span>
                    </label>
                    <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowMobileExams}
                        onChange={(e) => setAllowMobileExams(e.target.checked)}
                        className="w-4 h-4 accent-[var(--ec-primary)]"
                      />
                      <Smartphone className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                      <span>Allow Mobile Candidates (Fullscreen + Front Cam + Mic)</span>
                    </label>
                  </div>
                </div>

                {/* Exam Mode Switch: Paper-Based vs CBT */}
                <div className="border-t border-slate-200 pt-5 space-y-2.5">
                  <label className="block text-sm font-semibold text-[var(--ec-secondary-text)]">
                    Examination Mode
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setExamMode('paper')}
                      className={`p-3.5 rounded-xl border text-left transition-all flex items-start gap-3 ${
                        examMode === 'paper'
                          ? 'border-[var(--ec-primary)] bg-[var(--ec-primary-soft)]/60 ring-1 ring-[var(--ec-primary)]'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <FileText className="w-5 h-5 text-[var(--ec-primary-text)] shrink-0 mt-0.5" />
                      <div>
                        <p className="text-sm font-bold text-[var(--ec-secondary-text)]">
                          Paper-Based (Handwritten PDF)
                        </p>
                        <p className="text-xs text-slate-600 mt-0.5">
                          Upload Question Paper PDF sets and let students upload photographed A4 answer sheets.
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => openCbtWizard(null)}
                      className={`p-3.5 rounded-xl border text-left transition-all flex items-start gap-3 ${
                        examMode === 'cbt'
                          ? 'border-[var(--ec-primary)] bg-[var(--ec-primary-soft)]/60 ring-1 ring-[var(--ec-primary)]'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <Laptop className="w-5 h-5 text-[var(--ec-accent-text)] shrink-0 mt-0.5" />
                      <div>
                        <p className="text-sm font-bold text-[var(--ec-secondary-text)]">
                          Computer-Based Test (CBT Wizard)
                        </p>
                        <p className="text-xs text-slate-600 mt-0.5">
                          Opens the Fullscreen CBT Wizard with Rich Text, Math equations, Image options, Drafts &amp; Preview.
                        </p>
                      </div>
                    </button>
                  </div>
                </div>

                {examMode === 'cbt' ? (
                  loadingCbtBlueprint ? (
                    <div className="border-t border-slate-200 pt-5">
                      <div className="h-44 rounded-xl border border-slate-200 ec-shimmer" />
                    </div>
                  ) : (
                    <CbtExamBuilder
                      examCode={examCode}
                      examClassName={examClassName}
                      examSubjectName={examSubjectName}
                      editingExamId={editingExamId}
                      disableCopyPaste={disableCopyPaste}
                      onChangeDisableCopyPaste={setDisableCopyPaste}
                      sections={cbtSections}
                      onChangeSections={setCbtSections}
                    />
                  )
                ) : (
                  <>
                {/* Multi-Set Question Paper Uploader with Client-Side Optimizer */}
                <div className="border-t border-slate-200 pt-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display font-semibold text-sm text-[var(--ec-secondary-text)]">
                        Question Paper Sets ({questionSets.length} uploaded)
                      </h2>
                      <p className="text-xs text-slate-500">
                        Upload 1 set or multiple sets (Set A, Set B, Set C). PDFs &gt;2.5 MB are automatically optimized before Drive upload.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="PDF Compression Preset"
                        value={qpPreset}
                        onChange={(e) => {
                          const nextPreset = e.target.value as PdfCompressionPreset;
                          setQpPreset(nextPreset);
                          if (pendingQpFile && !pendingQpFile.uploading) {
                            void runQpOptimization(
                              pendingQpFile.file,
                              nextPreset,
                              false,
                              pendingQpFile.replaceIndex,
                            );
                          }
                        }}
                        className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700"
                      >
                        <option value="balanced">Balanced (120 DPI · Recommended)</option>
                        <option value="high_clarity">High Clarity (150 DPI)</option>
                        <option value="original">Keep Original</option>
                      </select>

                      <label className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-[var(--ec-secondary-text)] flex items-center gap-2 cursor-pointer">
                        <Upload className="w-4 h-4 text-[var(--ec-primary-text)]" />
                        <span>
                          {uploadingQp
                            ? 'Uploading Set PDF...'
                            : questionSets.length === 0
                              ? 'Select Question Paper PDF'
                              : '+ Add Another Set'}
                        </span>
                        <input
                          type="file"
                          accept="application/pdf"
                          onChange={(e) => handleAddQuestionSetPdf(e)}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>

                  {pendingQpFile && (
                    <div className="rounded-xl border border-[var(--ec-primary)] bg-[var(--ec-primary-soft)]/35 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Sparkles className="w-4 h-4 text-[var(--ec-primary-text)] shrink-0" />
                            <span className="text-xs font-bold text-[var(--ec-secondary-text)] truncate">
                              {pendingQpFile.file.name}
                            </span>
                            {pendingQpFile.autoEnabledBalanced && (
                              <span className="text-[11px] font-semibold text-amber-800">
                                Auto-optimized (&gt;2.5 MB)
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
                            {pendingQpFile.result ? (
                              <>
                                Original: <strong>{formatBytesReadable(pendingQpFile.result.originalBytes)}</strong>{' '}
                                → Compressed: <strong>{formatBytesReadable(pendingQpFile.result.compressedBytes)}</strong>{' '}
                                ({pendingQpFile.result.savedPercent > 0
                                  ? `-${pendingQpFile.result.savedPercent}% saved`
                                  : 'Original quality'}
                                , {pendingQpFile.result.pageCount} page(s))
                              </>
                            ) : (
                              pendingQpFile.progressLabel
                            )}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {pendingQpFile.result && !pendingQpFile.optimizing && (
                            <>
                              <button
                                type="button"
                                onClick={() => setPreviewCompressedModalOpen(true)}
                                className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 flex items-center gap-1.5"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Preview Compressed PDF</span>
                              </button>
                              <button
                                type="button"
                                disabled={pendingQpFile.uploading}
                                onClick={() => void confirmUploadPendingQp()}
                                className="min-h-[38px] px-4 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                              >
                                <Upload className="w-3.5 h-3.5" />
                                <span>{pendingQpFile.uploading ? 'Uploading...' : 'Confirm & Upload to Drive'}</span>
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            disabled={pendingQpFile.uploading}
                            onClick={discardPendingQp}
                            className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-600 disabled:opacity-50"
                          >
                            Discard
                          </button>
                        </div>
                      </div>

                      {(pendingQpFile.optimizing || pendingQpFile.uploading) && (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] font-medium text-slate-700 tabular-nums">
                            <span>{pendingQpFile.progressLabel}</span>
                            <span>{pendingQpFile.progressPercent}%</span>
                          </div>
                          <div className="w-full h-2 bg-white/80 border border-slate-200 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-[var(--ec-primary)] transition-all duration-150"
                              style={{ width: `${Math.max(4, Math.min(100, pendingQpFile.progressPercent))}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {questionSets.length > 0 && (
                    <div className="space-y-2">
                      {questionSets.map((setItem, sIdx) => (
                        <div
                          key={setItem.id || sIdx}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-lg border border-slate-200 bg-slate-50/70"
                        >
                          <div className="flex items-center gap-2.5 flex-1 min-w-0">
                            <input
                              type="text"
                              value={setItem.set_label}
                              onChange={(e) => {
                                const val = e.target.value;
                                setQuestionSets((prev) =>
                                  prev.map((item, idx) => (idx === sIdx ? { ...item, set_label: val } : item)),
                                );
                              }}
                              placeholder="Set A"
                              className="w-32 min-h-[38px] rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                            />
                            <span className="text-xs font-mono text-emerald-700 truncate">
                              PDF Attached ({setItem.drive_file_id ? `${setItem.drive_file_id.slice(0, 14)}...` : 'ready'})
                            </span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <label className="min-h-[36px] px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer">
                              <Upload className="w-3.5 h-3.5" />
                              <span>{uploadingSetIdx === sIdx ? 'Replacing...' : 'Replace PDF'}</span>
                              <input
                                type="file"
                                accept="application/pdf"
                                onChange={(e) => void handleAddQuestionSetPdf(e, sIdx)}
                                className="hidden"
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() => {
                                setQuestionSets((prev) => {
                                  const next = prev.filter((_, idx) => idx !== sIdx);
                                  setQpFileId(next[0]?.drive_file_id || null);
                                  return next;
                                });
                                setActiveStructSetIdx(0);
                              }}
                              aria-label="Remove set"
                              className="min-h-[36px] min-w-[36px] rounded-md border border-slate-200 bg-white text-slate-500 hover:text-red-600 flex items-center justify-center"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      ))}

                      {questionSets.length > 1 && selectedStudentIds.length > 0 && (
                        <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2 pt-1">
                          <Shuffle className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                          <span className="font-medium">Balanced Auto-Shuffle Distribution:</span>
                          {questionSets.map((s, idx) => {
                            const base = Math.floor(selectedStudentIds.length / questionSets.length);
                            const extra = idx < selectedStudentIds.length % questionSets.length ? 1 : 0;
                            return (
                              <span key={s.id || idx} className="font-mono tabular-nums text-slate-700">
                                {s.set_label || `Set ${idx + 1}`}: {base + extra}
                                {idx < questionSets.length - 1 ? ' · ' : ''}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Question Paper Structure Builder (Shared or Per-Set) */}
                <div className="border-t border-slate-200 pt-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display font-semibold text-sm text-[var(--ec-secondary-text)]">
                        Question Paper Structure (for Online Checking)
                      </h2>
                      <p className="text-xs text-slate-500">
                        Configure question numbers &amp; max marks shared across sets or tailored per set.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {questionSets.length > 1 && (
                        <div className="flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200 text-xs">
                          <button
                            type="button"
                            onClick={() => setQpStructureMode('shared')}
                            className={`px-2.5 py-1.5 rounded-md font-medium ${
                              qpStructureMode === 'shared'
                                ? 'bg-white text-[var(--ec-secondary-text)] shadow-xs'
                                : 'text-slate-600'
                            }`}
                          >
                            Shared Structure
                          </button>
                          <button
                            type="button"
                            onClick={() => setQpStructureMode('per_set')}
                            className={`px-2.5 py-1.5 rounded-md font-medium ${
                              qpStructureMode === 'per_set'
                                ? 'bg-white text-[var(--ec-secondary-text)] shadow-xs'
                                : 'text-slate-600'
                            }`}
                          >
                            Per-Set Structure
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (qpStructureMode === 'per_set' && questionSets.length > 0) {
                            const idx = Math.min(activeStructSetIdx, questionSets.length - 1);
                            setQuestionSets((prev) =>
                              prev.map((s, sIdx) =>
                                sIdx === idx
                                  ? {
                                      ...s,
                                      qp_structure: [
                                        ...(s.qp_structure || []),
                                        { q: `${(s.qp_structure || []).length + 1}`, label: '', max_marks: 5 },
                                      ],
                                    }
                                  : s,
                              ),
                            );
                          } else {
                            setQpStructure((prev) => [
                              ...prev,
                              { q: `${prev.length + 1}`, label: '', max_marks: 5 },
                            ]);
                          }
                        }}
                        className="min-h-[38px] px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Question</span>
                      </button>
                    </div>
                  </div>

                  {qpStructureMode === 'per_set' && questionSets.length > 1 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                      <div className="flex flex-wrap gap-1.5">
                        {questionSets.map((s, idx) => (
                          <button
                            key={s.id || idx}
                            type="button"
                            onClick={() => setActiveStructSetIdx(idx)}
                            className={`px-3 py-1.5 rounded-md border text-xs font-semibold ${
                              idx === activeStructSetIdx
                                ? 'bg-[var(--ec-primary)] text-[var(--ec-on-primary)] border-[var(--ec-primary)]'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            {s.set_label || `Set ${idx + 1}`} ({(s.qp_structure || []).length} Qs)
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const src = questionSets[activeStructSetIdx]?.qp_structure || [];
                          setQuestionSets((prev) =>
                            prev.map((s) => ({ ...s, qp_structure: src.map((q) => ({ ...q })) })),
                          );
                          setNotice('Copied question structure to all sets.');
                        }}
                        className="text-xs font-medium text-[var(--ec-primary-text)] hover:underline"
                      >
                        Copy this structure to all sets
                      </button>
                    </div>
                  )}

                  {(() => {
                    const editingPerSet = qpStructureMode === 'per_set' && questionSets.length > 0;
                    const activeList = editingPerSet
                      ? questionSets[Math.min(activeStructSetIdx, questionSets.length - 1)]?.qp_structure || []
                      : qpStructure;
                    if (activeList.length === 0) return null;

                    const updateParts = (updater: (cur: QPQuestionPart[]) => QPQuestionPart[]) => {
                      if (editingPerSet) {
                        const targetIdx = Math.min(activeStructSetIdx, questionSets.length - 1);
                        setQuestionSets((prev) =>
                          prev.map((s, sIdx) =>
                            sIdx === targetIdx ? { ...s, qp_structure: updater(s.qp_structure || []) } : s,
                          ),
                        );
                      } else {
                        setQpStructure(updater);
                      }
                    };

                    return (
                      <div className="space-y-2">
                        {activeList.map((part, idx) => (
                          <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                            <input
                              type="text"
                              placeholder="Q. No (e.g. 1a)"
                              value={part.q}
                              onChange={(e) =>
                                updateParts((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, q: e.target.value } : item)),
                                )
                              }
                              className="col-span-3 sm:col-span-2 min-h-[40px] rounded-lg border border-slate-300 px-2.5 text-sm font-mono"
                            />
                            <input
                              type="text"
                              placeholder="Topic / Sub-part label (optional)"
                              value={part.label || ''}
                              onChange={(e) =>
                                updateParts((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item)),
                                )
                              }
                              className="col-span-5 sm:col-span-7 min-h-[40px] rounded-lg border border-slate-300 px-2.5 text-sm"
                            />
                            <input
                              type="number"
                              min={0.5}
                              step={0.5}
                              value={part.max_marks}
                              onChange={(e) =>
                                updateParts((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, max_marks: Number(e.target.value) } : item,
                                  ),
                                )
                              }
                              className="col-span-3 sm:col-span-2 min-h-[40px] rounded-lg border border-slate-300 px-2.5 text-sm font-mono text-right"
                            />
                            <button
                              type="button"
                              onClick={() => updateParts((prev) => prev.filter((_, i) => i !== idx))}
                              aria-label="Remove question part"
                              className="col-span-1 min-h-[40px] flex items-center justify-center text-slate-400 hover:text-red-600"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
                  </>
                )}

                {/* Assigned Students & Reusable Groups */}
                <div className="border-t border-slate-200 pt-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display font-semibold text-sm text-[var(--ec-secondary-text)]">
                        Assigned Students ({selectedStudentIds.length} selected)
                      </h2>
                      <p className="text-xs text-slate-500">
                        Select a class, apply a reusable student group, or toggle individual students.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={classFilter}
                        onChange={(e) => setClassFilter(e.target.value)}
                        className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
                      >
                        <option value="all">All Classes</option>
                        {uniqueClasses.map((cls) => (
                          <option key={cls} value={cls}>
                            {cls}
                          </option>
                        ))}
                      </select>

                      {groups.length > 0 && (
                        <select
                          defaultValue=""
                          onChange={(e) => {
                            const g = groups.find((grp) => grp.id === e.target.value);
                            if (g) setSelectedStudentIds(g.student_ids);
                          }}
                          className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
                        >
                          <option value="">Apply Student Group...</option>
                          {groups.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.group_name} ({g.student_ids.length})
                            </option>
                          ))}
                        </select>
                      )}

                      <button
                        type="button"
                        onClick={() => setSelectedStudentIds(visibleStudents.map((s) => s.id))}
                        className="min-h-[38px] px-3 rounded-lg border border-slate-300 text-xs font-medium"
                      >
                        Select Visible
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedStudentIds([])}
                        className="min-h-[38px] px-3 rounded-lg border border-slate-300 text-xs font-medium"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {students.length === 0 ? (
                    <p className="text-sm text-slate-500">
                      No students provisioned in this institution yet. Ask your Admin to create Student accounts.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-60 overflow-y-auto p-1">
                      {visibleStudents.map((st) => {
                        const checked = selectedStudentIds.includes(st.id);
                        return (
                          <label
                            key={st.id}
                            className={`flex items-center gap-2.5 p-2.5 rounded-lg border cursor-pointer text-xs ${
                              checked
                                ? 'border-[var(--ec-primary)] bg-[var(--ec-primary-soft)] text-[var(--ec-secondary-text)]'
                                : 'border-slate-200 bg-white text-slate-700'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedStudentIds((prev) => [...prev, st.id]);
                                } else {
                                  setSelectedStudentIds((prev) => prev.filter((id) => id !== st.id));
                                }
                              }}
                              className="w-4 h-4 accent-[var(--ec-primary)]"
                            />
                            <div className="min-w-0">
                              <p className="font-semibold truncate">{st.full_name}</p>
                              <p className="text-[11px] text-slate-500 truncate">
                                {st.candidate_or_staff_id} {st.class_name ? `· ${st.class_name}` : ''}
                              </p>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {/* Save reusable group */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-2">
                    <input
                      type="text"
                      value={newGroupName}
                      onChange={(e) => setNewGroupName(e.target.value)}
                      placeholder="New reusable group name (e.g. Honors Physics Batch)"
                      className="flex-1 min-h-[40px] rounded-lg border border-slate-300 px-3 text-xs"
                    />
                    <button
                      type="button"
                      disabled={!newGroupName.trim() || selectedStudentIds.length === 0}
                      onClick={handleCreateStudentGroup}
                      className="min-h-[40px] px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>Save Selection as Group</span>
                    </button>
                  </div>
                </div>

                {/* Toggleable Examiner Assignment Mode */}
                <div className="border-t border-slate-200 pt-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display font-semibold text-sm text-[var(--ec-secondary-text)]">
                        Examiner Assignment Mode
                      </h2>
                      <p className="text-xs text-slate-500">
                        Use one examiner for the whole class, or split students into mutually-exclusive groups with separate examiners.
                      </p>
                    </div>

                    <label className="inline-flex items-center gap-2.5 cursor-pointer select-none px-3 py-2 rounded-lg border border-slate-200 bg-slate-50">
                      <input
                        type="checkbox"
                        checked={multiExaminerEnabled}
                        onChange={(e) => {
                          const enabled = e.target.checked;
                          setMultiExaminerEnabled(enabled);
                          if (enabled && examGroups.length === 0 && selectedStudentIds.length > 0) {
                            handleAutoSplitGroups(splitGroupCount);
                          }
                        }}
                        className="w-4 h-4 accent-[var(--ec-primary)]"
                      />
                      <span className="text-xs font-semibold text-[var(--ec-secondary-text)]">
                        Assign Separate Examiners per Group
                      </span>
                    </label>
                  </div>

                  {!multiExaminerEnabled ? (
                    <div className="max-w-md">
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Single Assigned Examiner
                      </label>
                      <select
                        value={examinerId}
                        onChange={(e) => setExaminerId(e.target.value)}
                        className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                      >
                        {teachers.length === 0 ? (
                          <option value={currentUser.id}>{currentUser.full_name}</option>
                        ) : (
                          teachers.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.full_name} ({t.candidate_or_staff_id || t.email})
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  ) : (
                    <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="flex items-center gap-1.5">
                            <select
                              value={splitGroupCount}
                              onChange={(e) => setSplitGroupCount(Number(e.target.value))}
                              aria-label="Number of groups"
                              className="min-h-[36px] rounded-md border border-slate-300 bg-white px-2 text-xs"
                            >
                              {[2, 3, 4, 5].map((n) => (
                                <option key={n} value={n}>
                                  {n} Groups
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={selectedStudentIds.length === 0}
                              onClick={() => handleAutoSplitGroups(splitGroupCount)}
                              className="min-h-[36px] px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-[var(--ec-secondary-text)] disabled:opacity-40"
                            >
                              Auto-Split Evenly
                            </button>
                          </div>

                          <button
                            type="button"
                            disabled={selectedStudentIds.length === 0}
                            onClick={handleSplitGroupsAlphabetically}
                            className="min-h-[36px] px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 disabled:opacity-40"
                          >
                            Split Alphabetically (A–M / N–Z)
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setExamGroups((prev) => [
                                ...prev,
                                {
                                  id: `grp_${Date.now()}`,
                                  group_name: `Group ${String.fromCharCode(65 + prev.length)}`,
                                  examiner_id: currentUser.id,
                                  examiner_ids: [currentUser.id],
                                  student_ids: [],
                                  results_returned: false,
                                },
                              ])
                            }
                            className="min-h-[36px] px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>Add Group</span>
                          </button>
                        </div>

                        {(() => {
                          const assignedSet = new Set(examGroups.flatMap((g) => g.student_ids));
                          const unassignedCount = selectedStudentIds.filter((id) => !assignedSet.has(id)).length;
                          return (
                            <span
                              className={`text-xs font-medium tabular-nums ${
                                unassignedCount > 0 ? 'text-amber-700' : 'text-emerald-700'
                              }`}
                            >
                              {unassignedCount > 0
                                ? `${unassignedCount} selected student(s) unassigned`
                                : `All ${selectedStudentIds.length} students grouped`}
                            </span>
                          );
                        })()}
                      </div>

                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                        {examGroups.map((grp, gIdx) => (
                          <div key={grp.id || gIdx} className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-3">
                            <div className="flex items-center justify-between gap-2">
                              <input
                                type="text"
                                value={grp.group_name}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setExamGroups((prev) =>
                                    prev.map((item, idx) => (idx === gIdx ? { ...item, group_name: val } : item)),
                                  );
                                }}
                                className="min-h-[36px] flex-1 rounded-md border border-slate-300 px-2.5 text-sm font-semibold text-[var(--ec-secondary-text)]"
                              />
                              <span className="text-xs font-mono tabular-nums text-slate-500">
                                {grp.student_ids.length} students
                              </span>
                              <button
                                type="button"
                                disabled={examGroups.length <= 1}
                                onClick={() => setExamGroups((prev) => prev.filter((_, idx) => idx !== gIdx))}
                                aria-label="Delete group"
                                className="min-h-[34px] min-w-[34px] rounded border border-slate-200 text-slate-500 hover:text-red-600 flex items-center justify-center disabled:opacity-40"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <div>
                              <p className="text-[11px] font-semibold text-slate-600 mb-1.5">
                                Group Examiner(s) ({grp.examiner_ids.length} selected)
                              </p>
                              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                                {(teachers.length > 0 ? teachers : [currentUser]).map((t) => {
                                  const checked = grp.examiner_ids.includes(t.id);
                                  return (
                                    <label
                                      key={t.id}
                                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs cursor-pointer ${
                                        checked
                                          ? 'border-[var(--ec-primary)] bg-[var(--ec-primary-soft)] text-[var(--ec-secondary-text)] font-medium'
                                          : 'border-slate-200 bg-slate-50 text-slate-700'
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => toggleExaminerInGroup(grp.id, t.id)}
                                        className="w-3.5 h-3.5 accent-[var(--ec-primary)]"
                                      />
                                      <span>{t.full_name}</span>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>

                            <div>
                              <p className="text-[11px] font-semibold text-slate-600 mb-1.5">
                                Assign Students (moving assigns exclusively to {grp.group_name})
                              </p>
                              <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-md">
                                {students
                                  .filter((s) => selectedStudentIds.includes(s.id))
                                  .map((st) => {
                                    const inThis = grp.student_ids.includes(st.id);
                                    const otherGrp = !inThis
                                      ? examGroups.find((g) => g.id !== grp.id && g.student_ids.includes(st.id))
                                      : undefined;
                                    return (
                                      <label
                                        key={st.id}
                                        className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-slate-50"
                                      >
                                        <span className="flex items-center gap-2 min-w-0">
                                          <input
                                            type="checkbox"
                                            checked={inThis}
                                            onChange={(e) =>
                                              assignStudentToExamGroup(grp.id, st.id, e.target.checked)
                                            }
                                            className="w-3.5 h-3.5 accent-[var(--ec-primary)]"
                                          />
                                          <span className="truncate font-medium text-slate-800">
                                            {st.full_name}
                                          </span>
                                        </span>
                                        <span className="text-[11px] text-slate-400 shrink-0">
                                          {inThis ? 'Assigned' : otherGrp ? `In ${otherGrp.group_name}` : 'Unassigned'}
                                        </span>
                                      </label>
                                    );
                                  })}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="pt-2 flex justify-end gap-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => {
                      resetCreateForm();
                      setActiveTab('exams');
                    }}
                    className="min-h-[44px] px-5 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingExam || uploadingQp || Boolean(pendingQpFile)}
                    className="min-h-[44px] px-6 py-2 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-sm font-semibold disabled:opacity-60"
                  >
                    {savingExam ? 'Saving...' : editingExamId ? 'Update Examination' : 'Publish Examination'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* TAB 2: VIEW EXAMS */}
          {activeTab === 'exams' && (
            <div className="space-y-6 ec-fade-slide-in">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold text-[var(--ec-secondary-text)] tracking-tight">Examinations</h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Sorted latest to oldest. Filter by class or subject, manage submissions, review sets, or edit exam settings.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => openCbtWizard(null)}
                    className="min-h-[44px] px-4 py-2 rounded-lg ec-btn-gradient-primary ec-btn-tactile text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    <Laptop className="w-4 h-4" />
                    <span>Create CBT Exam</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      resetCreateForm();
                      setActiveTab('create');
                    }}
                    className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-[var(--ec-secondary-text)] flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Create Paper Exam</span>
                  </button>
                </div>
              </div>

              {exams.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Filter exams by Class"
                      value={viewClassFilter}
                      onChange={(e) => {
                        setViewClassFilter(e.target.value);
                        setExamPage(0);
                      }}
                      className="min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-medium bg-white text-slate-700"
                    >
                      <option value="all">All Classes ({examFilterClasses.length})</option>
                      {examFilterClasses.map((cls) => (
                        <option key={cls} value={cls}>
                          {cls}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Filter exams by Subject"
                      value={viewSubjectFilter}
                      onChange={(e) => {
                        setViewSubjectFilter(e.target.value);
                        setExamPage(0);
                      }}
                      className="min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-medium bg-white text-slate-700"
                    >
                      <option value="all">All Subjects ({examFilterSubjects.length})</option>
                      {examFilterSubjects.map((sub) => (
                        <option key={sub} value={sub}>
                          {sub}
                        </option>
                      ))}
                    </select>
                  </div>
                  <span className="text-xs text-slate-500 tabular-nums">
                    Showing {filteredExams.length} of {exams.length} examinations
                  </span>
                </div>
              )}

              {loading ? (
                <div className="space-y-3">
                  <div className="h-24 rounded-xl border border-slate-200 ec-shimmer" />
                  <div className="h-24 rounded-xl border border-slate-200 ec-shimmer" />
                </div>
              ) : filteredExams.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
                  <ClipboardList className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                  <p className="font-semibold text-slate-800">
                    {exams.length === 0 ? 'No examinations created yet' : 'No examinations match this class/subject filter'}
                  </p>
                  <p className="text-sm text-slate-500 mt-1 mb-4">
                    {exams.length === 0
                      ? 'Launch the Fullscreen CBT Exam Wizard or create a Paper-Based examination.'
                      : 'Reset your class or subject filter, or create a new examination.'}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => openCbtWizard(null)}
                      className="min-h-[44px] px-5 py-2 rounded-lg ec-btn-gradient-primary ec-btn-tactile text-sm font-semibold inline-flex items-center gap-2"
                    >
                      <Laptop className="w-4 h-4" />
                      <span>Create CBT Exam</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        resetCreateForm();
                        setActiveTab('create');
                      }}
                      className="min-h-[44px] px-5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-700"
                    >
                      Create Paper Exam
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {pagedExams.map((ex) => {
                    const beforeStart = Date.now() < Date.parse(ex.start_time);
                    const hasMultiSets = (ex.question_sets?.length || 0) > 1;
                    const canManageExam = ex.is_exam_creator !== false || currentUser.role === 'admin';
                    const myGroupNames =
                      ex.multi_examiner_enabled && ex.my_group_ids && ex.groups
                        ? ex.groups
                            .filter((g) => ex.my_group_ids!.includes(g.id))
                            .map((g) => g.group_name)
                        : [];
                    return (
                      <div
                        key={ex.id}
                        className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ec-card-interactive"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span className="font-mono font-semibold text-[var(--ec-secondary-text)]">{ex.exam_code}</span>
                            {ex.status === 'draft' && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold text-[11px]">
                                Draft
                              </span>
                            )}
                            {(ex.class_name || ex.subject_name) && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-medium text-slate-700">
                                  {[ex.class_name, ex.subject_name].filter(Boolean).join(' — ')}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            {ex.schedule_mode === 'flexible' ? (
                              <span className="tabular-nums text-[var(--ec-primary-text)] font-medium">
                                Flexible: {ex.duration_minutes || 60}m ({new Date(ex.available_from || ex.start_time).toLocaleDateString()} – {new Date(ex.available_until || ex.end_time).toLocaleDateString()})
                              </span>
                            ) : (
                              <>
                                <span className="tabular-nums">{ex.exam_date}</span>
                                <span aria-hidden="true">·</span>
                                <span className="tabular-nums">
                                  {new Date(ex.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} –{' '}
                                  {new Date(ex.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span>+{ex.submission_window_mins}m window</span>
                            {ex.exam_mode === 'cbt' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-[var(--ec-accent-text)] tabular-nums">
                                  CBT · {ex.cbt_question_count ?? 0} Qs · {ex.cbt_total_marks ?? 0} Marks
                                </span>
                              </>
                            )}
                            {ex.exam_mode !== 'cbt' && hasMultiSets && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-medium text-[var(--ec-primary-text)]">
                                  {ex.question_sets!.length} QP Sets
                                </span>
                              </>
                            )}
                            {ex.results_returned && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-emerald-700 font-semibold">Results Returned</span>
                              </>
                            )}
                          </div>
                          <h2 className="text-lg font-bold text-[var(--ec-secondary-text)] truncate">{ex.exam_name}</h2>
                          <p className="text-xs text-slate-600">
                            {ex.assigned_student_ids.length} assigned students
                            {ex.multi_examiner_enabled
                              ? myGroupNames.length > 0 && !canManageExam
                                ? ` · Assigned: ${myGroupNames.join(', ')}`
                                : ` · Multi-Examiner (${ex.groups?.length || 0} groups)`
                              : ` · Examiner: ${ex.examiner_name || 'Assigned'}`}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => openViewSubmissions(ex)}
                            className="min-h-[42px] px-3.5 py-2 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <FileCheck className="w-4 h-4" />
                            <span>View Submissions</span>
                          </button>
                          {ex.exam_mode !== 'cbt' && (
                            <button
                              type="button"
                              disabled={!ex.qp_drive_file_id && !(ex.question_sets && ex.question_sets.length > 0)}
                              onClick={() => {
                                setPreviewQpExam(ex);
                                setPreviewQpSetId(ex.question_sets?.[0]?.id || '');
                              }}
                              className="min-h-[42px] px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
                            >
                              <Eye className="w-4 h-4" />
                              <span>{hasMultiSets ? 'Question Sets' : 'View Question Paper'}</span>
                            </button>
                          )}
                          {ex.exam_mode !== 'cbt' && hasMultiSets && canManageExam && (
                            <button
                              type="button"
                              disabled={!beforeStart || reshufflingExamId === ex.id}
                              title={
                                beforeStart
                                  ? 'Re-distribute question paper sets evenly before exam starts'
                                  : 'Reshuffling is locked once the exam has started'
                              }
                              onClick={() => void handleReshuffleSets(ex)}
                              className="min-h-[42px] px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
                            >
                              <Shuffle className="w-4 h-4" />
                              <span>{reshufflingExamId === ex.id ? 'Shuffling...' : 'Reshuffle Sets'}</span>
                            </button>
                          )}
                          {canManageExam && (
                            <>
                              <button
                                type="button"
                                onClick={() => startEditExam(ex)}
                                className="min-h-[42px] px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 whitespace-nowrap"
                              >
                                <Edit3 className="w-4 h-4" />
                                <span>{ex.status === 'draft' ? 'Resume Draft' : 'Edit'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteExamTarget(ex)}
                                className="min-h-[42px] px-3 py-2 rounded-lg border border-red-200 hover:bg-red-50 text-xs font-semibold text-red-700 flex items-center gap-1.5 whitespace-nowrap"
                              >
                                <Trash2 className="w-4 h-4" />
                                <span>Delete</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {totalExamPages > 1 && (
                    <div className="flex items-center justify-between pt-2 text-xs text-slate-600">
                      <span className="tabular-nums">
                        Page {examPage + 1} of {totalExamPages}
                      </span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={examPage === 0}
                          onClick={() => setExamPage((p) => Math.max(0, p - 1))}
                          className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white disabled:opacity-40 flex items-center gap-1"
                        >
                          <ChevronLeft className="w-4 h-4" />
                          <span>Prev</span>
                        </button>
                        <button
                          type="button"
                          disabled={examPage + 1 >= totalExamPages}
                          onClick={() => setExamPage((p) => p + 1)}
                          className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white disabled:opacity-40 flex items-center gap-1"
                        >
                          <span>Next</span>
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: DOUBTS */}
          {activeTab === 'doubts' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-bold text-[var(--ec-secondary-text)] tracking-tight">Candidate Doubts</h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    1-on-1 real-time messaging, voice clips, and screen recordings with candidates.
                  </p>
                </div>
                {selectedDoubtExam?.multi_examiner_enabled &&
                  (selectedDoubtExam.is_exam_creator || currentUser.role === 'admin') && (
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 px-3 py-2 rounded-lg border border-slate-200 bg-white cursor-pointer">
                      <input
                        type="checkbox"
                        checked={doubtsViewAllGroups}
                        onChange={(e) => setDoubtsViewAllGroups(e.target.checked)}
                        className="w-4 h-4 accent-[var(--ec-primary)]"
                      />
                      <span>View All Groups</span>
                    </label>
                  )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1.5">Select Examination</label>
                    <select
                      value={doubtsExamId}
                      onChange={(e) => {
                        setDoubtsExamId(e.target.value);
                        setDoubtsStudentId('');
                        setDoubtsViewAllGroups(false);
                      }}
                      className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm bg-white"
                    >
                      <option value="">Choose an exam...</option>
                      {exams.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.exam_code} — {ex.exam_name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <p className="text-xs font-semibold text-slate-600 mb-2">
                      {doubtGroupScope ? 'My Group Candidates' : 'Assigned Candidates'} ({doubtStudents.length})
                    </p>
                    {doubtStudents.length === 0 ? (
                      <p className="text-xs text-slate-500">No students assigned in this scope.</p>
                    ) : (
                      <div className="space-y-1.5 max-h-[360px] overflow-y-auto">
                        {doubtStudents.map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() => setDoubtsStudentId(st.id)}
                            className={`w-full text-left p-3 rounded-lg border text-xs transition-colors ${
                              doubtsStudentId === st.id
                                ? 'bg-[var(--ec-tab-active-bg)] text-[var(--ec-tab-active-text)] border-[var(--ec-tab-active-bg)]'
                                : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            <p className="font-semibold">{st.full_name}</p>
                            <p className={doubtsStudentId === st.id ? 'opacity-80' : 'text-slate-500'}>
                              {st.candidate_or_staff_id}
                            </p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="lg:col-span-8 min-h-[460px]">
                  {doubtsExamId && doubtsStudentId ? (
                    <DoubtsChat
                      examId={doubtsExamId}
                      studentId={doubtsStudentId}
                      currentUser={currentUser}
                      studentName={doubtStudents.find((s) => s.id === doubtsStudentId)?.full_name}
                    />
                  ) : (
                    <div className="h-full bg-white border border-slate-200 rounded-xl p-10 flex flex-col items-center justify-center text-center text-slate-500 text-sm">
                      <MessageSquare className="w-8 h-8 text-slate-300 mb-2" />
                      <p>Select an exam and a candidate to open the live Doubts channel.</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: PROCTOR EXAM */}
          {activeTab === 'proctor' && (
            <div className="space-y-5">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold text-[var(--ec-secondary-text)] tracking-tight">Live Exam Proctoring</h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Monitor candidate camera, microphone, screen share, and activity integrity logs in real time.
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row flex-wrap gap-2">
                  {selectedProctorExam?.multi_examiner_enabled &&
                    (selectedProctorExam.is_exam_creator || currentUser.role === 'admin') && (
                      <label className="min-h-[42px] px-3 rounded-lg border border-slate-300 bg-white inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={proctorViewAllGroups}
                          onChange={(e) => setProctorViewAllGroups(e.target.checked)}
                          className="w-4 h-4 accent-[var(--ec-primary)]"
                        />
                        <span>View All Groups</span>
                      </label>
                    )}

                  <select
                    value={proctorExamId}
                    onChange={(e) => {
                      setProctorExamId(e.target.value);
                      setProctorViewAllGroups(false);
                    }}
                    className="min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm bg-white"
                  >
                    <option value="">Select Exam...</option>
                    {exams.map((ex) => (
                      <option key={ex.id} value={ex.id}>
                        {ex.exam_code} — {ex.exam_name}
                      </option>
                    ))}
                  </select>

                  <select
                    value={proctorStudentId}
                    onChange={(e) => setProctorStudentId(e.target.value)}
                    className="min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm bg-white"
                  >
                    <option value="">Select Student...</option>
                    {visibleProctorSubs.map((sub) => (
                      <option key={sub.student_id} value={sub.student_id}>
                        {sub.student_name || 'Student'} ({sub.status}
                        {sub.set_label ? ` · ${sub.set_label}` : ''})
                      </option>
                    ))}
                  </select>

                  {selectedProctorExam && activeProctorSub && (
                    <button
                      type="button"
                      onClick={() =>
                        setRecordingPlayerTarget({
                          exam: selectedProctorExam,
                          studentId: activeProctorSub.student_id,
                          studentName: activeProctorSub.student_name || 'Student',
                          candidateId: activeProctorSub.candidate_id,
                          submission: activeProctorSub,
                        })
                      }
                      className="min-h-[42px] px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 bg-white text-xs font-semibold text-slate-700 flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <Film className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                      <span>
                        View Recording
                        {(activeProctorSub.recording_chunk_count ?? 0) > 0
                          ? ` (${activeProctorSub.recording_chunk_count})`
                          : ''}
                      </span>
                    </button>
                  )}

                  {selectedProctorExam && activeProctorSub && (
                    <button
                      type="button"
                      onClick={() =>
                        openLateOverrideModal(
                          selectedProctorExam,
                          activeProctorSub.student_id,
                          activeProctorSub.student_name || 'Student',
                          activeProctorSub.candidate_id,
                        )
                      }
                      className="min-h-[42px] px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 bg-white text-xs font-semibold text-slate-700 flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <Clock className="w-3.5 h-3.5 text-[var(--ec-accent-text)]" />
                      <span>Late Override</span>
                    </button>
                  )}

                  {proctorStudentId && (
                    <button
                      type="button"
                      onClick={() => setProctorNonce((n) => n + 1)}
                      className="min-h-[42px] px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 bg-white text-xs font-semibold text-slate-700 flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Reconnect Stream</span>
                    </button>
                  )}
                </div>
              </div>

              {activeProctorSub ? (
                <div className="space-y-5">
                  <audio ref={micAudioRef} autoPlay playsInline className="hidden" />
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* Camera + Audio Feed */}
                    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2 text-xs font-semibold text-[var(--ec-secondary-text)]">
                        <span className="flex items-center gap-1.5">
                          <Camera className="w-4 h-4 text-[var(--ec-primary-text)]" />
                          Camera &amp; Microphone Feed
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="flex items-center gap-1 text-slate-500">
                            <Mic className="w-3.5 h-3.5" />
                            {micStream
                              ? micMuted
                                ? 'Muted (Local)'
                                : 'Live Audio Active'
                              : proctorStatus === 'connecting'
                                ? 'Establishing Stream...'
                                : proctorStatus === 'disconnected'
                                  ? 'Connection Interrupted'
                                  : 'Awaiting Student Stream'}
                          </span>
                          {micStream && (
                            <button
                              type="button"
                              onClick={() => {
                                if (audioBlocked && micAudioRef.current) {
                                  micAudioRef.current.muted = false;
                                  micAudioRef.current
                                    .play()
                                    .then(() => {
                                      setAudioBlocked(false);
                                      setMicMuted(false);
                                    })
                                    .catch(() => {});
                                  return;
                                }
                                setMicMuted((m) => !m);
                              }}
                              className={`min-h-[28px] px-2 rounded border text-[11px] font-semibold flex items-center gap-1 ${
                                audioBlocked
                                  ? 'border-amber-300 bg-amber-50 text-amber-800'
                                  : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                              }`}
                            >
                              {micMuted || audioBlocked ? (
                                <VolumeX className="w-3 h-3" />
                              ) : (
                                <Volume2 className="w-3 h-3" />
                              )}
                              <span>
                                {audioBlocked ? 'Enable Audio' : micMuted ? 'Unmute' : 'Mute'}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="aspect-video bg-slate-900 flex items-center justify-center relative">
                        {camStream ? (
                          <video ref={camVideoRef} muted autoPlay playsInline className="w-full h-full object-cover" />
                        ) : (
                          <p className="text-xs text-slate-400 px-4 text-center">
                            {studentCaps && !studentCaps.cam
                              ? `${activeProctorSub.student_name} camera feed is paused or disconnected.`
                              : proctorStatus === 'connecting'
                                ? `Signaling complete — connecting live camera & mic stream from ${activeProctorSub.student_name}...`
                                : proctorStatus === 'disconnected'
                                  ? `WebRTC connection interrupted (network/NAT restriction). Click Reconnect Stream to retry.`
                                  : `Waiting for WebRTC camera & mic stream from ${activeProctorSub.student_name}...`}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Screen Share / Mobile Proctoring Mode Feed */}
                    {(() => {
                      const isMobileProctor =
                        activeProctorSub.proctor_mode === 'mobile_fullscreen_cam_mic' ||
                        activeProctorSub.client_platform === 'mobile';
                      return (
                        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                          <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2 text-xs font-semibold text-[var(--ec-secondary-text)]">
                            <span className="flex items-center gap-1.5">
                              {isMobileProctor ? (
                                <Smartphone className="w-4 h-4 text-[var(--ec-primary-text)]" />
                              ) : (
                                <Monitor className="w-4 h-4 text-[var(--ec-accent-text)]" />
                              )}
                              <span>
                                {isMobileProctor
                                  ? 'Mobile Proctored (Fullscreen + Cam + Mic)'
                                  : 'Desktop (Screen + Cam + Mic)'}
                              </span>
                            </span>
                            <span className="text-slate-500">
                              {screenStream
                                ? 'Receiving Screen'
                                : isMobileProctor
                                  ? 'Fullscreen Lock Active'
                                  : studentCaps && !studentCaps.screen
                                    ? 'Screen Share Inactive'
                                    : proctorStatus === 'connecting'
                                      ? 'Establishing Stream...'
                                      : proctorStatus === 'disconnected'
                                        ? 'Connection Interrupted'
                                        : 'Awaiting Screen Share'}
                            </span>
                          </div>
                          <div className="aspect-video bg-slate-900 flex items-center justify-center">
                            {screenStream ? (
                              <video ref={screenVideoRef} muted autoPlay playsInline className="w-full h-full object-contain" />
                            ) : (
                              <p className="text-xs text-slate-400 px-4 text-center">
                                {isMobileProctor
                                  ? 'Mobile candidate is monitored via Fullscreen Lock + Front Camera + Mic + Split-Screen Detection (screen capture is disabled on mobile browsers).'
                                  : studentCaps && !studentCaps.screen
                                    ? 'No active screen share from candidate.'
                                    : proctorStatus === 'connecting'
                                      ? 'Signaling complete — connecting candidate screen share...'
                                      : proctorStatus === 'disconnected'
                                        ? 'Screen share connection interrupted. Click Reconnect Stream to retry.'
                                        : 'Student screen share appears automatically once they enter the exam room.'}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Proctoring Warnings Dispatch & Audit Log */}
                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-[var(--ec-accent-text)] shrink-0" />
                        <div>
                          <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                            Send Proctoring Warning · {activeProctorSub.student_name}
                          </h2>
                          <p className="text-xs text-slate-500">
                            Delivers an instant non-ignorable modal alert with sound chime to the candidate without interrupting their exam timer.
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-mono tabular-nums text-slate-500">
                        {proctorWarnings.length} sent
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {WARNING_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          disabled={sendingWarning}
                          onClick={() => handleSendProctorWarning(undefined, preset)}
                          className="min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 text-left transition-colors disabled:opacity-50"
                        >
                          + {preset}
                        </button>
                      ))}
                    </div>

                    <form onSubmit={handleSendProctorWarning} className="flex flex-col sm:flex-row gap-2">
                      <select
                        value={warningSeverity}
                        onChange={(e) => setWarningSeverity(e.target.value as ProctorWarningSeverity)}
                        aria-label="Warning severity"
                        className="min-h-[42px] rounded-lg border border-slate-300 px-3 text-xs font-semibold bg-white shrink-0"
                      >
                        <option value="info">Notice (Info)</option>
                        <option value="strict">Strict Warning</option>
                      </select>
                      <input
                        type="text"
                        value={warningMessage}
                        onChange={(e) => setWarningMessage(e.target.value)}
                        placeholder="Type custom warning message for candidate..."
                        className="flex-1 min-h-[42px] rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[var(--ec-primary)] focus:outline-none focus:ring-2 focus:ring-[rgba(var(--ec-primary-rgb),0.2)]"
                      />
                      <button
                        type="submit"
                        disabled={!warningMessage.trim() || sendingWarning}
                        className={`min-h-[42px] px-4 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50 ec-btn-tactile ${
                          warningSeverity === 'strict'
                            ? 'bg-red-600 hover:bg-red-700 text-white'
                            : 'bg-[var(--ec-accent)] hover:opacity-90 text-[var(--ec-on-accent)]'
                        }`}
                      >
                        <Bell className="w-3.5 h-3.5" />
                        <span>{sendingWarning ? 'Sending...' : 'Send Warning'}</span>
                      </button>
                    </form>

                    {proctorWarnings.length > 0 && (
                      <div className="divide-y divide-slate-100 max-h-52 overflow-y-auto border-t border-slate-100 pt-2">
                        {[...proctorWarnings].reverse().map((w) => (
                          <div key={w.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`px-2 py-0.5 rounded font-semibold uppercase text-[10px] shrink-0 ${
                                  w.severity === 'strict'
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {w.severity}
                              </span>
                              <span className="font-medium text-slate-800 break-words">{w.message}</span>
                            </div>
                            <div className="flex items-center gap-2.5 text-[11px] text-slate-500 font-mono tabular-nums shrink-0">
                              <span
                                className={
                                  w.acknowledged_at
                                    ? 'text-emerald-700 font-semibold'
                                    : 'text-amber-700 font-semibold'
                                }
                              >
                                {w.acknowledged_at
                                  ? `Ack ${new Date(w.acknowledged_at).toLocaleTimeString()}`
                                  : 'Pending Ack'}
                              </span>
                              <span>{new Date(w.sent_at).toLocaleTimeString()}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Activity & Integrity Telemetry */}
                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-3">
                      <div>
                        <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                          Activity &amp; Integrity Log · {activeProctorSub.student_name}
                        </h2>
                        <p className="text-xs text-slate-500">
                          Candidate ID: {activeProctorSub.candidate_id || '—'} · Status: {activeProctorSub.status}
                        </p>
                      </div>
                      <div className="flex items-center gap-6 text-xs">
                        <div>
                          <span className="text-slate-500 block">Tab Switches</span>
                          <span
                            className={`font-mono font-bold text-base tabular-nums ${
                              activeProctorSub.tab_switch_count > 0 ? 'text-[var(--ec-accent-text)]' : 'text-emerald-700'
                            }`}
                          >
                            {activeProctorSub.tab_switch_count}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Started At</span>
                          <span className="font-mono tabular-nums text-slate-800">
                            {activeProctorSub.started_at
                              ? new Date(activeProctorSub.started_at).toLocaleTimeString()
                              : '—'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Submitted At</span>
                          <span className="font-mono tabular-nums text-slate-800">
                            {activeProctorSub.submitted_at
                              ? new Date(activeProctorSub.submitted_at).toLocaleTimeString()
                              : '—'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {activeProctorSub.proctor_logs.length === 0 ? (
                      <p className="text-sm text-slate-500">No proctoring events recorded for this candidate yet.</p>
                    ) : (
                      <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                        {[...activeProctorSub.proctor_logs].reverse().map((log, i) => (
                          <div key={i} className="py-2 flex items-center justify-between gap-3 text-xs">
                            <span className="font-medium text-slate-800 capitalize">
                              {log.type.replace(/_/g, ' ')} {log.detail ? `· ${log.detail}` : ''}
                            </span>
                            <span className="font-mono tabular-nums text-slate-500 shrink-0">
                              {new Date(log.timestamp).toLocaleTimeString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
                  Select an examination and an assigned student to monitor their feeds and integrity logs.
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {instBrand?.tagline && (
        <footer className="border-t border-slate-200 bg-white py-3 px-4 text-center text-xs text-slate-500">
          {instBrand.tagline}
        </footer>
      )}

      {/* View Question Paper Modal (Multi-Set Switcher & Reshuffle) */}
      {previewQpExam && (previewQpExam.qp_drive_file_id || (previewQpExam.question_sets && previewQpExam.question_sets.length > 0)) && (() => {
        const sets = previewQpExam.question_sets || [];
        const activeSet =
          sets.find((s) => s.id === previewQpSetId) || sets[0] || null;
        const activeFileId = activeSet?.drive_file_id || previewQpExam.qp_drive_file_id!;
        const beforeStart = Date.now() < Date.parse(previewQpExam.start_time);
        const canManage = previewQpExam.is_exam_creator !== false || currentUser.role === 'admin';
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center sm:p-4">
            <div className="bg-white w-full h-full sm:h-[90vh] sm:max-w-4xl sm:rounded-xl flex flex-col overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)] truncate">
                    Question Paper · {previewQpExam.exam_name}
                  </h2>
                  {sets.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1">
                      {sets.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setPreviewQpSetId(s.id || '')}
                          className={`px-2.5 py-1 rounded-md border text-xs font-semibold ${
                            (activeSet?.id || '') === (s.id || '')
                              ? 'bg-[var(--ec-primary)] text-[var(--ec-on-primary)] border-[var(--ec-primary)]'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {s.set_label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {sets.length > 1 && canManage && (
                    <button
                      type="button"
                      disabled={!beforeStart || reshufflingExamId === previewQpExam.id}
                      onClick={() => void handleReshuffleSets(previewQpExam)}
                      className="min-h-[36px] px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 disabled:opacity-40"
                    >
                      <Shuffle className="w-3.5 h-3.5" />
                      <span>{beforeStart ? 'Reshuffle Sets' : 'Shuffle Locked'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setPreviewQpExam(null)}
                    className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>
              <div className="flex-1 p-3 overflow-hidden">
                <PdfViewer
                  fileId={activeFileId}
                  title={`${previewQpExam.exam_code}${activeSet ? ` (${activeSet.set_label})` : ''} Question Paper`}
                  allowDownload
                />
              </div>
            </div>
          </div>
        );
      })()}

      {/* View Submissions Modal (Fullscreen on Mobile) */}
      {submissionsExam && (() => {
        const myGroupIds = submissionsExam.my_group_ids || [];
        const canViewAll = submissionsExam.is_exam_creator || currentUser.role === 'admin';
        const showGroupFilterNotice =
          submissionsExam.multi_examiner_enabled && !subsViewAllGroups && myGroupIds.length > 0;
        const myGroupStudentIds = new Set(
          (submissionsExam.groups || [])
            .filter((g) => myGroupIds.includes(g.id))
            .flatMap((g) => g.student_ids),
        );
        const displayedSubmissions = showGroupFilterNotice
          ? submissionsList.filter((s) => myGroupStudentIds.has(s.student_id))
          : submissionsList;
        const myGroupsAlreadyReturned =
          myGroupIds.length > 0 &&
          (submissionsExam.groups || [])
            .filter((g) => myGroupIds.includes(g.id))
            .every((g) => g.results_returned);
        const nowMs = Date.now();
        const closeMs =
          Date.parse(submissionsExam.end_time) +
          (submissionsExam.submission_window_mins || 5) * 60_000;
        const assignmentMap = new Map(
          (submissionsExam.student_assignments || []).map((a) => [a.student_id, a]),
        );

        return (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center sm:p-4">
            <div className="bg-[#F8F9FA] w-full h-full sm:h-[90vh] sm:max-w-5xl sm:rounded-xl border border-slate-200 flex flex-col overflow-hidden">
              <header className="bg-white px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <h2 className="font-display font-bold text-lg text-[var(--ec-secondary-text)] truncate">
                    Submissions · {submissionsExam.exam_name}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {submissionsExam.exam_code} · {displayedSubmissions.length} candidate(s)
                    {submissionsExam.multi_examiner_enabled && submissionsExam.groups?.length
                      ? ` · ${submissionsExam.groups
                          .map((g) => `${g.group_name}: ${g.results_returned ? 'Returned' : 'Pending'}`)
                          .join(' | ')}`
                      : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {submissionsExam.multi_examiner_enabled && canViewAll && (
                    <label className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={subsViewAllGroups}
                        onChange={(e) => setSubsViewAllGroups(e.target.checked)}
                        className="w-3.5 h-3.5 accent-[var(--ec-primary)]"
                      />
                      <span>View All Groups</span>
                    </label>
                  )}

                  {submissionsExam.multi_examiner_enabled && myGroupIds.length > 0 && (
                    <button
                      type="button"
                      disabled={returningGroup || myGroupsAlreadyReturned || submissionsExam.results_returned}
                      onClick={() => void handleReturnMyGroup()}
                      className="min-h-[42px] px-3.5 py-2 rounded-lg border border-[var(--ec-primary)] bg-white hover:bg-[var(--ec-primary-soft)] text-[var(--ec-primary-text)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>
                        {myGroupsAlreadyReturned || submissionsExam.results_returned
                          ? 'My Group Returned'
                          : returningGroup
                            ? 'Returning...'
                            : 'Return My Group'}
                      </span>
                    </button>
                  )}

                  {(!submissionsExam.multi_examiner_enabled || canViewAll) && (
                    <button
                      type="button"
                      disabled={returningAll || submissionsExam.results_returned}
                      onClick={handleReturnAll}
                      className="min-h-[42px] px-4 py-2 rounded-lg bg-[var(--ec-accent)] hover:opacity-90 text-[var(--ec-on-accent)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>
                        {submissionsExam.results_returned
                          ? 'Results Returned'
                          : returningAll
                            ? 'Returning...'
                            : submissionsExam.multi_examiner_enabled
                              ? 'Return All Groups'
                              : 'Return All'}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setSubmissionsExam(null)}
                    className="min-h-[42px] min-w-[42px] rounded-lg border border-slate-200 hover:bg-slate-50 flex items-center justify-center"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </header>

              {cbtBatchProgress && (
                <div className="bg-white border-b border-slate-200 px-5 py-3 space-y-1.5 shrink-0">
                  <div className="flex items-center justify-between text-xs font-semibold text-[var(--ec-secondary-text)] tabular-nums">
                    <span>{cbtBatchProgress.label}</span>
                    <span>{cbtBatchProgress.percent}%</span>
                  </div>
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[var(--ec-primary)] transition-all duration-150"
                      style={{ width: `${Math.max(4, Math.min(100, cbtBatchProgress.percent))}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex-1 overflow-y-auto p-4 sm:p-6">
                {loadingSubs ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="h-36 bg-white rounded-xl border border-slate-200 animate-pulse" />
                    <div className="h-36 bg-white rounded-xl border border-slate-200 animate-pulse" />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {displayedSubmissions.map((sub) => {
                      const sa = assignmentMap.get(sub.student_id) || null;
                      const groupObj =
                        sub.group_name ||
                        submissionsExam.groups?.find((g) => g.student_ids.includes(sub.student_id))
                          ?.group_name ||
                        null;
                      const lateActive = Boolean(
                        sa?.late_submission_allowed &&
                          (!sa.late_submission_deadline ||
                            nowMs <= Date.parse(sa.late_submission_deadline)),
                      );
                      const showLateBtn =
                        nowMs > closeMs || sub.status === 'unattempted' || lateActive;

                      return (
                        <div key={sub.student_id} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="font-semibold text-[var(--ec-secondary-text)]">{sub.student_name}</h3>
                                {(sub.set_label || sa?.set_label) && (
                                  <span className="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 font-mono text-[11px] font-semibold text-slate-700">
                                    {sub.set_label || sa?.set_label}
                                  </span>
                                )}
                                {groupObj && (
                                  <span className="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-[11px] text-slate-600">
                                    {groupObj}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-500 mt-0.5">
                                {sub.candidate_id || '—'} {sub.class_name ? `· ${sub.class_name}` : ''}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <span
                                className={`text-xs font-semibold capitalize block ${
                                  sub.status === 'submitted'
                                    ? 'text-emerald-700'
                                    : sub.status === 'unattempted'
                                      ? 'text-red-600'
                                      : 'text-[var(--ec-accent-text)]'
                                }`}
                              >
                                {sub.status.replace('_', ' ')}
                              </span>
                              {sub.is_late_submission && (
                                <span
                                  title={`Late Submission Approved${sa?.late_override_reason ? ` · Reason: ${sa.late_override_reason}` : ''}${sa?.late_submission_deadline ? ` · Deadline: ${new Date(sa.late_submission_deadline).toLocaleString()}` : ''}`}
                                  className="text-[11px] font-semibold text-amber-700 block cursor-help"
                                >
                                  Late Submission
                                </span>
                              )}
                              {lateActive && (
                                <span className="text-[11px] font-medium text-[var(--ec-primary-text)] block">
                                  Override Open
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="text-xs text-slate-600 flex flex-wrap items-center gap-3 tabular-nums">
                            <span>Tab switches: {sub.tab_switch_count}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              Marks:{' '}
                              {sub.total_marks !== null &&
                              sub.total_marks !== undefined &&
                              (sub.is_checked || submissionsExam.exam_mode === 'cbt')
                                ? sub.total_marks
                                : 'Pending'}
                            </span>
                            {submissionsExam.exam_mode === 'cbt' && (sub.needs_review_count ?? 0) > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-700 font-semibold">
                                  Needs Review ({sub.needs_review_count})
                                </span>
                              </>
                            )}
                            {sub.checked_sheet_file_id && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[var(--ec-primary-text)] font-medium">
                                  {submissionsExam.exam_mode === 'cbt' ? 'Q&A PDF Saved' : 'Checked PDF Saved'}
                                </span>
                              </>
                            )}
                          </div>

                          <div className="flex flex-wrap gap-2 pt-1">
                            {submissionsExam.exam_mode === 'cbt' ? (
                              <>
                                <button
                                  type="button"
                                  disabled={sub.status === 'not_started'}
                                  onClick={() => setCbtReviewStudentId(sub.student_id)}
                                  className="min-h-[38px] px-3.5 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  <span>
                                    {(sub.needs_review_count ?? 0) > 0
                                      ? 'Review Subjective & Grade'
                                      : 'Review & Override'}
                                  </span>
                                </button>
                                {sub.checked_sheet_file_id && (
                                  <button
                                    type="button"
                                    onClick={() => setViewingAnswerSub(sub)}
                                    className="min-h-[38px] px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                    <span>View Q&amp;A PDF</span>
                                  </button>
                                )}
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={!sub.answer_sheet_file_id}
                                  onClick={() => setViewingAnswerSub(sub)}
                                  className="min-h-[38px] px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 disabled:opacity-40"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>View Booklet</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={!sub.answer_sheet_file_id}
                                  onClick={() => setOnlineCheckingSub(sub)}
                                  className="min-h-[38px] px-3 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  <span>{sub.is_checked ? 'Re-Check Online' : 'Check Online'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={!sub.answer_sheet_file_id}
                                  onClick={() => {
                                    setOfflineSub(sub);
                                    setOfflineMarks(sub.total_marks !== null ? String(sub.total_marks) : '');
                                    setOfflineFileId(sub.checked_sheet_file_id);
                                  }}
                                  className="min-h-[38px] px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 disabled:opacity-40"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  <span>Check Offline</span>
                                </button>
                              </>
                            )}
                            {(sub.status !== 'not_started' || (sub.recording_chunk_count ?? 0) > 0) && (
                              <button
                                type="button"
                                onClick={() =>
                                  setRecordingPlayerTarget({
                                    exam: submissionsExam,
                                    studentId: sub.student_id,
                                    studentName: sub.student_name || 'Student',
                                    candidateId: sub.candidate_id,
                                    submission: sub,
                                  })
                                }
                                className="min-h-[38px] px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5"
                              >
                                <Film className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                                <span>
                                  Recording
                                  {(sub.recording_chunk_count ?? 0) > 0 ? ` (${sub.recording_chunk_count})` : ''}
                                </span>
                              </button>
                            )}
                            {showLateBtn && (
                              <button
                                type="button"
                                onClick={() =>
                                  openLateOverrideModal(
                                    submissionsExam,
                                    sub.student_id,
                                    sub.student_name || 'Student',
                                    sub.candidate_id,
                                  )
                                }
                                className={`min-h-[38px] px-3 rounded-lg border text-xs font-semibold flex items-center gap-1.5 ${
                                  lateActive
                                    ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                    : 'border-slate-300 hover:bg-slate-50 text-slate-700'
                                }`}
                              >
                                <Clock className="w-3.5 h-3.5" />
                                <span>{lateActive ? 'Manage Late Access' : 'Allow Late Submission'}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Per-Student Late Submission Override Modal */}
      {lateOverrideTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center sm:p-4">
          <div className="bg-white w-full h-full sm:h-auto sm:max-w-md sm:rounded-xl border border-slate-200 flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                  Late Submission Override
                </h2>
                <p className="text-xs text-slate-500">
                  {lateOverrideTarget.studentName}
                  {lateOverrideTarget.candidateId ? ` · ${lateOverrideTarget.candidateId}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLateOverrideTarget(null)}
                className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
                <Lock className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Strict Submission-Only Mode: Granting a late override unlocks Answer Booklet upload only. The Question Paper remains permanently locked.
                </span>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-600">Override Duration</label>
                <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 rounded-lg text-xs">
                  {(
                    [
                      { id: 'preset', label: 'Quick Preset' },
                      { id: 'custom', label: 'Custom Time' },
                      { id: 'manual', label: 'Until Closed' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setLateMode(m.id)}
                      className={`py-2 rounded-md font-semibold ${
                        lateMode === m.id
                          ? 'bg-white text-[var(--ec-secondary-text)] shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {lateMode === 'preset' && (
                <div className="grid grid-cols-4 gap-2">
                  {[5, 10, 15, 30].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => setLatePresetMins(mins)}
                      className={`min-h-[40px] rounded-lg border text-xs font-mono font-semibold ${
                        latePresetMins === mins
                          ? 'border-[var(--ec-primary)] bg-[var(--ec-primary-soft)] text-[var(--ec-secondary-text)]'
                          : 'border-slate-300 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      +{mins}m
                    </button>
                  ))}
                </div>
              )}

              {lateMode === 'custom' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Override Expiry Date &amp; Time
                  </label>
                  <input
                    type="datetime-local"
                    value={lateCustomDatetime}
                    onChange={(e) => setLateCustomDatetime(e.target.value)}
                    className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                  />
                </div>
              )}

              {lateMode === 'manual' && (
                <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3">
                  Upload access remains open until the student submits once or you manually revoke access.
                </p>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Reason / Audit Note (optional)
                </label>
                <input
                  type="text"
                  value={lateReason}
                  onChange={(e) => setLateReason(e.target.value)}
                  placeholder="e.g. Network drop during PDF upload"
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                {lateOverrideTarget.assignment?.late_submission_allowed ? (
                  <button
                    type="button"
                    disabled={savingLateOverride}
                    onClick={() => void handleApplyLateOverride(false)}
                    className="min-h-[42px] px-4 rounded-lg border border-red-300 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 disabled:opacity-50"
                  >
                    Revoke Late Access
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setLateOverrideTarget(null)}
                    className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-xs font-medium text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savingLateOverride}
                    onClick={() => void handleApplyLateOverride(true)}
                    className="min-h-[42px] px-4 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold disabled:opacity-50"
                  >
                    {savingLateOverride ? 'Saving...' : 'Grant Late Submission'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* View Student Answer Booklet Modal */}
      {viewingAnswerSub && (viewingAnswerSub.checked_sheet_file_id || viewingAnswerSub.answer_sheet_file_id) && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 flex items-center justify-center sm:p-4">
          <div className="bg-white w-full h-full sm:h-[90vh] sm:max-w-4xl sm:rounded-xl flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                Answer Booklet · {viewingAnswerSub.student_name}
              </h2>
              <button
                type="button"
                onClick={() => setViewingAnswerSub(null)}
                className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 p-3 overflow-hidden">
              <PdfViewer
                fileId={(viewingAnswerSub.checked_sheet_file_id || viewingAnswerSub.answer_sheet_file_id)!}
                title={`${viewingAnswerSub.student_name} Answer Sheet`}
                allowDownload
              />
            </div>
          </div>
        </div>
      )}

      {/* Offline Check Modal */}
      {offlineSub && submissionsExam && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center sm:p-4">
          <div className="bg-white w-full h-full sm:h-auto sm:max-w-md sm:rounded-xl border border-slate-200 flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                Offline Check · {offlineSub.student_name}
              </h2>
              <button
                type="button"
                onClick={() => setOfflineSub(null)}
                className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveOfflineCheck} className="p-5 space-y-4">
              {offlineSub.answer_sheet_file_id && (
                <a
                  href={getAuthorizedFileUrl(offlineSub.answer_sheet_file_id, true)}
                  download
                  className="min-h-[44px] w-full rounded-lg border border-slate-300 hover:bg-slate-50 text-sm font-medium text-[var(--ec-secondary-text)] flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  <span>1. Download Submitted Answer Booklet</span>
                </a>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  2. Upload Checked PDF
                </label>
                <label className="min-h-[44px] w-full px-4 py-2 rounded-lg border border-dashed border-slate-300 hover:bg-slate-50 text-sm text-slate-700 flex items-center justify-center gap-2 cursor-pointer">
                  <Upload className="w-4 h-4 text-[var(--ec-primary-text)]" />
                  <span>
                    {uploadingOffline
                      ? 'Uploading Checked PDF...'
                      : offlineFileId
                        ? 'Checked PDF Ready (Click to Replace)'
                        : 'Select Checked PDF'}
                  </span>
                  <input type="file" accept="application/pdf" onChange={handleOfflinePdfUpload} className="hidden" />
                </label>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">3. Total Marks</label>
                <input
                  type="number"
                  required
                  step={0.5}
                  min={0}
                  value={offlineMarks}
                  onChange={(e) => setOfflineMarks(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setOfflineSub(null)}
                  className="min-h-[44px] px-4 rounded-lg border border-slate-300 text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!offlineFileId || savingOffline}
                  className="min-h-[44px] px-5 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-sm font-semibold disabled:opacity-50"
                >
                  {savingOffline ? 'Saving...' : 'Save Evaluation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Online Exam Checker Overlay */}
      {onlineCheckingSub && submissionsExam && (
        <OnlineExamChecker
          exam={submissionsExam}
          submission={onlineCheckingSub}
          currentUser={currentUser}
          onClose={() => setOnlineCheckingSub(null)}
          onSaved={(saved) => {
            setSubmissionsList((prev) =>
              prev.map((s) => (s.student_id === saved.student_id ? { ...s, ...saved } : s)),
            );
            setOnlineCheckingSub(null);
            setNotice(`Checked paper saved for ${onlineCheckingSub.student_name}.`);
          }}
        />
      )}

      {/* CBT Hybrid Review & Grading Modal */}
      {cbtReviewStudentId && submissionsExam && (
        <CbtReviewModal
          exam={submissionsExam}
          studentId={cbtReviewStudentId}
          currentUser={currentUser}
          onClose={() => setCbtReviewStudentId(null)}
          onSaved={(saved) => {
            setSubmissionsList((prev) =>
              prev.map((s) => (s.student_id === saved.student_id ? { ...s, ...saved } : s)),
            );
            setCbtReviewStudentId(null);
            setNotice('CBT review grades & Q&A PDF saved.');
          }}
        />
      )}

      {/* Fullscreen CBT Exam Creation & Editing Wizard Modal */}
      <CbtExamWizardModal
        isOpen={cbtWizardOpen}
        editingExam={cbtWizardExam}
        currentUser={currentUser}
        teachers={teachers}
        students={students}
        studentGroups={groups}
        onClose={() => {
          setCbtWizardOpen(false);
          setCbtWizardExam(null);
        }}
        onSaved={async (_saved, status) => {
          setCbtWizardOpen(false);
          setCbtWizardExam(null);
          setNotice(status === 'draft' ? 'CBT exam saved as draft.' : 'CBT exam published successfully.');
          setActiveTab('exams');
          await loadData();
        }}
      />

      {/* Proctoring Composite Video Playback Modal */}
      {recordingPlayerTarget && (
        <ProctorRecordingPlayerModal
          examId={recordingPlayerTarget.exam.id}
          examCode={recordingPlayerTarget.exam.exam_code}
          examName={recordingPlayerTarget.exam.exam_name}
          studentId={recordingPlayerTarget.studentId}
          studentName={recordingPlayerTarget.studentName}
          candidateId={recordingPlayerTarget.candidateId}
          submission={recordingPlayerTarget.submission}
          onClose={() => setRecordingPlayerTarget(null)}
        />
      )}

      {/* Preview Compressed QP PDF Modal */}
      {previewCompressedModalOpen && pendingQpFile?.result && (
        <div className="fixed inset-0 z-[115] bg-slate-900/75 flex items-center justify-center sm:p-4">
          <div className="bg-white w-full h-full sm:h-[90vh] sm:max-w-4xl sm:rounded-xl border border-slate-200 flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)] truncate">
                  Preview Compressed Question Paper · {pendingQpFile.result.fileName}
                </h2>
                <p className="text-xs text-slate-500 tabular-nums">
                  {formatBytesReadable(pendingQpFile.result.originalBytes)} →{' '}
                  {formatBytesReadable(pendingQpFile.result.compressedBytes)} (
                  {pendingQpFile.result.savedPercent > 0
                    ? `-${pendingQpFile.result.savedPercent}% saved`
                    : 'original'}
                  ) · {pendingQpFile.result.pageCount} page(s)
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={pendingQpFile.uploading}
                  onClick={() => void confirmUploadPendingQp()}
                  className="min-h-[38px] px-4 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{pendingQpFile.uploading ? 'Uploading...' : 'Confirm & Upload to Drive'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewCompressedModalOpen(false)}
                  className="min-h-[38px] min-w-[38px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="flex-1 bg-slate-100 p-2">
              <iframe
                src={pendingQpFile.result.blobUrl}
                title="Compressed Question Paper Preview"
                className="w-full h-full rounded-lg border border-slate-200 bg-white"
              />
            </div>
          </div>
        </div>
      )}

      {/* Delete Exam Confirmation Modal */}
      {deleteExamTarget && (
        <DeleteExamModal
          exam={deleteExamTarget}
          onClose={() => setDeleteExamTarget(null)}
          onDeleted={(res) => {
            setExams((prev) => prev.filter((e) => e.id !== res.examId));
            setDeleteExamTarget(null);
            setNotice(
              `Examination deleted (${res.driveDeletedCount} Drive asset(s) removed${
                res.preservedBankCount > 0 ? `, ${res.preservedBankCount} Question Bank item(s) preserved` : ''
              }).`,
            );
          }}
        />
      )}
    </div>
  );
};
