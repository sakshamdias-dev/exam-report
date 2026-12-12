import { apiFetch, getAuthToken } from './api.ts';
import { wsClient } from './wsClient.ts';

export type TrackRole = 'cam' | 'mic' | 'screen';

export interface ProctorCapabilities {
  cam: boolean;
  mic: boolean;
  screen: boolean;
}

export interface WebRtcSignalPayload {
  requestStream?: boolean;
  requestSessionId?: string;
  closeStream?: boolean;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  candidates?: RTCIceCandidateInit[];
  midRoles?: Record<string, TrackRole>;
  streamIds?: {
    cam: string | null;
    screen: string | null;
  };
  capabilities?: ProctorCapabilities;
}

export interface RelayedExamSignal {
  id: string;
  ts: number;
  examId: string;
  studentId: string;
  fromUserId: string;
  targetUserId: string | null;
  signalType: 'webrtc:signal' | 'webrtc:student_ready';
  payload: WebRtcSignalPayload;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

let runtimeRtcConfig: RTCConfiguration = {
  iceServers: DEFAULT_ICE_SERVERS,
  iceCandidatePoolSize: 4,
};

export function setRuntimeRtcConfig(cfg?: { iceServers?: RTCIceServer[] } | null): void {
  if (cfg?.iceServers && Array.isArray(cfg.iceServers) && cfg.iceServers.length > 0) {
    runtimeRtcConfig = {
      iceServers: cfg.iceServers,
      iceCandidatePoolSize: 4,
    };
  } else {
    runtimeRtcConfig = {
      iceServers: DEFAULT_ICE_SERVERS,
      iceCandidatePoolSize: 4,
    };
  }
}

export function getRtcConfig(): RTCConfiguration {
  return runtimeRtcConfig;
}

function makeSignalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

export interface OutboundExamSignal {
  examId: string;
  studentId: string;
  targetUserId?: string | null;
  signalType: 'webrtc:signal' | 'webrtc:student_ready';
  signal: WebRtcSignalPayload;
}

const restQueue: OutboundExamSignal[] = [];
let restFlushInFlight = false;

async function flushRestQueue(): Promise<void> {
  if (restFlushInFlight) return;
  restFlushInFlight = true;
  try {
    while (restQueue.length > 0) {
      if (!getAuthToken()) {
        restQueue.length = 0;
        break;
      }
      const next = restQueue.shift()!;

      // Coalesce consecutive ICE-only signals for the same peer & exam
      const isCandidateOnly =
        next.signalType === 'webrtc:signal' &&
        !next.signal.sdp &&
        !next.signal.requestStream &&
        !next.signal.closeStream &&
        Boolean(next.signal.candidate);

      let signalToSend: WebRtcSignalPayload = next.signal;
      if (isCandidateOnly && next.signal.candidate) {
        const batched: RTCIceCandidateInit[] = [next.signal.candidate];
        while (restQueue.length > 0) {
          const peek = restQueue[0];
          const sameTarget =
            peek.signalType === 'webrtc:signal' &&
            peek.examId === next.examId &&
            peek.studentId === next.studentId &&
            peek.targetUserId === next.targetUserId &&
            !peek.signal.sdp &&
            !peek.signal.requestStream &&
            !peek.signal.closeStream &&
            Boolean(peek.signal.candidate);
          if (!sameTarget || batched.length >= 25) break;
          const popped = restQueue.shift()!;
          if (popped.signal.candidate) batched.push(popped.signal.candidate);
        }
        if (batched.length > 1) {
          signalToSend = { candidates: batched };
        }
      }

      try {
        await apiFetch(`/api/exams/${encodeURIComponent(next.examId)}/webrtc-signals`, {
          method: 'POST',
          body: JSON.stringify({
            studentId: next.studentId,
            targetUserId: next.targetUserId ?? null,
            signalType: next.signalType,
            signal: signalToSend,
          }),
        });
      } catch {
        // Ignore transient network errors so subsequent signals still flush
      }
    }
  } finally {
    restFlushInFlight = false;
  }
}

export function sendExamSignal(input: OutboundExamSignal): void {
  const sigId = makeSignalId();

  if (input.signalType === 'webrtc:student_ready') {
    wsClient.send({
      type: 'webrtc:student_ready',
      _sigId: sigId,
      targetRoles: ['teacher', 'admin'],
      examId: input.examId,
      studentId: input.studentId,
      capabilities: input.signal.capabilities,
    });
  } else {
    wsClient.send({
      type: 'webrtc:signal',
      _sigId: sigId,
      targetUserId: input.targetUserId,
      examId: input.examId,
      signal: input.signal,
    });
  }

  // Always mirror via HTTPS REST whenever a persistent native /ws socket is not open
  // (e.g. Vercel serverless deployments or before WS handshake completes).
  if (!wsClient.isNativeWsOpen() && getAuthToken()) {
    restQueue.push(input);
    void flushRestQueue();
  }
}

export async function pollExamSignals(params: {
  examId: string;
  studentId?: string;
  sinceMs: number;
}): Promise<{ serverTime: number; signals: RelayedExamSignal[] }> {
  const qs = new URLSearchParams();
  if (params.sinceMs > 0) qs.set('since', String(params.sinceMs));
  if (params.studentId) qs.set('student_id', params.studentId);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiFetch<{ serverTime: number; signals: RelayedExamSignal[] }>(
    `/api/exams/${encodeURIComponent(params.examId)}/webrtc-signals${suffix}`,
  );
}
