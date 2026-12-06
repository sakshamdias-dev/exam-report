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
} from 'lucide-react';
import { apiFetch, fileToBase64, getAuthorizedFileUrl, loadActiveRouteState, saveActiveRouteState } from '../lib/api.ts';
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
import { DoubtsChat } from './DoubtsChat.tsx';
import { OnlineExamChecker } from './OnlineExamChecker.tsx';
import { PdfViewer } from './PdfViewer.tsx';
import type {
  Exam,
  ProctorWarning,
  ProctorWarningSeverity,
  QPQuestionPart,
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

  // Exam pagination
  const [examPage, setExamPage] = useState(0);
  const EXAMS_PER_PAGE = 8;

  // Create / Edit Exam Form
  const [editingExamId, setEditingExamId] = useState<string | null>(null);
  const [examCode, setExamCode] = useState(`EXM-${Math.floor(1000 + Math.random() * 9000)}`);
  const [examName, setExamName] = useState('');
  const [examDate, setExamDate] = useState(new Date().toISOString().slice(0, 10));
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('10:00');
  const [subWindowMins, setSubWindowMins] = useState('5');
  const [qpFileId, setQpFileId] = useState<string | null>(null);
  const [uploadingQp, setUploadingQp] = useState(false);
  const [qpStructure, setQpStructure] = useState<QPQuestionPart[]>([]);
  const [examinerId, setExaminerId] = useState(currentUser.id);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [classFilter, setClassFilter] = useState('all');
  const [newGroupName, setNewGroupName] = useState('');
  const [savingExam, setSavingExam] = useState(false);

  // View QP modal
  const [previewQpExam, setPreviewQpExam] = useState<Exam | null>(null);

  // View Submissions modal
  const [submissionsExam, setSubmissionsExam] = useState<Exam | null>(null);
  const [submissionsList, setSubmissionsList] = useState<Submission[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [returningAll, setReturningAll] = useState(false);
  const [viewingAnswerSub, setViewingAnswerSub] = useState<Submission | null>(null);
  const [onlineCheckingSub, setOnlineCheckingSub] = useState<Submission | null>(null);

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

  // Proctor Tab
  const [proctorExamId, setProctorExamIdState] = useState(() => savedRoute.proctorExamId || '');
  const setProctorExamId = (id: string) => {
    setProctorExamIdState(id);
    saveActiveRouteState(currentUser.id, { proctorExamId: id });
  };
  const [proctorStudentId, setProctorStudentId] = useState('');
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

  async function loadData() {
    setLoading(true);
    setError(null);
    try {
      const [examList, teacherList, studentList, groupList] = await Promise.all([
        apiFetch<Exam[]>('/api/exams?limit=200'),
        apiFetch<UserProfile[]>('/api/users?role=teacher&limit=200'),
        apiFetch<UserProfile[]>('/api/users?role=student&limit=300'),
        apiFetch<StudentGroup[]>('/api/student-groups'),
      ]);
      setExams(examList);
      setTeachers(teacherList);
      setStudents(studentList);
      setGroups(groupList);

      if (!editingExamId && selectedStudentIds.length === 0 && studentList.length > 0) {
        setSelectedStudentIds(studentList.map((s) => s.id));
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

  // Live proctoring telemetry & submission updates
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

  function resetCreateForm() {
    setEditingExamId(null);
    setExamCode(`EXM-${Math.floor(1000 + Math.random() * 9000)}`);
    setExamName('');
    setExamDate(new Date().toISOString().slice(0, 10));
    setStartTime('09:00');
    setEndTime('10:00');
    setSubWindowMins('5');
    setQpFileId(null);
    setQpStructure([]);
    setExaminerId(currentUser.id);
    setSelectedStudentIds(students.map((s) => s.id));
  }

  function startEditExam(ex: Exam) {
    setEditingExamId(ex.id);
    setExamCode(ex.exam_code);
    setExamName(ex.exam_name);
    setExamDate(toLocalDateInput(ex.exam_date));
    setStartTime(toLocalTimeInput(ex.start_time));
    setEndTime(toLocalTimeInput(ex.end_time));
    setSubWindowMins(String(ex.submission_window_mins ?? 5));
    setQpFileId(ex.qp_drive_file_id);
    setQpStructure(ex.qp_structure || []);
    setExaminerId(ex.examiner_id || currentUser.id);
    setSelectedStudentIds(ex.assigned_student_ids || []);
    setActiveTab('create');
  }

  async function handleUploadQpPdf(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingQp(true);
    setError(null);
    try {
      const base64Data = await fileToBase64(file);
      const res = qpFileId
        ? await apiFetch<{ fileId: string }>('/api/files/update', {
            method: 'POST',
            body: JSON.stringify({
              fileId: qpFileId,
              base64Data,
              fileName: file.name,
              mimeType: 'application/pdf',
            }),
          })
        : await apiFetch<{ fileId: string }>('/api/files/upload', {
            method: 'POST',
            body: JSON.stringify({
              fileName: file.name,
              mimeType: 'application/pdf',
              base64Data,
              folderPath: `question_papers/${examCode}`,
            }),
          });
      setQpFileId(res.fileId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Question Paper upload failed');
    } finally {
      setUploadingQp(false);
    }
  }

  async function handleSaveExam(e: React.FormEvent) {
    e.preventDefault();
    setSavingExam(true);
    setError(null);
    setNotice(null);

    try {
      const startIso = new Date(`${examDate}T${startTime}:00`).toISOString();
      const endIso = new Date(`${examDate}T${endTime}:00`).toISOString();

      await apiFetch<Exam>('/api/exams', {
        method: 'POST',
        body: JSON.stringify({
          id: editingExamId || undefined,
          exam_code: examCode,
          exam_name: examName,
          exam_date: examDate,
          start_time: startIso,
          end_time: endIso,
          submission_window_mins: Number(subWindowMins || 5),
          qp_drive_file_id: qpFileId,
          qp_structure: qpStructure,
          examiner_id: examinerId,
          assigned_student_ids: selectedStudentIds,
        }),
      });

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

  async function handleReturnAll() {
    if (!submissionsExam) return;
    setReturningAll(true);
    try {
      const updatedExam = await apiFetch<Exam>(`/api/exams/${encodeURIComponent(submissionsExam.id)}/return-all`, {
        method: 'POST',
      });
      setSubmissionsExam(updatedExam);
      setExams((prev) => prev.map((e) => (e.id === updatedExam.id ? updatedExam : e)));
      wsClient.broadcastFallback({
        type: 'exam:results_returned',
        examId: updatedExam.id,
      });
      setNotice('Checked answer sheets and marks have been released to all assigned students.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to return results');
    } finally {
      setReturningAll(false);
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

  const uniqueClasses = Array.from(new Set(students.map((s) => s.class_name).filter(Boolean))) as string[];
  const visibleStudents = students.filter((s) => classFilter === 'all' || s.class_name === classFilter);

  const pagedExams = exams.slice(examPage * EXAMS_PER_PAGE, (examPage + 1) * EXAMS_PER_PAGE);
  const totalExamPages = Math.max(1, Math.ceil(exams.length / EXAMS_PER_PAGE));

  const selectedDoubtExam = exams.find((e) => e.id === doubtsExamId) || null;
  const doubtStudents = selectedDoubtExam
    ? students.filter((s) => selectedDoubtExam.assigned_student_ids.includes(s.id))
    : [];

  const activeProctorSub = proctorSubs.find((s) => s.student_id === proctorStudentId) || null;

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

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Question Paper PDF</label>
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-sm font-medium text-slate-700 flex items-center gap-2 cursor-pointer">
                        <Upload className="w-4 h-4 text-[var(--ec-primary-text)]" />
                        <span>{uploadingQp ? 'Uploading PDF...' : qpFileId ? 'Replace Question Paper' : 'Upload Question Paper PDF'}</span>
                        <input type="file" accept="application/pdf" onChange={handleUploadQpPdf} className="hidden" />
                      </label>
                      {qpFileId && (
                        <span className="text-xs font-mono text-emerald-700">
                          Attached ({qpFileId.slice(0, 14)}...)
                        </span>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Assigned Examiner</label>
                    <select
                      value={examinerId}
                      onChange={(e) => setExaminerId(e.target.value)}
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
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
                </div>

                {/* Question Paper Structure Builder */}
                <div className="border-t border-slate-200 pt-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="font-display font-semibold text-sm text-[var(--ec-secondary-text)]">
                        Question Paper Structure (for Online Checking)
                      </h2>
                      <p className="text-xs text-slate-500">
                        Optional question numbers, sub-parts, and max marks used in the evaluation report.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setQpStructure((prev) => [
                          ...prev,
                          { q: `${prev.length + 1}`, label: '', max_marks: 5 },
                        ])
                      }
                      className="min-h-[38px] px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Question</span>
                    </button>
                  </div>

                  {qpStructure.length > 0 && (
                    <div className="space-y-2">
                      {qpStructure.map((part, idx) => (
                        <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                          <input
                            type="text"
                            placeholder="Q. No (e.g. 1a)"
                            value={part.q}
                            onChange={(e) =>
                              setQpStructure((prev) =>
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
                              setQpStructure((prev) =>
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
                              setQpStructure((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, max_marks: Number(e.target.value) } : item,
                                ),
                              )
                            }
                            className="col-span-3 sm:col-span-2 min-h-[40px] rounded-lg border border-slate-300 px-2.5 text-sm font-mono text-right"
                          />
                          <button
                            type="button"
                            onClick={() => setQpStructure((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label="Remove question part"
                            className="col-span-1 min-h-[40px] flex items-center justify-center text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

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
                    disabled={savingExam || uploadingQp}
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
                    Sorted latest to oldest. Manage submissions, review question papers, or edit exam settings.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    resetCreateForm();
                    setActiveTab('create');
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-lg ec-btn-gradient-primary ec-btn-tactile text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>Create Exam</span>
                </button>
              </div>

              {loading ? (
                <div className="space-y-3">
                  <div className="h-24 rounded-xl border border-slate-200 ec-shimmer" />
                  <div className="h-24 rounded-xl border border-slate-200 ec-shimmer" />
                </div>
              ) : exams.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
                  <ClipboardList className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                  <p className="font-semibold text-slate-800">No examinations created yet</p>
                  <p className="text-sm text-slate-500 mt-1 mb-4">
                    Create your first examination with a Question Paper PDF and assigned students.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      resetCreateForm();
                      setActiveTab('create');
                    }}
                    className="min-h-[44px] px-5 py-2 rounded-lg ec-btn-gradient-primary ec-btn-tactile text-sm font-semibold"
                  >
                    Create First Exam
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {pagedExams.map((ex) => (
                    <div
                      key={ex.id}
                      className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ec-card-interactive"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="font-mono font-semibold text-[var(--ec-secondary-text)]">{ex.exam_code}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{ex.exam_date}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {new Date(ex.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} –{' '}
                            {new Date(ex.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>+{ex.submission_window_mins}m submission window</span>
                          {ex.results_returned && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-emerald-700 font-semibold">Results Returned</span>
                            </>
                          )}
                        </div>
                        <h2 className="text-lg font-bold text-[var(--ec-secondary-text)] truncate">{ex.exam_name}</h2>
                        <p className="text-xs text-slate-600">
                          {ex.assigned_student_ids.length} assigned students · Examiner: {ex.examiner_name || 'Assigned'}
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
                        <button
                          type="button"
                          disabled={!ex.qp_drive_file_id}
                          onClick={() => setPreviewQpExam(ex)}
                          className="min-h-[42px] px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
                        >
                          <Eye className="w-4 h-4" />
                          <span>View Question Paper</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => startEditExam(ex)}
                          className="min-h-[42px] px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Edit3 className="w-4 h-4" />
                          <span>Edit</span>
                        </button>
                      </div>
                    </div>
                  ))}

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
              <div>
                <h1 className="text-2xl font-bold text-[var(--ec-secondary-text)] tracking-tight">Candidate Doubts</h1>
                <p className="text-sm text-slate-600 mt-0.5">
                  1-on-1 real-time messaging, voice clips, and screen recordings with candidates.
                </p>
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
                    <p className="text-xs font-semibold text-slate-600 mb-2">Assigned Candidates</p>
                    {doubtStudents.length === 0 ? (
                      <p className="text-xs text-slate-500">No students assigned to this exam.</p>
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

                <div className="flex flex-col sm:flex-row gap-2">
                  <select
                    value={proctorExamId}
                    onChange={(e) => setProctorExamId(e.target.value)}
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
                    {proctorSubs.map((sub) => (
                      <option key={sub.student_id} value={sub.student_id}>
                        {sub.student_name} ({sub.status})
                      </option>
                    ))}
                  </select>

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

                    {/* Screen Share Feed */}
                    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between text-xs font-semibold text-[var(--ec-secondary-text)]">
                        <span className="flex items-center gap-1.5">
                          <Monitor className="w-4 h-4 text-[var(--ec-accent-text)]" />
                          Live Screen Share
                        </span>
                        <span className="text-slate-500">
                          {screenStream
                            ? 'Receiving Screen'
                            : studentCaps && !studentCaps.screen
                              ? 'Screen Share Inactive / Mobile'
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
                            {studentCaps && !studentCaps.screen
                              ? 'No active screen share from candidate (stopped or unsupported mobile browser).'
                              : proctorStatus === 'connecting'
                                ? 'Signaling complete — connecting candidate screen share...'
                                : proctorStatus === 'disconnected'
                                  ? 'Screen share connection interrupted. Click Reconnect Stream to retry.'
                                  : 'Student screen share appears automatically once they enter the exam room.'}
                          </p>
                        )}
                      </div>
                    </div>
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

      {/* View Question Paper Modal */}
      {previewQpExam && previewQpExam.qp_drive_file_id && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center sm:p-4">
          <div className="bg-white w-full h-full sm:h-[90vh] sm:max-w-4xl sm:rounded-xl flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                Question Paper · {previewQpExam.exam_name}
              </h2>
              <button
                type="button"
                onClick={() => setPreviewQpExam(null)}
                className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 p-3 overflow-hidden">
              <PdfViewer
                fileId={previewQpExam.qp_drive_file_id}
                title={`${previewQpExam.exam_code} Question Paper`}
                allowDownload
              />
            </div>
          </div>
        </div>
      )}

      {/* View Submissions Modal (Fullscreen on Mobile) */}
      {submissionsExam && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center sm:p-4">
          <div className="bg-[#F8F9FA] w-full h-full sm:h-[90vh] sm:max-w-5xl sm:rounded-xl border border-slate-200 flex flex-col overflow-hidden">
            <header className="bg-white px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h2 className="font-display font-bold text-lg text-[var(--ec-secondary-text)] truncate">
                  Submissions · {submissionsExam.exam_name}
                </h2>
                <p className="text-xs text-slate-500">
                  {submissionsExam.exam_code} · {submissionsList.length} assigned students
                </p>
              </div>

              <div className="flex items-center gap-2">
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
                        : 'Return All'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSubmissionsExam(null)}
                  className="min-h-[42px] min-w-[42px] rounded-lg border border-slate-200 hover:bg-slate-50 flex items-center justify-center"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </header>

            <div className="flex-1 overflow-y-auto p-4 sm:p-6">
              {loadingSubs ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="h-36 bg-white rounded-xl border border-slate-200 animate-pulse" />
                  <div className="h-36 bg-white rounded-xl border border-slate-200 animate-pulse" />
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {submissionsList.map((sub) => (
                    <div key={sub.student_id} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="font-semibold text-[var(--ec-secondary-text)]">{sub.student_name}</h3>
                          <p className="text-xs text-slate-500">
                            {sub.candidate_id || '—'} {sub.class_name ? `· ${sub.class_name}` : ''}
                          </p>
                        </div>
                        <span
                          className={`text-xs font-semibold capitalize ${
                            sub.status === 'submitted'
                              ? 'text-emerald-700'
                              : sub.status === 'unattempted'
                                ? 'text-red-600'
                                : 'text-[var(--ec-accent-text)]'
                          }`}
                        >
                          {sub.status.replace('_', ' ')}
                        </span>
                      </div>

                      <div className="text-xs text-slate-600 flex flex-wrap items-center gap-3 tabular-nums">
                        <span>Tab switches: {sub.tab_switch_count}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Marks: {sub.is_checked && sub.total_marks !== null ? sub.total_marks : 'Pending'}
                        </span>
                        {sub.checked_sheet_file_id && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[var(--ec-primary-text)] font-medium">Checked PDF Saved</span>
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          disabled={!sub.answer_sheet_file_id}
                          onClick={() => setViewingAnswerSub(sub)}
                          className="min-h-[38px] px-3 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 disabled:opacity-40"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View Answer Booklet</span>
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
                      </div>
                    </div>
                  ))}
                </div>
              )}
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
    </div>
  );
};
