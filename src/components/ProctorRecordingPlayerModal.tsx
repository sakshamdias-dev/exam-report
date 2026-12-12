import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Download,
  Film,
  Monitor,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Smartphone,
  Video,
  X,
} from 'lucide-react';
import { apiFetch, getAuthToken, getAuthorizedFileUrl } from '../lib/api.ts';
import type { ProctorRecordingChunk, ProctorWarning, Submission } from '../types.ts';

interface ProctorRecordingPlayerModalProps {
  examId: string;
  examCode: string;
  examName: string;
  studentId: string;
  studentName: string;
  candidateId?: string | null;
  submission?: Submission | null;
  onClose: () => void;
}

interface TimelineMarker {
  id: string;
  label: string;
  detail?: string;
  timestampMs: number;
  offsetSec: number;
  severity: 'warn' | 'critical' | 'info';
}

function formatSecs(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const ProctorRecordingPlayerModal: React.FC<ProctorRecordingPlayerModalProps> = ({
  examId,
  examCode,
  examName,
  studentId,
  studentName,
  candidateId,
  submission,
  onClose,
}) => {
  const [chunks, setChunks] = useState<ProctorRecordingChunk[]>([]);
  const [warnings, setWarnings] = useState<ProctorWarning[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeChunkIdx, setActiveChunkIdx] = useState(0);
  const [chunkLocalSec, setChunkLocalSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<1 | 1.5 | 2>(1);
  const [activeBlobUrl, setActiveBlobUrl] = useState<string | null>(null);
  const [bufferPercent, setBufferPercent] = useState<number | null>(null);
  const [chunkLoadError, setChunkLoadError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pendingSeekSecRef = useRef<number | null>(null);
  const autoAdvancePlayRef = useRef(false);
  const blobUrlCacheRef = useRef<Map<string, string>>(new Map());
  const inFlightCacheRef = useRef<Map<string, Promise<string>>>(new Map());

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    Promise.all([
      apiFetch<ProctorRecordingChunk[]>(
        `/api/exams/${encodeURIComponent(examId)}/proctor-recordings/${encodeURIComponent(studentId)}`,
      ),
      apiFetch<ProctorWarning[]>(
        `/api/exams/${encodeURIComponent(examId)}/warnings?student_id=${encodeURIComponent(studentId)}`,
      ).catch(() => [] as ProctorWarning[]),
    ])
      .then(([recList, warnList]) => {
        if (!active) return;
        const sorted = [...recList].sort((a, b) => a.chunk_index - b.chunk_index);
        setChunks(sorted);
        setWarnings(warnList);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load proctoring recordings');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [examId, studentId]);

  // Normalize sequential cumulative start/end seconds across chunks
  const normalizedChunks = useMemo(() => {
    let cursor = 0;
    return chunks.map((ch) => {
      const startSec = Number.isFinite(ch.start_offset_sec) && ch.start_offset_sec >= cursor
        ? ch.start_offset_sec
        : cursor;
      const durSec = Math.max(1, ch.duration_sec || 1);
      const item = {
        ...ch,
        _startSec: startSec,
        _durationSec: durSec,
        _endSec: startSec + durSec,
      };
      cursor = item._endSec;
      return item;
    });
  }, [chunks]);

  const totalDurationSec = useMemo(() => {
    if (normalizedChunks.length === 0) return 0;
    return normalizedChunks[normalizedChunks.length - 1]._endSec;
  }, [normalizedChunks]);

  const activeChunk = normalizedChunks[activeChunkIdx] || null;
  const globalCurrentSec = activeChunk ? activeChunk._startSec + chunkLocalSec : 0;

  // Baseline timestamp to map proctor events onto recording seconds
  const sessionOriginMs = useMemo(() => {
    const startStr = submission?.attempt_started_at || submission?.started_at;
    if (startStr) {
      const parsed = Date.parse(startStr);
      if (Number.isFinite(parsed)) return parsed;
    }
    if (normalizedChunks.length > 0) {
      const c0 = normalizedChunks[0];
      const createdMs = Date.parse(c0.created_at);
      if (Number.isFinite(createdMs)) {
        return createdMs - c0._durationSec * 1000;
      }
    }
    return Date.now();
  }, [submission?.attempt_started_at, submission?.started_at, normalizedChunks]);

  const eventMarkers = useMemo<TimelineMarker[]>(() => {
    const list: TimelineMarker[] = [];
    const logs = submission?.proctor_logs || [];
    logs.forEach((evt, idx) => {
      const ts = Date.parse(evt.timestamp);
      if (!Number.isFinite(ts)) return;
      const offsetSec = Math.max(0, Math.round((ts - sessionOriginMs) / 1000));
      const isCrit =
        evt.type === 'screen_share_interrupted' ||
        evt.type === 'screen_share_stopped' ||
        evt.type === 'camera_stopped' ||
        evt.type === 'device_switched';
      const isWarn =
        evt.type === 'tab_switch' ||
        evt.type === 'window_blur' ||
        evt.type === 'fullscreen_exit';
      list.push({
        id: `log_${idx}_${evt.timestamp}`,
        label: evt.type.replace(/_/g, ' '),
        detail: evt.detail,
        timestampMs: ts,
        offsetSec: totalDurationSec > 0 ? Math.min(totalDurationSec, offsetSec) : offsetSec,
        severity: isCrit ? 'critical' : isWarn ? 'warn' : 'info',
      });
    });

    warnings.forEach((w) => {
      const ts = Date.parse(w.sent_at);
      if (!Number.isFinite(ts)) return;
      const offsetSec = Math.max(0, Math.round((ts - sessionOriginMs) / 1000));
      list.push({
        id: `warn_${w.id}`,
        label: w.severity === 'strict' ? 'Strict Warning Sent' : 'Notice Sent',
        detail: w.message,
        timestampMs: ts,
        offsetSec: totalDurationSec > 0 ? Math.min(totalDurationSec, offsetSec) : offsetSec,
        severity: w.severity === 'strict' ? 'critical' : 'warn',
      });
    });

    list.sort((a, b) => a.timestampMs - b.timestampMs);
    return list;
  }, [submission?.proctor_logs, warnings, sessionOriginMs, totalDurationSec]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, activeChunkIdx, activeBlobUrl]);

  // Authenticated Blob pre-fetcher (with streaming progress) + background prefetch of next chunk
  async function fetchChunkBlobUrl(fileId: string, onProgress?: (pct: number) => void): Promise<string> {
    const cached = blobUrlCacheRef.current.get(fileId);
    if (cached) {
      onProgress?.(100);
      return cached;
    }
    const existingPromise = inFlightCacheRef.current.get(fileId);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = (async () => {
      const token = getAuthToken();
      const headers = new Headers();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      const res = await fetch(`/api/files/${encodeURIComponent(fileId)}/raw`, { headers });
      if (!res.ok) {
        throw new Error(`Failed to load recording segment (${res.status})`);
      }

      const contentLen = Number(res.headers.get('Content-Length') || 0);
      const mimeType = res.headers.get('Content-Type') || 'video/webm';
      if (res.body && contentLen > 0) {
        const reader = res.body.getReader();
        const chunksArr: Uint8Array[] = [];
        let loaded = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunksArr.push(value);
            loaded += value.byteLength;
            onProgress?.(Math.min(99, Math.round((loaded / contentLen) * 100)));
          }
        }
        const blob = new Blob(chunksArr as unknown as BlobPart[], { type: mimeType });
        const objUrl = URL.createObjectURL(blob);
        blobUrlCacheRef.current.set(fileId, objUrl);
        onProgress?.(100);
        return objUrl;
      }

      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      blobUrlCacheRef.current.set(fileId, objUrl);
      onProgress?.(100);
      return objUrl;
    })().finally(() => {
      inFlightCacheRef.current.delete(fileId);
    });

    inFlightCacheRef.current.set(fileId, promise);
    return promise;
  }

  useEffect(() => {
    return () => {
      for (const objUrl of blobUrlCacheRef.current.values()) {
        try {
          URL.revokeObjectURL(objUrl);
        } catch {
          // ignore
        }
      }
      blobUrlCacheRef.current.clear();
      inFlightCacheRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!activeChunk) {
      setActiveBlobUrl(null);
      setBufferPercent(null);
      return;
    }
    let mounted = true;
    setChunkLoadError(null);

    const alreadyCached = blobUrlCacheRef.current.get(activeChunk.drive_file_id);
    if (alreadyCached) {
      setActiveBlobUrl(alreadyCached);
      setBufferPercent(null);
    } else {
      setActiveBlobUrl(null);
      setBufferPercent(5);
      fetchChunkBlobUrl(activeChunk.drive_file_id, (pct) => {
        if (mounted) setBufferPercent(pct);
      })
        .then((url) => {
          if (!mounted) return;
          setActiveBlobUrl(url);
          setBufferPercent(null);
          // Background prefetch next segment so transitions are seamless
          const nextChunk = normalizedChunks[activeChunkIdx + 1];
          if (nextChunk && !blobUrlCacheRef.current.has(nextChunk.drive_file_id)) {
            void fetchChunkBlobUrl(nextChunk.drive_file_id).catch(() => {});
          }
        })
        .catch((err) => {
          if (!mounted) return;
          setBufferPercent(null);
          setChunkLoadError(err instanceof Error ? err.message : 'Unable to buffer recording segment');
        });
    }

    // Background prefetch next chunk when current was already cached
    if (alreadyCached) {
      const nextChunk = normalizedChunks[activeChunkIdx + 1];
      if (nextChunk && !blobUrlCacheRef.current.has(nextChunk.drive_file_id)) {
        void fetchChunkBlobUrl(nextChunk.drive_file_id).catch(() => {});
      }
    }

    return () => {
      mounted = false;
    };
  }, [activeChunk?.id, activeChunk?.drive_file_id, activeChunkIdx, normalizedChunks]);

  function seekToGlobalSecond(targetSec: number, shouldPlay = true) {
    if (normalizedChunks.length === 0) return;
    const clamped = Math.max(0, Math.min(totalDurationSec, targetSec));
    let targetIdx = normalizedChunks.findIndex(
      (c) => clamped >= c._startSec && clamped <= c._endSec,
    );
    if (targetIdx < 0) targetIdx = normalizedChunks.length - 1;
    const chunk = normalizedChunks[targetIdx];
    const localSec = Math.max(0, Math.min(chunk._durationSec, clamped - chunk._startSec));

    autoAdvancePlayRef.current = shouldPlay;
    if (targetIdx === activeChunkIdx && videoRef.current) {
      videoRef.current.currentTime = localSec;
      setChunkLocalSec(localSec);
      if (shouldPlay) {
        videoRef.current.play().catch(() => {});
      }
    } else {
      pendingSeekSecRef.current = localSec;
      setActiveChunkIdx(targetIdx);
      setChunkLocalSec(localSec);
    }
  }

  function togglePlayPause() {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center sm:p-4"
    >
      <div className="bg-white w-full h-full sm:h-[92vh] sm:max-w-6xl sm:rounded-2xl border border-slate-200 flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3 bg-white">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono font-semibold text-[var(--ec-secondary-text)]">{examCode}</span>
              <span aria-hidden="true">·</span>
              <span className="truncate">{examName}</span>
              {submission?.proctor_mode && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                    {submission.proctor_mode === 'mobile_fullscreen_cam_mic' ? (
                      <>
                        <Smartphone className="w-3.5 h-3.5 text-[var(--ec-accent-text)]" />
                        <span>Mobile Proctored (Fullscreen + Cam + Mic)</span>
                      </>
                    ) : (
                      <>
                        <Monitor className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                        <span>Desktop (Screen + Cam + Mic)</span>
                      </>
                    )}
                  </span>
                </>
              )}
            </div>
            <h2 className="font-display font-bold text-base sm:text-lg text-[var(--ec-secondary-text)] truncate">
              Proctoring Recording · {studentName} {candidateId ? `(${candidateId})` : ''}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-slate-100 flex items-center justify-center shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 bg-slate-50">
          {loading ? (
            <div className="h-80 rounded-xl border border-slate-200 bg-white flex items-center justify-center text-sm text-slate-500">
              Loading recorded proctoring chunks...
            </div>
          ) : error ? (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>
          ) : normalizedChunks.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-2">
              <Film className="w-10 h-10 text-slate-400 mx-auto" />
              <p className="font-semibold text-slate-700">No Proctoring Video Chunks Found</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Recording may have been disabled for this exam, or the candidate has not synced a recorded segment yet.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Video Player & Timeline */}
              <div className="lg:col-span-8 space-y-3">
                <div className="bg-slate-950 rounded-xl overflow-hidden border border-slate-800 shadow-lg">
                  <div className="aspect-video w-full bg-black flex items-center justify-center relative">
                    {chunkLoadError ? (
                      <div className="p-4 text-center space-y-2">
                        <p className="text-xs text-red-400">{chunkLoadError}</p>
                        {activeChunk && (
                          <button
                            type="button"
                            onClick={() => {
                              blobUrlCacheRef.current.delete(activeChunk.drive_file_id);
                              setChunkLoadError(null);
                              setBufferPercent(5);
                              void fetchChunkBlobUrl(activeChunk.drive_file_id, (pct) => setBufferPercent(pct))
                                .then((u) => {
                                  setActiveBlobUrl(u);
                                  setBufferPercent(null);
                                })
                                .catch((e) => {
                                  setBufferPercent(null);
                                  setChunkLoadError(e instanceof Error ? e.message : 'Retry failed');
                                });
                            }}
                            className="min-h-[34px] px-3 rounded bg-slate-800 hover:bg-slate-700 text-xs text-white font-semibold"
                          >
                            Retry Segment
                          </button>
                        )}
                      </div>
                    ) : !activeBlobUrl ? (
                      <div className="w-full max-w-xs px-4 space-y-2 text-center">
                        <p className="text-xs text-slate-300 font-medium tabular-nums">
                          Buffering Part {activeChunk ? activeChunk.chunk_index + 1 : 1}...{' '}
                          {bufferPercent !== null ? `${bufferPercent}%` : ''}
                        </p>
                        <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-[var(--ec-primary)] transition-all duration-150"
                            style={{ width: `${bufferPercent ?? 20}%` }}
                          />
                        </div>
                      </div>
                    ) : (
                      <video
                        key={`${activeChunk?.id}_${activeBlobUrl}`}
                        ref={videoRef}
                        src={activeBlobUrl}
                        controls
                        playsInline
                        onLoadedMetadata={() => {
                          const vid = videoRef.current;
                          if (!vid) return;
                          vid.playbackRate = playbackRate;
                          if (pendingSeekSecRef.current !== null) {
                            vid.currentTime = pendingSeekSecRef.current;
                            pendingSeekSecRef.current = null;
                          }
                          if (autoAdvancePlayRef.current) {
                            autoAdvancePlayRef.current = false;
                            vid.play().catch(() => {});
                          }
                        }}
                        onTimeUpdate={() => {
                          if (videoRef.current) {
                            setChunkLocalSec(videoRef.current.currentTime || 0);
                          }
                        }}
                        onPlay={() => setIsPlaying(true)}
                        onPause={() => setIsPlaying(false)}
                        onEnded={() => {
                          if (activeChunkIdx + 1 < normalizedChunks.length) {
                            autoAdvancePlayRef.current = true;
                            pendingSeekSecRef.current = 0;
                            setActiveChunkIdx((i) => i + 1);
                            setChunkLocalSec(0);
                          } else {
                            setIsPlaying(false);
                          }
                        }}
                        className="w-full h-full object-contain"
                      />
                    )}
                  </div>

                  {/* Unified Multi-Chunk Scrubber + Speed Controls */}
                  <div className="p-3 bg-slate-900 text-slate-100 space-y-2.5 border-t border-slate-800">
                    <div className="relative flex items-center gap-3">
                      <span className="font-mono text-xs tabular-nums text-slate-300 w-14">
                        {formatSecs(globalCurrentSec)}
                      </span>
                      <div className="relative flex-1 flex items-center">
                        <input
                          type="range"
                          min={0}
                          max={Math.max(1, totalDurationSec)}
                          step={1}
                          value={Math.min(totalDurationSec, Math.round(globalCurrentSec))}
                          onChange={(e) => seekToGlobalSecond(Number(e.target.value), isPlaying)}
                          aria-label="Seek proctoring timeline"
                          className="w-full accent-[var(--ec-accent)] cursor-pointer"
                        />
                      </div>
                      <span className="font-mono text-xs tabular-nums text-slate-400 w-14 text-right">
                        {formatSecs(totalDurationSec)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={activeChunkIdx === 0}
                          onClick={() => {
                            autoAdvancePlayRef.current = isPlaying;
                            pendingSeekSecRef.current = 0;
                            setActiveChunkIdx((i) => Math.max(0, i - 1));
                          }}
                          className="min-h-[34px] px-2.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 flex items-center gap-1"
                        >
                          <SkipBack className="w-3.5 h-3.5" />
                          <span>Prev</span>
                        </button>
                        <button
                          type="button"
                          onClick={togglePlayPause}
                          className="min-h-[34px] px-3 rounded bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] font-semibold flex items-center gap-1"
                        >
                          {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                          <span>{isPlaying ? 'Pause' : 'Play'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={activeChunkIdx >= normalizedChunks.length - 1}
                          onClick={() => {
                            autoAdvancePlayRef.current = isPlaying;
                            pendingSeekSecRef.current = 0;
                            setActiveChunkIdx((i) => Math.min(normalizedChunks.length - 1, i + 1));
                          }}
                          className="min-h-[34px] px-2.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 flex items-center gap-1"
                        >
                          <span>Next</span>
                          <SkipForward className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span className="text-slate-400">Speed:</span>
                        {([1, 1.5, 2] as const).map((rate) => (
                          <button
                            key={rate}
                            type="button"
                            onClick={() => setPlaybackRate(rate)}
                            className={`min-h-[30px] px-2.5 rounded font-mono font-semibold ${
                              playbackRate === rate
                                ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)]'
                                : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                            }`}
                          >
                            {rate}x
                          </button>
                        ))}
                        {activeChunk && (
                          <a
                            href={getAuthorizedFileUrl(activeChunk.drive_file_id, true)}
                            download={`${examCode}_${studentName}_Part${activeChunk.chunk_index + 1}.webm`}
                            className="min-h-[30px] px-2.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 ml-1"
                          >
                            <Download className="w-3 h-3" />
                            <span>Save Segment</span>
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Chunk Selector Strip */}
                <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
                  <p className="text-xs font-semibold text-slate-600 tabular-nums">
                    Recorded Segments ({normalizedChunks.length} · Total {formatSecs(totalDurationSec)})
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {normalizedChunks.map((ch, idx) => (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => {
                          autoAdvancePlayRef.current = true;
                          pendingSeekSecRef.current = 0;
                          setActiveChunkIdx(idx);
                          setChunkLocalSec(0);
                        }}
                        className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 tabular-nums ${
                          idx === activeChunkIdx
                            ? 'bg-[var(--ec-tab-active-bg)] text-[var(--ec-tab-active-text)] border-transparent'
                            : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Video className="w-3.5 h-3.5" />
                        <span>
                          Part {ch.chunk_index + 1} ({formatSecs(ch._startSec)}–{formatSecs(ch._endSec)})
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Proctor Event Timeline Markers */}
              <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 flex flex-col max-h-[540px]">
                <div className="border-b border-slate-200 pb-2.5 mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-[var(--ec-accent-text)]" />
                    <h3 className="font-display font-bold text-sm text-[var(--ec-secondary-text)]">
                      Proctor Event Markers
                    </h3>
                  </div>
                  <span className="text-xs text-slate-500 tabular-nums">{eventMarkers.length}</span>
                </div>

                {eventMarkers.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">
                    No integrity events or warnings logged for this session.
                  </p>
                ) : (
                  <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                    {eventMarkers.map((mk) => (
                      <button
                        key={mk.id}
                        type="button"
                        onClick={() => seekToGlobalSecond(mk.offsetSec, true)}
                        className={`w-full text-left p-2.5 rounded-lg border transition-colors ${
                          mk.severity === 'critical'
                            ? 'border-red-200 bg-red-50/70 hover:bg-red-100/70'
                            : mk.severity === 'warn'
                              ? 'border-amber-200 bg-amber-50/70 hover:bg-amber-100/70'
                              : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900 capitalize">{mk.label}</span>
                          <span className="text-[11px] font-mono tabular-nums text-[var(--ec-primary-text)] font-bold flex items-center gap-1 shrink-0">
                            <Clock className="w-3 h-3" />
                            {formatSecs(mk.offsetSec)}
                          </span>
                        </div>
                        {mk.detail && (
                          <p className="text-[11px] text-slate-600 mt-0.5 line-clamp-2">{mk.detail}</p>
                        )}
                        <p className="text-[10px] text-slate-400 mt-0.5 tabular-nums">
                          {new Date(mk.timestampMs).toLocaleTimeString()} · Click to jump
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
