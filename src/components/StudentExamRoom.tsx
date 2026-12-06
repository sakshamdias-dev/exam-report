import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Mic,
  Monitor,
  Clock,
  FileText,
  MessageSquare,
  Upload,
  ArrowUp,
  ArrowDown,
  Trash2,
  CheckCircle2,
  Download,
  Lock,
  LogOut,
  ShieldAlert,
  AlertTriangle,
} from 'lucide-react';
import { apiFetch, fetchFileBase64Cached, getAuthorizedFileUrl } from '../lib/api.ts';
import {
  compressAndNormalizePhoto,
  generateStampedA4AnswerPdf,
  type CompressedImagePage,
} from '../lib/pdfTools.ts';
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
import { PdfViewer } from './PdfViewer.tsx';
import type { Exam, ProctorLogEvent, ProctorWarning, Submission, UserProfile } from '../types.ts';

interface StudentExamRoomProps {
  exam: Exam;
  currentUser: UserProfile;
  initialSubmission?: Submission;
  onExitRoom: (updatedSub?: Submission) => void;
}

type MobileRoomTab = 'qp' | 'doubts' | 'submit';

function formatCountdown(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const StudentExamRoom: React.FC<StudentExamRoomProps> = ({
  exam,
  currentUser,
  initialSubmission,
  onExitRoom,
}) => {
  const [proctorGranted, setProctorGranted] = useState(false);
  const [grantingError, setGrantingError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const [mobileTab, setMobileTab] = useState<MobileRoomTab>('qp');
  const [submission, setSubmission] = useState<Submission | undefined>(initialSubmission);

  // Image-to-PDF state
  const [pages, setPages] = useState<CompressedImagePage[]>([]);
  const [processingImages, setProcessingImages] = useState(false);
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [instLogoDataUrl, setInstLogoDataUrl] = useState<string | null>(null);
  const [warningQueue, setWarningQueue] = useState<ProctorWarning[]>([]);
  const [ackingWarning, setAckingWarning] = useState(false);
  const seenWarningIdsRef = useRef<Set<string>>(new Set());

  const instBrand = currentUser.institution;
  const instDisplayName =
    instBrand?.short_name?.trim() ||
    instBrand?.name?.trim() ||
    currentUser.institution_name ||
    '';

  const camStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const eventQueueRef = useRef<ProctorLogEvent[]>([]);
  const isUnmountingRef = useRef(false);
  const peerStatesRef = useRef<
    Map<
      string,
      {
        pc: RTCPeerConnection;
        sessionId?: string;
        pendingCandidates: RTCIceCandidateInit[];
        camSender?: RTCRtpSender;
        micSender?: RTCRtpSender;
        screenSender?: RTCRtpSender;
      }
    >
  >(new Map());
  const seenSignalIdsRef = useRef<Set<string>>(new Set());
  const [camLost, setCamLost] = useState(false);
  const [screenShareLost, setScreenShareLost] = useState(false);

  const endMs = Date.parse(exam.end_time);
  const closeMs = endMs + (exam.submission_window_mins || 5) * 60_000;
  const isExamEnded = nowMs >= endMs;
  const isWindowClosed = nowMs > closeMs;
  const remainingMs = isExamEnded ? closeMs - nowMs : endMs - nowMs;

  // Live 1-second clock
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Preload institution logo (CORS-safe base64) for A4 Answer Booklet PDF stamping
  useEffect(() => {
    const fileId = instBrand?.logo_file_id;
    if (!fileId) {
      setInstLogoDataUrl(null);
      return;
    }
    let active = true;
    fetchFileBase64Cached(fileId)
      .then((cached) => {
        if (active && cached?.base64Data) {
          const mime = cached.mimeType || 'image/png';
          setInstLogoDataUrl(`data:${mime};base64,${cached.base64Data}`);
        }
      })
      .catch(() => {
        if (active) setInstLogoDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [instBrand?.logo_file_id]);

  // Automatically switch to submit tab when exam ends and submission window begins
  useEffect(() => {
    if (isExamEnded && mobileTab === 'qp') {
      setMobileTab('submit');
    }
  }, [isExamEnded, mobileTab]);

  // Flush batched proctoring telemetry events every 4s
  useEffect(() => {
    if (!proctorGranted) return;
    wsClient.joinExamRoom(exam.id);

    const flush = async () => {
      if (eventQueueRef.current.length === 0) return;
      const batch = [...eventQueueRef.current];
      eventQueueRef.current = [];
      try {
        const updated = await apiFetch<Submission>(`/api/exams/${encodeURIComponent(exam.id)}/proctor-events`, {
          method: 'POST',
          body: JSON.stringify({ events: batch, status: 'in_progress' }),
        });
        setSubmission(updated);
        wsClient.broadcastFallback({
          type: 'proctor:update',
          targetRoles: ['teacher', 'admin'],
          examId: exam.id,
          studentId: currentUser.id,
          submission: updated,
        });
      } catch {
        // restore on transient failure
        eventQueueRef.current = [...batch, ...eventQueueRef.current];
      }
    };

    const interval = window.setInterval(flush, 4000);
    return () => {
      clearInterval(interval);
      flush();
    };
  }, [proctorGranted, exam.id]);

  // Subtle Web Audio chime for incoming proctoring warnings
  function playWarningChime(severity: 'info' | 'strict') {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const tones = severity === 'strict' ? [784, 587, 784] : [659, 880];
      tones.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = severity === 'strict' ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.13);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.14);
      });
      window.setTimeout(() => {
        ctx.close().catch(() => {});
      }, 800);
    } catch {
      // ignore if audio context blocked
    }
  }

  // Real-time proctoring warnings receiver + 5s serverless fallback poll
  useEffect(() => {
    if (!proctorGranted) return;
    let active = true;

    const enqueueWarnings = (incoming: ProctorWarning[], playSound: boolean) => {
      const fresh = incoming.filter(
        (w) =>
          w.exam_id === exam.id &&
          w.student_id === currentUser.id &&
          !w.acknowledged_at &&
          !seenWarningIdsRef.current.has(w.id),
      );
      if (fresh.length === 0) return;
      for (const w of fresh) {
        seenWarningIdsRef.current.add(w.id);
      }
      setWarningQueue((prev) => [...prev, ...fresh]);
      if (playSound) {
        const hasStrict = fresh.some((w) => w.severity === 'strict');
        playWarningChime(hasStrict ? 'strict' : 'info');
      }
    };

    const fetchUnackedWarnings = () => {
      apiFetch<ProctorWarning[]>(
        `/api/exams/${encodeURIComponent(exam.id)}/warnings?student_id=${encodeURIComponent(currentUser.id)}`,
      )
        .then((list) => {
          if (active) enqueueWarnings(list, true);
        })
        .catch(() => {});
    };

    fetchUnackedWarnings();

    const unsub = wsClient.subscribe((evt) => {
      if (evt.type === 'proctor:warning' && evt.warning) {
        enqueueWarnings([evt.warning as ProctorWarning], true);
      }
    });

    const pollInterval = window.setInterval(() => {
      if (!wsClient.isNativeWsOpen()) {
        fetchUnackedWarnings();
      }
    }, 5000);

    return () => {
      active = false;
      clearInterval(pollInterval);
      unsub();
    };
  }, [proctorGranted, exam.id, currentUser.id]);

  async function handleAcknowledgeWarning() {
    const activeWarning = warningQueue[0];
    if (!activeWarning || ackingWarning) return;
    setAckingWarning(true);
    try {
      const acked = await apiFetch<ProctorWarning>(
        `/api/exams/${encodeURIComponent(exam.id)}/warnings/${encodeURIComponent(activeWarning.id)}/acknowledge`,
        { method: 'POST' },
      );
      wsClient.broadcastFallback({
        type: 'proctor:warning_ack',
        targetRoles: ['teacher', 'admin'],
        examId: exam.id,
        studentId: currentUser.id,
        warning: acked,
      });
    } catch {
      // Remove from active modal cleanly even on transient error so student can continue
    } finally {
      setWarningQueue((prev) => prev.filter((w) => w.id !== activeWarning.id));
      setAckingWarning(false);
    }
  }

  // Tab switch & blur monitoring
  useEffect(() => {
    if (!proctorGranted) return;

    const handleVisibility = () => {
      if (document.hidden) {
        eventQueueRef.current.push({
          type: 'tab_switch',
          timestamp: new Date().toISOString(),
          detail: 'Document hidden / switched tab',
        });
      }
    };

    const handleBlur = () => {
      eventQueueRef.current.push({
        type: 'window_blur',
        timestamp: new Date().toISOString(),
        detail: 'Window lost focus',
      });
    };

    const handleFullscreen = () => {
      if (!document.fullscreenElement) {
        eventQueueRef.current.push({
          type: 'fullscreen_exit',
          timestamp: new Date().toISOString(),
        });
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('fullscreenchange', handleFullscreen);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('fullscreenchange', handleFullscreen);
    };
  }, [proctorGranted]);

  function getCapabilities(): ProctorCapabilities {
    const cam = Boolean(camStreamRef.current?.getVideoTracks().some((t) => t.readyState === 'live'));
    const mic = Boolean(camStreamRef.current?.getAudioTracks().some((t) => t.readyState === 'live'));
    const screen = Boolean(screenStreamRef.current?.getVideoTracks().some((t) => t.readyState === 'live'));
    return { cam, mic, screen };
  }

  function announceStudentReady() {
    sendExamSignal({
      examId: exam.id,
      studentId: currentUser.id,
      signalType: 'webrtc:student_ready',
      signal: { capabilities: getCapabilities() },
    });
  }

  function attachTrackEndedListeners(stream: MediaStream, kind: 'cam' | 'screen') {
    for (const track of stream.getTracks()) {
      track.onended = () => {
        if (isUnmountingRef.current) return;
        if (kind === 'screen') {
          setScreenShareLost(true);
          eventQueueRef.current.push({
            type: 'screen_share_stopped',
            timestamp: new Date().toISOString(),
            detail: 'Screen sharing track ended during exam',
          });
        } else {
          setCamLost(true);
          eventQueueRef.current.push({
            type: 'camera_stopped',
            timestamp: new Date().toISOString(),
            detail: `Camera/Mic ${track.kind} track ended`,
          });
        }
        announceStudentReady();
      };
    }
  }

  async function sendOfferToTeacher(
    teacherId: string,
    state: {
      pc: RTCPeerConnection;
      sessionId?: string;
      pendingCandidates: RTCIceCandidateInit[];
      camSender?: RTCRtpSender;
      micSender?: RTCRtpSender;
      screenSender?: RTCRtpSender;
    },
  ) {
    const { pc } = state;
    const camStream = camStreamRef.current;
    const screenStream = screenStreamRef.current;

    const camVideoTrack = camStream?.getVideoTracks().find((t) => t.readyState === 'live');
    const micAudioTrack = camStream?.getAudioTracks().find((t) => t.readyState === 'live');
    const screenVideoTrack = screenStream?.getVideoTracks().find((t) => t.readyState === 'live');

    if (camVideoTrack && camStream) {
      if ('contentHint' in camVideoTrack) camVideoTrack.contentHint = 'motion';
      if (state.camSender) {
        await state.camSender.replaceTrack(camVideoTrack);
      } else {
        state.camSender = pc.addTrack(camVideoTrack, camStream);
      }
    }

    if (micAudioTrack && camStream) {
      if (state.micSender) {
        await state.micSender.replaceTrack(micAudioTrack);
      } else {
        state.micSender = pc.addTrack(micAudioTrack, camStream);
      }
    }

    if (screenVideoTrack && screenStream) {
      if ('contentHint' in screenVideoTrack) screenVideoTrack.contentHint = 'detail';
      if (state.screenSender) {
        await state.screenSender.replaceTrack(screenVideoTrack);
      } else {
        state.screenSender = pc.addTrack(screenVideoTrack, screenStream);
      }
    }

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const midRoles: Record<string, TrackRole> = {};
    for (const t of pc.getTransceivers()) {
      if (!t.mid) continue;
      if (t.sender === state.camSender) midRoles[t.mid] = 'cam';
      else if (t.sender === state.micSender) midRoles[t.mid] = 'mic';
      else if (t.sender === state.screenSender) midRoles[t.mid] = 'screen';
    }

    const signalPayload: WebRtcSignalPayload = {
      sdp: pc.localDescription ? pc.localDescription.toJSON() : offer,
      midRoles,
      streamIds: {
        cam: camStream?.id || null,
        screen: screenStream?.id || null,
      },
      capabilities: getCapabilities(),
    };

    sendExamSignal({
      examId: exam.id,
      studentId: currentUser.id,
      targetUserId: teacherId,
      signalType: 'webrtc:signal',
      signal: signalPayload,
    });
  }

  // WebRTC responder when a monitoring teacher requests live streams
  useEffect(() => {
    if (!proctorGranted) return;

    let active = true;
    const markSeen = (sigId?: unknown): boolean => {
      if (typeof sigId !== 'string' || !sigId) return true;
      if (seenSignalIdsRef.current.has(sigId)) return false;
      seenSignalIdsRef.current.add(sigId);
      if (seenSignalIdsRef.current.size > 400) {
        const first = seenSignalIdsRef.current.values().next().value;
        if (first) seenSignalIdsRef.current.delete(first);
      }
      return true;
    };

    const handleIncomingSignal = async (teacherId: string, sig: WebRtcSignalPayload, sigId?: unknown) => {
      if (!active || !teacherId) return;
      if (!markSeen(sigId)) return;

      if (sig.closeStream) {
        const existing = peerStatesRef.current.get(teacherId);
        if (existing) {
          existing.pc.close();
          peerStatesRef.current.delete(teacherId);
        }
        return;
      }

      if (sig.requestStream) {
        const existing = peerStatesRef.current.get(teacherId);
        if (
          existing &&
          sig.requestSessionId &&
          existing.sessionId === sig.requestSessionId &&
          existing.pc.signalingState !== 'closed' &&
          existing.pc.connectionState !== 'failed'
        ) {
          if (existing.pc.connectionState === 'connected') {
            return;
          }
          if (existing.pc.signalingState === 'have-local-offer' && existing.pc.localDescription) {
            const midRoles: Record<string, TrackRole> = {};
            for (const t of existing.pc.getTransceivers()) {
              if (!t.mid) continue;
              if (t.sender === existing.camSender) midRoles[t.mid] = 'cam';
              else if (t.sender === existing.micSender) midRoles[t.mid] = 'mic';
              else if (t.sender === existing.screenSender) midRoles[t.mid] = 'screen';
            }
            sendExamSignal({
              examId: exam.id,
              studentId: currentUser.id,
              targetUserId: teacherId,
              signalType: 'webrtc:signal',
              signal: {
                sdp: existing.pc.localDescription.toJSON(),
                midRoles,
                streamIds: {
                  cam: camStreamRef.current?.id || null,
                  screen: screenStreamRef.current?.id || null,
                },
                capabilities: getCapabilities(),
              },
            });
            return;
          }
        }

        if (existing) existing.pc.close();

        const pc = new RTCPeerConnection(getRtcConfig());
        const state: {
          pc: RTCPeerConnection;
          sessionId?: string;
          pendingCandidates: RTCIceCandidateInit[];
          camSender?: RTCRtpSender;
          micSender?: RTCRtpSender;
          screenSender?: RTCRtpSender;
        } = { pc, sessionId: sig.requestSessionId, pendingCandidates: [] };
        peerStatesRef.current.set(teacherId, state);

        pc.onicecandidate = (event) => {
          if (event.candidate) {
            sendExamSignal({
              examId: exam.id,
              studentId: currentUser.id,
              targetUserId: teacherId,
              signalType: 'webrtc:signal',
              signal: { candidate: event.candidate.toJSON() },
            });
          }
        };

        pc.oniceconnectionstatechange = () => {
          if (pc.iceConnectionState === 'failed') {
            pc.restartIce?.();
          }
        };

        try {
          await sendOfferToTeacher(teacherId, state);
        } catch {
          // ignore transient offer creation errors
        }
        return;
      }

      const state = peerStatesRef.current.get(teacherId);
      if (!state) return;

      const incomingCandidates: RTCIceCandidateInit[] = [
        ...(sig.candidate ? [sig.candidate] : []),
        ...(Array.isArray(sig.candidates) ? sig.candidates : []),
      ];

      try {
        if (sig.sdp) {
          await state.pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
          while (state.pendingCandidates.length > 0) {
            const cand = state.pendingCandidates.shift();
            if (cand) {
              await state.pc.addIceCandidate(new RTCIceCandidate(cand));
            }
          }
        }
        for (const cand of incomingCandidates) {
          if (state.pc.remoteDescription) {
            await state.pc.addIceCandidate(new RTCIceCandidate(cand));
          } else {
            state.pendingCandidates.push(cand);
          }
        }
      } catch {
        // ignore transient WebRTC state errors
      }
    };

    announceStudentReady();
    const readyPing = window.setTimeout(() => announceStudentReady(), 2500);
    const readyHeartbeat = window.setInterval(() => announceStudentReady(), 15_000);

    const unsub = wsClient.subscribe((evt) => {
      if (evt.type !== 'webrtc:signal') return;
      const teacherId = String(evt.fromUserId || '');
      const sig = (evt.signal || {}) as WebRtcSignalPayload;
      void handleIncomingSignal(teacherId, sig, evt._sigId);
    });

    // Guaranteed HTTPS REST signaling poll when native /ws socket is unavailable (e.g. Vercel serverless)
    let sinceMs = 0;
    let pollInFlight = false;
    const runRestPoll = async () => {
      if (!active || pollInFlight || wsClient.isNativeWsOpen()) return;
      pollInFlight = true;
      try {
        const res = await pollExamSignals({
          examId: exam.id,
          studentId: currentUser.id,
          sinceMs,
        });
        let maxTs = sinceMs;
        for (const item of res.signals) {
          if (item.ts > maxTs) maxTs = item.ts;
          if (item.signalType === 'webrtc:signal' && item.fromUserId !== currentUser.id) {
            await handleIncomingSignal(item.fromUserId, item.payload, item.id);
          }
        }
        if (maxTs > 0) {
          sinceMs = Math.max(0, maxTs - 1500);
        } else if (res.serverTime > 0 && sinceMs === 0) {
          sinceMs = Math.max(0, res.serverTime - 5000);
        }
      } catch {
        // ignore transient poll failure
      } finally {
        pollInFlight = false;
      }
    };

    if (!wsClient.isNativeWsOpen()) {
      void runRestPoll();
    }
    const restPollInterval = window.setInterval(() => {
      void runRestPoll();
    }, 1500);

    return () => {
      active = false;
      clearTimeout(readyPing);
      clearInterval(readyHeartbeat);
      clearInterval(restPollInterval);
      unsub();
      for (const st of peerStatesRef.current.values()) {
        st.pc.close();
      }
      peerStatesRef.current.clear();
    };
  }, [proctorGranted, exam.id]);

  // Cleanup media streams on unmount
  useEffect(() => {
    isUnmountingRef.current = false;
    return () => {
      isUnmountingRef.current = true;
      camStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    if (previewVideoRef.current && camStreamRef.current) {
      previewVideoRef.current.srcObject = camStreamRef.current;
      previewVideoRef.current.play().catch(() => {});
    }
  }, [proctorGranted, camLost]);

  async function handleResumeScreenShare() {
    if (!navigator.mediaDevices.getDisplayMedia) return;
    try {
      const scrStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 15, max: 30 } },
        audio: false,
      });
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = scrStream;
      setScreenShareLost(false);
      attachTrackEndedListeners(scrStream, 'screen');
      eventQueueRef.current.push({
        type: 'screen_share_resumed',
        timestamp: new Date().toISOString(),
      });
      for (const [teacherId, st] of peerStatesRef.current.entries()) {
        await sendOfferToTeacher(teacherId, st).catch(() => {});
      }
      announceStudentReady();
    } catch {
      // user cancelled picker
    }
  }

  async function handleResumeCamMic() {
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      camStreamRef.current?.getTracks().forEach((t) => t.stop());
      camStreamRef.current = camStream;
      setCamLost(false);
      attachTrackEndedListeners(camStream, 'cam');
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = camStream;
        previewVideoRef.current.play().catch(() => {});
      }
      eventQueueRef.current.push({
        type: 'camera_resumed',
        timestamp: new Date().toISOString(),
      });
      for (const [teacherId, st] of peerStatesRef.current.entries()) {
        await sendOfferToTeacher(teacherId, st).catch(() => {});
      }
      announceStudentReady();
    } catch {
      // permission error
    }
  }

  async function handleStartProctoredSession() {
    setGrantingError(null);
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      camStreamRef.current = camStream;
      setCamLost(false);
      attachTrackEndedListeners(camStream, 'cam');

      if (navigator.mediaDevices.getDisplayMedia) {
        try {
          const scrStream = await navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: { ideal: 15, max: 30 } },
            audio: false,
          });
          screenStreamRef.current = scrStream;
          setScreenShareLost(false);
          attachTrackEndedListeners(scrStream, 'screen');
        } catch (scrErr) {
          // On some mobile browsers getDisplayMedia isn't supported; require on desktop
          if (!/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
            camStream.getTracks().forEach((t) => t.stop());
            throw scrErr instanceof Error ? scrErr : new Error('Screen share permission is required');
          }
        }
      }

      if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      }

      const nowIso = new Date().toISOString();
      const updated = await apiFetch<Submission>(`/api/exams/${encodeURIComponent(exam.id)}/proctor-events`, {
        method: 'POST',
        body: JSON.stringify({
          status: 'in_progress',
          events: [
            { type: 'entered_room', timestamp: nowIso },
            { type: 'started_paper', timestamp: nowIso },
          ],
        }),
      });
      setSubmission(updated);
      wsClient.broadcastFallback({
        type: 'proctor:update',
        targetRoles: ['teacher', 'admin'],
        examId: exam.id,
        studentId: currentUser.id,
        submission: updated,
      });
      setProctorGranted(true);
    } catch (err) {
      setGrantingError(
        err instanceof Error
          ? err.message
          : 'Camera, Microphone, and Screen Share permissions are required to enter the exam room.',
      );
    }
  }

  async function handleAddAnswerPhotos(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    setProcessingImages(true);
    setSubmitError(null);
    try {
      const added: CompressedImagePage[] = [];
      for (const file of Array.from(fileList)) {
        const compressed = await compressAndNormalizePhoto(file);
        added.push(compressed);
      }
      setPages((prev) => [...prev, ...added]);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to process image');
    } finally {
      setProcessingImages(false);
      e.target.value = '';
    }
  }

  function movePage(index: number, delta: -1 | 1) {
    setPages((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  }

  async function handleGenerateAndSubmitPdf() {
    if (pages.length === 0) {
      setSubmitError('Capture or upload at least one answer sheet page first.');
      return;
    }
    setGeneratingPdf(true);
    setSubmitError(null);
    try {
      const generated = await generateStampedA4AnswerPdf({
        pages,
        candidateId: currentUser.candidate_or_staff_id || currentUser.id,
        studentName: currentUser.full_name,
        examCode: exam.exam_code,
        examName: exam.exam_name,
        examDate: exam.exam_date,
        institutionName: instBrand?.name || currentUser.institution_name || undefined,
        institutionLogoDataUrl: instLogoDataUrl,
        institutionColorHex:
          instBrand?.secondary_color && instBrand.secondary_color !== '#FFFFFF'
            ? instBrand.secondary_color
            : instBrand?.primary_color || undefined,
      });

      const uploadRes = await apiFetch<{ fileId: string }>('/api/files/upload', {
        method: 'POST',
        body: JSON.stringify({
          fileName: generated.fileName,
          mimeType: 'application/pdf',
          base64Data: generated.base64Data,
          folderPath: `submissions/${exam.exam_code}`,
        }),
      });

      const savedSub = await apiFetch<Submission>(`/api/exams/${encodeURIComponent(exam.id)}/submit`, {
        method: 'POST',
        body: JSON.stringify({ answer_sheet_file_id: uploadRes.fileId }),
      });

      setSubmission(savedSub);
      wsClient.broadcastFallback({
        type: 'submission:updated',
        targetRoles: ['teacher', 'admin'],
        examId: exam.id,
        studentId: currentUser.id,
        submission: savedSub,
      });
      const localUrl = URL.createObjectURL(generated.blob);
      setReceiptUrl(localUrl);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Answer booklet submission failed');
    } finally {
      setGeneratingPdf(false);
    }
  }

  async function handleLeaveRoom() {
    try {
      const updated = await apiFetch<Submission>(`/api/exams/${encodeURIComponent(exam.id)}/proctor-events`, {
        method: 'POST',
        body: JSON.stringify({
          events: [{ type: 'exited_room', timestamp: new Date().toISOString() }],
        }),
      });
      wsClient.broadcastFallback({
        type: 'proctor:update',
        targetRoles: ['teacher', 'admin'],
        examId: exam.id,
        studentId: currentUser.id,
        submission: updated,
      });
      onExitRoom(updated);
    } catch {
      onExitRoom(submission);
    }
  }

  if (isWindowClosed && submission?.status !== 'submitted') {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 text-center space-y-4">
          <Lock className="w-10 h-10 text-red-600 mx-auto" />
          <h1 className="text-xl font-bold text-[var(--ec-secondary-text)]">Submission Window Closed</h1>
          <p className="text-sm text-slate-600">
            The exam and its {exam.submission_window_mins}-minute submission window have ended. This attempt is recorded as Unattempted.
          </p>
          <button
            type="button"
            onClick={() => onExitRoom(submission)}
            className="min-h-[44px] w-full rounded-lg bg-[var(--ec-tab-active-bg)] text-[var(--ec-tab-active-text)] text-sm font-semibold"
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  if (!proctorGranted) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center p-4">
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-5">
          <div className="flex items-start gap-3">
            <BrandLogo branding={instBrand} sizeClass="w-10 h-10" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[var(--ec-accent-text)] mb-0.5">
                {instBrand?.name ? `${instBrand.name} · ` : ''}Proctoring Check-In
              </p>
              <h1 className="text-2xl font-bold text-[var(--ec-secondary-text)]">{exam.exam_name}</h1>
              <p className="text-sm text-slate-600 mt-1">
                {exam.exam_code} · Candidate: {currentUser.full_name} ({currentUser.candidate_or_staff_id})
              </p>
            </div>
          </div>

          <div className="space-y-3 bg-slate-50 border border-slate-200 rounded-xl p-4 text-sm text-slate-700">
            <p className="font-semibold text-[var(--ec-secondary-text)]">Required Proctoring Permissions:</p>
            <div className="flex items-center gap-2.5">
              <Camera className="w-4 h-4 text-[var(--ec-primary-text)] shrink-0" />
              <span>Webcam stream monitored by invigilators</span>
            </div>
            <div className="flex items-center gap-2.5">
              <Mic className="w-4 h-4 text-[var(--ec-primary-text)] shrink-0" />
              <span>Microphone audio feed active during examination</span>
            </div>
            <div className="flex items-center gap-2.5">
              <Monitor className="w-4 h-4 text-[var(--ec-accent-text)] shrink-0" />
              <span>Full-screen sharing &amp; tab-switch integrity logging</span>
            </div>
          </div>

          {grantingError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-700 flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{grantingError}</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3 pt-1">
            <button
              type="button"
              onClick={() => onExitRoom(submission)}
              className="min-h-[44px] px-5 rounded-lg border border-slate-300 text-sm font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleStartProctoredSession}
              className="flex-1 min-h-[44px] px-5 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-sm font-semibold"
            >
              Grant Permissions &amp; Enter Exam Room
            </button>
          </div>
        </div>
      </div>
    );
  }

  const submissionPanel = (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
            Answer Booklet Submission (A4 PDF Engine)
          </h2>
          <p className="text-xs text-slate-500">
            Capture or upload handwritten pages. Images are compressed, rotated to Portrait A4, and stamped automatically.
          </p>
        </div>
        {submission?.status === 'submitted' && (
          <span className="text-xs font-semibold text-emerald-700 flex items-center gap-1">
            <CheckCircle2 className="w-4 h-4" />
            <span>Submitted</span>
          </span>
        )}
      </div>

      {submitError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{submitError}</div>
      )}

      {submission?.answer_sheet_file_id && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-emerald-900">
            <p className="font-semibold">Answer Booklet Attached</p>
            <p className="tabular-nums">
              Submitted at {submission.submitted_at ? new Date(submission.submitted_at).toLocaleTimeString() : 'now'}
            </p>
          </div>
          <a
            href={receiptUrl || getAuthorizedFileUrl(submission.answer_sheet_file_id, true)}
            download={`${exam.exam_code}_AnswerBooklet.pdf`}
            className="min-h-[38px] px-3.5 rounded-lg bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download PDF Receipt</span>
          </a>
        </div>
      )}

      {/* Capture / Upload Controls */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <label className="min-h-[44px] px-4 py-2 rounded-lg border border-[var(--ec-primary)] text-[var(--ec-primary-text)] hover:bg-[var(--ec-primary-soft)] text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer">
          <Camera className="w-4 h-4" />
          <span>Capture Photo (Camera)</span>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleAddAnswerPhotos}
            className="hidden"
          />
        </label>

        <label className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 text-sm font-medium flex items-center justify-center gap-2 cursor-pointer">
          <Upload className="w-4 h-4" />
          <span>{processingImages ? 'Compressing...' : 'Upload Sheet Photos'}</span>
          <input
            type="file"
            accept="image/*"
            multiple
            onChange={handleAddAnswerPhotos}
            className="hidden"
          />
        </label>
      </div>

      {/* Ordered Pages List */}
      {pages.length > 0 && (
        <div className="space-y-2.5">
          <p className="text-xs font-semibold text-slate-600 tabular-nums">
            {pages.length} Page{pages.length === 1 ? '' : 's'} Ready (Reorder before generating A4 PDF)
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[340px] overflow-y-auto pr-1">
            {pages.map((pg, idx) => (
              <div
                key={pg.id}
                className="border border-slate-200 rounded-lg p-2.5 flex items-center gap-3 bg-slate-50"
              >
                <img
                  src={pg.dataUrl}
                  alt={`Page ${idx + 1}`}
                  className="w-14 h-20 object-cover rounded border border-slate-200 bg-white shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-[var(--ec-secondary-text)] tabular-nums">Page {idx + 1}</p>
                  <p className="text-[11px] text-slate-500 truncate">{pg.name}</p>
                  <div className="flex items-center gap-1 mt-2">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => movePage(idx, -1)}
                      aria-label="Move page up"
                      className="min-h-[34px] min-w-[34px] rounded border border-slate-200 bg-white flex items-center justify-center disabled:opacity-40"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === pages.length - 1}
                      onClick={() => movePage(idx, 1)}
                      aria-label="Move page down"
                      className="min-h-[34px] min-w-[34px] rounded border border-slate-200 bg-white flex items-center justify-center disabled:opacity-40"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPages((prev) => prev.filter((p) => p.id !== pg.id))}
                      aria-label="Remove page"
                      className="min-h-[34px] min-w-[34px] rounded border border-slate-200 bg-white text-red-600 flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            disabled={generatingPdf || processingImages || isWindowClosed}
            onClick={handleGenerateAndSubmitPdf}
            className="w-full min-h-[44px] rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>
              {generatingPdf
                ? 'Generating Stamped A4 PDF & Submitting...'
                : submission?.status === 'submitted'
                  ? 'Regenerate & Replace Submitted Booklet'
                  : 'Generate A4 PDF & Submit Answer Booklet'}
            </span>
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F8F9FA] flex flex-col">
      {/* Compact Sticky Exam Header (<=15% mobile height) */}
      <header className="sticky top-0 z-30 bg-[var(--ec-tab-active-bg)] text-[var(--ec-tab-active-text)] px-4 py-2.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandLogo branding={instBrand} sizeClass="w-8 h-8" />
          <div className="min-w-0">
            <p className="font-display font-bold text-sm sm:text-base truncate">{exam.exam_name}</p>
            <p className="text-[11px] opacity-85 truncate">
              {instDisplayName ? `${instDisplayName} · ` : ''}
              {exam.exam_code} · {currentUser.candidate_or_staff_id || currentUser.full_name}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <div className="px-3 py-1.5 rounded-lg bg-[var(--ec-accent)] text-[var(--ec-on-accent)] font-mono text-xs sm:text-sm font-bold tabular-nums flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5" />
            <span>
              {isExamEnded ? `Submit: ${formatCountdown(remainingMs)}` : formatCountdown(remainingMs)}
            </span>
          </div>

          <video
            ref={previewVideoRef}
            autoPlay
            muted
            playsInline
            className="hidden sm:block w-11 h-8 rounded object-cover border border-white/30 bg-black"
          />

          <button
            type="button"
            onClick={handleLeaveRoom}
            className="min-h-[38px] px-3 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-semibold flex items-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Exit Room</span>
          </button>
        </div>
      </header>

      {/* Stream interruption recovery banner */}
      {(camLost || screenShareLost) && (
        <div className="bg-red-50 border-b border-red-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-red-800">
          <div className="flex items-center gap-2 font-medium">
            <ShieldAlert className="w-4 h-4 shrink-0 text-red-600" />
            <span>
              {camLost && screenShareLost
                ? 'Camera/Mic and Screen Share stopped. Resume immediately to remain compliant.'
                : camLost
                  ? 'Camera or Microphone stopped. Resume immediately.'
                  : 'Screen sharing stopped. Resume screen share immediately.'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {camLost && (
              <button
                type="button"
                onClick={handleResumeCamMic}
                className="min-h-[34px] px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold"
              >
                Resume Camera &amp; Mic
              </button>
            )}
            {screenShareLost && (
              <button
                type="button"
                onClick={handleResumeScreenShare}
                className="min-h-[34px] px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold"
              >
                Resume Screen Share
              </button>
            )}
          </div>
        </div>
      )}

      {/* Mobile Tab Switcher */}
      <div className="lg:hidden bg-white border-b border-slate-200 px-3 py-2 flex items-center gap-1">
        {!isExamEnded && (
          <button
            type="button"
            onClick={() => setMobileTab('qp')}
            className={`flex-1 min-h-[40px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
              mobileTab === 'qp' ? 'bg-[var(--ec-tab-active-bg)] text-[var(--ec-tab-active-text)]' : 'text-slate-600'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Question Paper</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => setMobileTab('submit')}
          className={`flex-1 min-h-[40px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
            mobileTab === 'submit' ? 'bg-[var(--ec-primary)] text-[var(--ec-on-primary)]' : 'text-slate-600'
          }`}
        >
          <Upload className="w-3.5 h-3.5" />
          <span>Submit Booklet</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('doubts')}
          className={`flex-1 min-h-[40px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
            mobileTab === 'doubts' ? 'bg-[var(--ec-tab-active-bg)] text-[var(--ec-tab-active-text)]' : 'text-slate-600'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" />
          <span>Doubts</span>
        </button>
      </div>

      {/* Main Content */}
      <main className="flex-1 p-3 sm:p-5 max-w-[1400px] mx-auto w-full">
        {isExamEnded ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className={`lg:col-span-7 ${mobileTab === 'doubts' ? 'hidden lg:block' : 'block'}`}>
              <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 flex items-center gap-2.5">
                <Lock className="w-4 h-4 text-[var(--ec-accent-text)] shrink-0" />
                <span>
                  Examination time has ended. Question Paper is locked. Upload and submit your answer booklet before the submission timer expires.
                </span>
              </div>
              {submissionPanel}
            </div>
            <div className={`lg:col-span-5 ${mobileTab === 'doubts' ? 'block' : 'hidden lg:block'}`}>
              <DoubtsChat examId={exam.id} studentId={currentUser.id} currentUser={currentUser} />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left: Question Paper */}
            <div className={`lg:col-span-7 ${mobileTab === 'qp' ? 'block' : 'hidden lg:block'}`}>
              {exam.qp_drive_file_id ? (
                <PdfViewer
                  fileId={exam.qp_drive_file_id}
                  title={`${exam.exam_code} Question Paper`}
                  secureMode
                />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
                  No Question Paper PDF attached to this exam.
                </div>
              )}
            </div>

            {/* Right: Submission + Doubts */}
            <div className="lg:col-span-5 space-y-5">
              <div className={mobileTab === 'submit' ? 'block' : 'hidden lg:block'}>
                {submissionPanel}
              </div>
              <div className={mobileTab === 'doubts' ? 'block' : 'hidden lg:block'}>
                <DoubtsChat examId={exam.id} studentId={currentUser.id} currentUser={currentUser} />
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Non-ignorable Proctoring Warning Modal */}
      {warningQueue.length > 0 && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="ec-warning-title"
          className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4 ec-backdrop-fade"
        >
          {(() => {
            const w = warningQueue[0];
            const isStrict = w.severity === 'strict';
            return (
              <div
                className={`w-full max-w-md bg-white rounded-2xl border-2 shadow-2xl overflow-hidden ec-modal-pop ${
                  isStrict ? 'border-red-600' : 'border-amber-500'
                }`}
              >
                <div
                  className={`px-5 py-4 flex items-center gap-3 text-white ${
                    isStrict ? 'bg-red-600' : 'bg-amber-600'
                  }`}
                >
                  <AlertTriangle className="w-6 h-6 shrink-0" />
                  <div className="min-w-0">
                    <h2 id="ec-warning-title" className="font-display font-bold text-base">
                      {isStrict ? 'Strict Proctoring Warning' : 'Invigilator Notice'}
                    </h2>
                    <p className="text-xs opacity-90">
                      {w.teacher_name ? `From ${w.teacher_name} · ` : ''}
                      {new Date(w.sent_at).toLocaleTimeString()}
                    </p>
                  </div>
                </div>

                <div className="p-5 space-y-4">
                  <p className="text-sm font-semibold text-slate-900 leading-relaxed">{w.message}</p>
                  <p className="text-xs text-slate-500">
                    Your exam timer remains running. Acknowledge this notice to resume viewing the question paper and answer upload.
                  </p>
                  <button
                    type="button"
                    disabled={ackingWarning}
                    onClick={handleAcknowledgeWarning}
                    className={`w-full min-h-[44px] rounded-xl font-semibold text-sm text-white transition-colors disabled:opacity-60 ec-btn-tactile ${
                      isStrict ? 'bg-red-600 hover:bg-red-700' : 'bg-amber-600 hover:bg-amber-700'
                    }`}
                  >
                    {ackingWarning
                      ? 'Acknowledging...'
                      : warningQueue.length > 1
                        ? `Acknowledge (${warningQueue.length - 1} more)`
                        : 'Acknowledge & Continue'}
                  </button>
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
};
