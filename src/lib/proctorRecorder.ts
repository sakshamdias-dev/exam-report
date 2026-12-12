import { apiFetch, fileToBase64 } from './api.ts';
import type { ProctorRecordingChunk } from '../types.ts';

export interface ProctorRecorderStatus {
  isRecording: boolean;
  isSyncing: boolean;
  uploadedChunks: number;
  pendingChunks: number;
  lastError: string | null;
}

interface PendingChunkJob {
  chunkIndex: number;
  startOffsetSec: number;
  durationSec: number;
  blob: Blob;
  mimeType: string;
}

export interface ProctorRecorderController {
  start: () => void;
  updateStreams: (camStream: MediaStream | null, screenStream: MediaStream | null) => void;
  stopAndFlush: () => Promise<void>;
  getStatus: () => ProctorRecorderStatus;
}

function pickSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'video/webm';
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c)) return c;
  }
  return 'video/webm';
}

export function createProctorRecorder(opts: {
  examId: string;
  examCode: string;
  candidateLabel: string;
  camStream: MediaStream | null;
  screenStream: MediaStream | null;
  chunkDurationMs?: number;
  onStatusChange?: (status: ProctorRecorderStatus) => void;
}): ProctorRecorderController {
  const CHUNK_MS = opts.chunkDurationMs ?? 240_000; // 4 minutes per standalone WebM segment
  const WIDTH = 1280;
  const HEIGHT = 720;
  const PIP_W = 240;
  const PIP_H = 180;
  const FPS = 10;

  let active = false;
  let stopped = false;
  let camStream = opts.camStream;
  let screenStream = opts.screenStream;

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');

  const screenVideo = document.createElement('video');
  screenVideo.muted = true;
  screenVideo.playsInline = true;
  screenVideo.autoplay = true;

  const camVideo = document.createElement('video');
  camVideo.muted = true;
  camVideo.playsInline = true;
  camVideo.autoplay = true;

  let audioCtx: AudioContext | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  let audioSourceNode: MediaStreamAudioSourceNode | null = null;
  let mixedStream: MediaStream | null = null;

  let drawTimer: number | null = null;
  let rotateTimer: number | null = null;
  let recorder: MediaRecorder | null = null;
  let segmentChunks: Blob[] = [];
  let sessionStartMs = Date.now();
  let segmentStartMs = Date.now();
  let nextChunkIndex = 0;

  const uploadQueue: PendingChunkJob[] = [];
  let uploading = false;
  let uploadedCount = 0;
  let lastError: string | null = null;
  let flushWaiters: Array<() => void> = [];

  function emitStatus() {
    opts.onStatusChange?.({
      isRecording: active && !stopped,
      isSyncing: uploading || uploadQueue.length > 0,
      uploadedChunks: uploadedCount,
      pendingChunks: uploadQueue.length + (uploading ? 1 : 0),
      lastError,
    });
  }

  function attachVideoStreams() {
    if (screenVideo.srcObject !== screenStream) {
      screenVideo.srcObject = screenStream;
      if (screenStream) screenVideo.play().catch(() => {});
    }
    if (camVideo.srcObject !== camStream) {
      camVideo.srcObject = camStream;
      if (camStream) camVideo.play().catch(() => {});
    }
    connectMicAudio();
  }

  function connectMicAudio() {
    if (!audioCtx || !audioDest) return;
    try {
      audioSourceNode?.disconnect();
    } catch {
      // ignore
    }
    audioSourceNode = null;
    const micTracks = camStream?.getAudioTracks().filter((t) => t.readyState === 'live') || [];
    if (micTracks.length > 0) {
      try {
        const micOnly = new MediaStream(micTracks);
        audioSourceNode = audioCtx.createMediaStreamSource(micOnly);
        audioSourceNode.connect(audioDest);
      } catch {
        // ignore audio source error
      }
    }
  }

  function drawFrame() {
    if (!ctx) return;
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    const headerH = 34;
    const bodyH = HEIGHT - headerH;

    // 1. Primary Screen Feed
    const hasScreen =
      screenVideo.srcObject &&
      screenVideo.readyState >= 2 &&
      screenVideo.videoWidth > 0 &&
      screenVideo.videoHeight > 0;

    if (hasScreen) {
      const scale = Math.min(WIDTH / screenVideo.videoWidth, bodyH / screenVideo.videoHeight);
      const dw = Math.round(screenVideo.videoWidth * scale);
      const dh = Math.round(screenVideo.videoHeight * scale);
      const dx = Math.round((WIDTH - dw) / 2);
      const dy = headerH + Math.round((bodyH - dh) / 2);
      ctx.drawImage(screenVideo, dx, dy, dw, dh);
    } else {
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(0, headerH, WIDTH, bodyH);
      ctx.fillStyle = '#94A3B8';
      ctx.font = '600 20px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Screen feed awaiting or paused', WIDTH / 2, headerH + bodyH / 2);
      ctx.textAlign = 'left';
    }

    // 2. Top Watermark Bar
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fillRect(0, 0, WIDTH, headerH);
    ctx.fillStyle = '#EF4444';
    ctx.beginPath();
    ctx.arc(18, headerH / 2, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#F8FAFC';
    ctx.font = '600 13px monospace';
    ctx.fillText(
      `PROCTOR REC · ${opts.examCode} · ${opts.candidateLabel}`.slice(0, 82),
      32,
      22,
    );

    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
    ctx.fillStyle = '#CBD5E1';
    ctx.textAlign = 'right';
    ctx.fillText(ts, WIDTH - 14, 22);
    ctx.textAlign = 'left';

    // 3. Bottom-Right Webcam PiP (240x180)
    const pipX = WIDTH - PIP_W - 16;
    const pipY = HEIGHT - PIP_H - 16;
    ctx.save();
    ctx.fillStyle = '#020617';
    ctx.fillRect(pipX - 2, pipY - 2, PIP_W + 4, PIP_H + 4);
    const hasCam =
      camVideo.srcObject &&
      camVideo.readyState >= 2 &&
      camVideo.videoWidth > 0 &&
      camVideo.videoHeight > 0;
    if (hasCam) {
      ctx.drawImage(camVideo, pipX, pipY, PIP_W, PIP_H);
    } else {
      ctx.fillStyle = '#334155';
      ctx.fillRect(pipX, pipY, PIP_W, PIP_H);
      ctx.fillStyle = '#E2E8F0';
      ctx.font = '500 12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Camera Paused', pipX + PIP_W / 2, pipY + PIP_H / 2 + 4);
      ctx.textAlign = 'left';
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
    ctx.lineWidth = 2;
    ctx.strokeRect(pipX, pipY, PIP_W, PIP_H);
    ctx.restore();
  }

  async function processQueue() {
    if (uploading) return;
    if (uploadQueue.length === 0) {
      const waiters = [...flushWaiters];
      flushWaiters = [];
      waiters.forEach((fn) => fn());
      emitStatus();
      return;
    }

    uploading = true;
    emitStatus();

    const job = uploadQueue.shift()!;
    let ok = false;
    let attempt = 0;

    while (!ok && attempt < 3) {
      attempt += 1;
      try {
        const base64Data = await fileToBase64(job.blob);
        await apiFetch<ProctorRecordingChunk>(
          `/api/exams/${encodeURIComponent(opts.examId)}/proctor-recordings/chunk`,
          {
            method: 'POST',
            body: JSON.stringify({
              chunk_index: job.chunkIndex,
              start_offset_sec: job.startOffsetSec,
              duration_sec: job.durationSec,
              mime_type: job.mimeType,
              base64_data: base64Data,
              file_size_bytes: job.blob.size,
            }),
          },
        );
        ok = true;
        uploadedCount += 1;
        lastError = null;
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Chunk upload failed';
        if (attempt < 3) {
          await new Promise((r) => window.setTimeout(r, attempt * 1500));
        }
      }
    }

    uploading = false;
    emitStatus();
    void processQueue();
  }

  function startSegment() {
    if (!mixedStream || stopped || typeof MediaRecorder === 'undefined') return;
    const mimeType = pickSupportedMimeType();
    segmentChunks = [];
    segmentStartMs = Date.now();
    const startOffsetSec = Math.max(0, Math.round((segmentStartMs - sessionStartMs) / 1000));
    const chunkIndex = nextChunkIndex++;

    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(mixedStream, {
        mimeType,
        videoBitsPerSecond: 400_000,
        audioBitsPerSecond: 32_000,
      });
    } catch {
      rec = new MediaRecorder(mixedStream);
    }

    recorder = rec;
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) segmentChunks.push(ev.data);
    };

    rec.onstop = () => {
      const endMs = Date.now();
      const durationSec = Math.max(1, Math.round((endMs - segmentStartMs) / 1000));
      const actualMime = rec.mimeType || mimeType || 'video/webm';
      const blob = new Blob(segmentChunks, { type: actualMime });
      segmentChunks = [];
      if (blob.size > 0) {
        uploadQueue.push({
          chunkIndex,
          startOffsetSec,
          durationSec,
          blob,
          mimeType: actualMime,
        });
        void processQueue();
      } else if (uploadQueue.length === 0 && !uploading) {
        const waiters = [...flushWaiters];
        flushWaiters = [];
        waiters.forEach((fn) => fn());
      }
      if (!stopped && active) {
        startSegment();
      }
    };

    rec.start(1000);
  }

  function rotateSegment() {
    if (stopped || !active) return;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
  }

  return {
    start() {
      if (active || stopped || typeof MediaRecorder === 'undefined') return;
      active = true;
      sessionStartMs = Date.now();

      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          audioCtx = new AudioCtx();
          audioDest = audioCtx.createMediaStreamDestination();
        }
      } catch {
        audioCtx = null;
        audioDest = null;
      }

      attachVideoStreams();
      drawFrame();

      const canvasStream = canvas.captureStream(FPS);
      const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
      if (audioDest) {
        tracks.push(...audioDest.stream.getAudioTracks());
      }
      mixedStream = new MediaStream(tracks);

      drawTimer = window.setInterval(drawFrame, Math.round(1000 / FPS));
      rotateTimer = window.setInterval(rotateSegment, CHUNK_MS);

      startSegment();
      emitStatus();
    },

    updateStreams(nextCam, nextScreen) {
      camStream = nextCam;
      screenStream = nextScreen;
      if (active && !stopped) {
        attachVideoStreams();
      }
    },

    async stopAndFlush() {
      if (stopped) {
        if (!uploading && uploadQueue.length === 0) return;
        await new Promise<void>((resolve) => flushWaiters.push(resolve));
        return;
      }

      stopped = true;
      active = false;
      if (drawTimer !== null) {
        window.clearInterval(drawTimer);
        drawTimer = null;
      }
      if (rotateTimer !== null) {
        window.clearInterval(rotateTimer);
        rotateTimer = null;
      }

      const waitFinalChunk = new Promise<void>((resolve) => {
        if (!recorder || recorder.state === 'inactive') {
          resolve();
          return;
        }
        const prevOnStop = recorder.onstop;
        recorder.onstop = (ev) => {
          if (typeof prevOnStop === 'function') {
            prevOnStop.call(recorder as MediaRecorder, ev);
          }
          resolve();
        };
        try {
          recorder.stop();
        } catch {
          resolve();
        }
      });

      await waitFinalChunk;

      // Wait up to 45s for queued uploads so final submit never hangs indefinitely
      if (uploading || uploadQueue.length > 0) {
        await Promise.race([
          new Promise<void>((resolve) => flushWaiters.push(resolve)),
          new Promise<void>((resolve) => window.setTimeout(resolve, 45_000)),
        ]);
      }

      mixedStream?.getTracks().forEach((t) => t.stop());
      mixedStream = null;
      screenVideo.srcObject = null;
      camVideo.srcObject = null;
      try {
        audioSourceNode?.disconnect();
        await audioCtx?.close();
      } catch {
        // ignore
      }
      audioCtx = null;
      audioDest = null;
      emitStatus();
    },

    getStatus() {
      return {
        isRecording: active && !stopped,
        isSyncing: uploading || uploadQueue.length > 0,
        uploadedChunks: uploadedCount,
        pendingChunks: uploadQueue.length + (uploading ? 1 : 0),
        lastError,
      };
    },
  };
}
