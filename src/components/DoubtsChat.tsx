import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  Square,
  Monitor,
  Send,
  Volume2,
  Video,
  MessageSquare,
  Paperclip,
  Camera,
  FileText,
  Download,
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from 'lucide-react';
import {
  apiFetch,
  fileToBase64,
  getAuthorizedFileUrl,
  uploadFileWithProgress,
} from '../lib/api.ts';
import { compressChatImage } from '../lib/pdfTools.ts';
import { wsClient } from '../lib/wsClient.ts';
import type { DoubtMessage, UserProfile } from '../types.ts';

interface DoubtsChatProps {
  examId: string;
  studentId: string;
  currentUser: UserProfile;
  studentName?: string;
}

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_IMAGE_MIME = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);
const ALLOWED_DOC_MIME = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

function isAllowedDocExtension(name: string): boolean {
  return /\.(pdf|doc|docx|txt|csv|xls|xlsx|ppt|pptx)$/i.test(name);
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const DoubtsChat: React.FC<DoubtsChatProps> = ({
  examId,
  studentId,
  currentUser,
  studentName,
}) => {
  const [messages, setMessages] = useState<DoubtMessage[]>([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [recordingMode, setRecordingMode] = useState<'none' | 'audio' | 'screen'>('none');
  const [error, setError] = useState<string | null>(null);

  // Attachment upload progress & optimistic preview state
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadingName, setUploadingName] = useState<string>('');
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);

  // Image Lightbox state
  const [lightboxImage, setLightboxImage] = useState<{
    src: string;
    name: string;
    downloadUrl: string;
  } | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState(1);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);

    const fetchMessages = (isInitial = false) => {
      apiFetch<DoubtMessage[]>(
        `/api/exams/${encodeURIComponent(examId)}/doubts?student_id=${encodeURIComponent(studentId)}`,
      )
        .then((list) => {
          if (active) setMessages(list);
        })
        .catch((err) => {
          if (active && isInitial) {
            setError(err instanceof Error ? err.message : 'Unable to load doubts');
          }
        })
        .finally(() => {
          if (active && isInitial) setLoading(false);
        });
    };

    fetchMessages(true);

    const unsub = wsClient.subscribe((evt) => {
      if (evt.type === 'doubt:new' && evt.message) {
        const msg = evt.message as DoubtMessage;
        if (msg.exam_id === examId && msg.student_id === studentId) {
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        }
      }
    });

    const syncInterval = window.setInterval(() => {
      if (!wsClient.isNativeWsOpen()) {
        fetchMessages(false);
      }
    }, 5000);

    return () => {
      active = false;
      clearInterval(syncInterval);
      unsub();
    };
  }, [examId, studentId]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, pendingPreviewUrl]);

  async function handleSendText(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    const tempId = `opt_${Date.now()}`;
    const optimistic: DoubtMessage = {
      id: tempId,
      exam_id: examId,
      student_id: studentId,
      sender_id: currentUser.id,
      sender_name: currentUser.full_name,
      sender_role: currentUser.role,
      message_type: 'text',
      content: trimmed,
      created_at: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, optimistic]);
    setText('');
    setError(null);

    try {
      const saved = await apiFetch<DoubtMessage>(`/api/exams/${encodeURIComponent(examId)}/doubts`, {
        method: 'POST',
        body: JSON.stringify({
          student_id: studentId,
          message_type: 'text',
          content: trimmed,
        }),
      });
      setMessages((prev) => {
        const withoutOpt = prev.filter((m) => m.id !== tempId);
        return withoutOpt.some((m) => m.id === saved.id) ? withoutOpt : [...withoutOpt, saved];
      });
      wsClient.broadcastFallback({ type: 'doubt:new', message: saved });
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setError(err instanceof Error ? err.message : 'Failed to send message');
    }
  }

  async function handleSelectAttachment(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || sending || uploadProgress !== null) return;

    setError(null);

    const isImage = ALLOWED_IMAGE_MIME.has(file.type) || /\.(jpe?g|png|webp|gif)$/i.test(file.name);
    const isDoc = ALLOWED_DOC_MIME.has(file.type) || isAllowedDocExtension(file.name);

    if (!isImage && !isDoc) {
      setError('Unsupported file format. Allowed: JPG, PNG, WEBP, GIF, PDF, DOC/DOCX, TXT, CSV, XLSX, PPTX.');
      return;
    }

    if (file.size > MAX_ATTACHMENT_BYTES) {
      setError(`File exceeds 10 MB limit (${formatBytes(file.size)}). Please choose a smaller file.`);
      return;
    }

    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setUploadingName(file.name);
    setUploadProgress(5);

    let localObjectUrl: string | null = null;
    if (isImage) {
      localObjectUrl = URL.createObjectURL(file);
      setPendingPreviewUrl(localObjectUrl);
    }

    try {
      let uploadFileName = file.name;
      let uploadMime = file.type || 'application/octet-stream';
      let base64Data = '';
      let finalByteSize = file.size;

      if (isImage) {
        const compressed = await compressChatImage(file, 1400);
        uploadFileName = compressed.fileName;
        uploadMime = compressed.mimeType;
        base64Data = compressed.base64Data;
        finalByteSize = compressed.blob.size;
      } else {
        base64Data = await fileToBase64(file);
      }

      if (finalByteSize > MAX_ATTACHMENT_BYTES) {
        throw new Error('Attachment still exceeds 10 MB limit after optimization.');
      }

      const uploadRes = await uploadFileWithProgress({
        fileName: uploadFileName,
        mimeType: uploadMime,
        base64Data,
        folderPath: `doubts/${examId}/${studentId}`,
        onProgress: (pct) => setUploadProgress(pct),
        signal: controller.signal,
      });

      const caption = text.trim();
      const saved = await apiFetch<DoubtMessage>(`/api/exams/${encodeURIComponent(examId)}/doubts`, {
        method: 'POST',
        body: JSON.stringify({
          student_id: studentId,
          message_type: isImage ? 'image' : 'file',
          content: caption || uploadFileName,
          file_id: uploadRes.fileId,
          file_name: uploadFileName,
          mime_type: uploadMime,
          file_size: finalByteSize,
          file_url: uploadRes.directUrl || getAuthorizedFileUrl(uploadRes.fileId),
        }),
      });

      if (caption) setText('');
      setMessages((prev) => (prev.some((m) => m.id === saved.id) ? prev : [...prev, saved]));
      wsClient.broadcastFallback({ type: 'doubt:new', message: saved });
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Attachment upload failed');
      }
    } finally {
      uploadAbortRef.current = null;
      setUploadProgress(null);
      setUploadingName('');
      if (localObjectUrl) {
        URL.revokeObjectURL(localObjectUrl);
      }
      setPendingPreviewUrl(null);
    }
  }

  function handleCancelUpload() {
    uploadAbortRef.current?.abort();
  }

  async function startRecording(kind: 'audio' | 'screen') {
    setError(null);
    try {
      const stream =
        kind === 'audio'
          ? await navigator.mediaDevices.getUserMedia({ audio: true })
          : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });

      mediaStreamRef.current = stream;
      chunksRef.current = [];
      const mimeType = kind === 'audio' ? 'audio/webm' : 'video/webm';
      const recorder = new MediaRecorder(
        stream,
        MediaRecorder.isTypeSupported(mimeType) ? { mimeType } : undefined,
      );
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        setRecordingMode('none');

        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || mimeType });
        if (blob.size === 0) return;

        setSending(true);
        try {
          const base64Data = await fileToBase64(blob);
          const uploadRes = await apiFetch<{ fileId: string }>('/api/files/upload', {
            method: 'POST',
            body: JSON.stringify({
              fileName: `doubt_${kind}_${Date.now()}.webm`,
              mimeType: blob.type || mimeType,
              base64Data,
              folderPath: `doubts/${examId}`,
            }),
          });

          const saved = await apiFetch<DoubtMessage>(
            `/api/exams/${encodeURIComponent(examId)}/doubts`,
            {
              method: 'POST',
              body: JSON.stringify({
                student_id: studentId,
                message_type: kind === 'audio' ? 'audio' : 'screen_recording',
                content: uploadRes.fileId,
              }),
            },
          );

          setMessages((prev) => (prev.some((m) => m.id === saved.id) ? prev : [...prev, saved]));
          wsClient.broadcastFallback({ type: 'doubt:new', message: saved });
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Media upload failed');
        } finally {
          setSending(false);
        }
      };

      recorder.start();
      setRecordingMode(kind);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Permission denied for recording');
      setRecordingMode('none');
    }
  }

  function stopRecording() {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  }

  return (
    <div className="flex flex-col h-full bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare className="w-4 h-4 text-[var(--ec-primary-text)] shrink-0" />
          <span className="font-semibold text-sm text-[var(--ec-secondary-text)] truncate">
            {studentName ? `Doubts · ${studentName}` : 'Invigilator Doubts Channel'}
          </span>
        </div>
        <span className="text-xs text-slate-500 tabular-nums shrink-0">
          {messages.length} messages
        </span>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 min-h-[240px] max-h-[460px]">
        {loading ? (
          <div className="space-y-2.5">
            <div className="h-12 w-2/3 rounded-lg ec-shimmer" />
            <div className="h-12 w-1/2 ml-auto rounded-lg ec-shimmer" />
          </div>
        ) : messages.length === 0 && uploadProgress === null ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-8 text-slate-500 text-sm">
            <MessageSquare className="w-8 h-8 text-slate-300 mb-2" />
            <p className="font-medium text-slate-700">No doubts raised yet</p>
            <p className="text-xs text-slate-500 mt-1">
              Send text notes, images, documents, voice clips, or screen recordings in real time.
            </p>
          </div>
        ) : (
          <>
            {messages.map((m) => {
              const isMine = m.sender_id === currentUser.id;
              const attachFileId = m.file_id || (m.content && !m.content.includes(' ') ? m.content : '');
              const imgUrl = attachFileId ? getAuthorizedFileUrl(attachFileId) : m.file_url || '';
              const downloadUrl = attachFileId
                ? getAuthorizedFileUrl(attachFileId, true)
                : m.file_url || '#';

              return (
                <div
                  key={m.id}
                  className={`flex flex-col max-w-[85%] ec-fade-slide-in ${isMine ? 'ml-auto items-end' : 'mr-auto items-start'}`}
                >
                  <div className="text-[11px] text-slate-500 mb-1 flex items-center gap-1.5">
                    <span className="font-medium text-slate-700">
                      {isMine
                        ? 'You'
                        : m.sender_name || (m.sender_role === 'teacher' ? 'Invigilator' : 'Student')}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {new Date(m.created_at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>

                  <div
                    className={`rounded-xl px-3.5 py-2.5 text-sm border ${
                      isMine
                        ? 'bg-[var(--ec-primary)] text-[var(--ec-on-primary)] border-[var(--ec-primary)]'
                        : 'bg-slate-50 text-slate-800 border-slate-200'
                    }`}
                  >
                    {m.message_type === 'text' && (
                      <p className="whitespace-pre-wrap break-words">{m.content}</p>
                    )}

                    {m.message_type === 'image' && (
                      <div className="space-y-2 max-w-[260px]">
                        <button
                          type="button"
                          onClick={() => {
                            setLightboxZoom(1);
                            setLightboxImage({
                              src: imgUrl,
                              name: m.file_name || 'Attached Image',
                              downloadUrl,
                            });
                          }}
                          className="block rounded-lg overflow-hidden border border-black/10 bg-black/5 hover:opacity-95 transition-opacity"
                        >
                          <img
                            src={imgUrl}
                            alt={m.file_name || 'Doubt attachment'}
                            className="w-full max-h-52 object-cover"
                            loading="lazy"
                          />
                        </button>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate opacity-90">
                            {m.content && m.content !== m.file_name
                              ? m.content
                              : m.file_name || 'Image attachment'}
                          </span>
                          <a
                            href={downloadUrl}
                            download={m.file_name || 'image'}
                            className="underline font-medium shrink-0 opacity-90 hover:opacity-100"
                          >
                            Save
                          </a>
                        </div>
                      </div>
                    )}

                    {m.message_type === 'file' && (
                      <div className="flex items-center gap-2.5 min-w-[210px] max-w-[290px]">
                        <div
                          className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                            isMine ? 'bg-white/15' : 'bg-white border border-slate-200'
                          }`}
                        >
                          <FileText className="w-4 h-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold truncate">
                            {m.file_name || m.content || 'Document'}
                          </p>
                          <p className="text-[11px] opacity-80 tabular-nums">
                            {formatBytes(m.file_size) || 'File attachment'}
                          </p>
                        </div>
                        <a
                          href={downloadUrl}
                          download={m.file_name || 'attachment'}
                          aria-label={`Download ${m.file_name || 'file'}`}
                          className={`min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center shrink-0 ${
                            isMine
                              ? 'bg-white/20 hover:bg-white/30'
                              : 'bg-white border border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          <Download className="w-4 h-4" />
                        </a>
                      </div>
                    )}

                    {m.message_type === 'audio' && (
                      <div className="space-y-1.5 min-w-[210px]">
                        <div className="flex items-center gap-1.5 text-xs font-medium opacity-90">
                          <Volume2 className="w-3.5 h-3.5" />
                          <span>Voice Note</span>
                        </div>
                        <audio
                          controls
                          preload="none"
                          src={getAuthorizedFileUrl(m.content)}
                          className="w-full h-8"
                        />
                      </div>
                    )}

                    {m.message_type === 'screen_recording' && (
                      <div className="space-y-1.5 min-w-[230px]">
                        <div className="flex items-center gap-1.5 text-xs font-medium opacity-90">
                          <Video className="w-3.5 h-3.5" />
                          <span>Screen Recording</span>
                        </div>
                        <video
                          controls
                          preload="metadata"
                          src={getAuthorizedFileUrl(m.content)}
                          className="w-full max-w-xs rounded-lg bg-black"
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Optimistic Attachment Upload Bubble */}
            {uploadProgress !== null && (
              <div className="flex flex-col max-w-[85%] ml-auto items-end ec-fade-slide-in">
                <div className="rounded-xl px-3.5 py-2.5 border border-[var(--ec-primary)] bg-blue-50 text-slate-800 space-y-2 min-w-[220px]">
                  {pendingPreviewUrl && (
                    <img
                      src={pendingPreviewUrl}
                      alt="Uploading preview"
                      className="w-full max-h-36 object-cover rounded-lg opacity-80"
                    />
                  )}
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium truncate max-w-[160px]">{uploadingName}</span>
                    <span className="font-mono tabular-nums font-bold text-[var(--ec-primary-text)]">
                      {uploadProgress}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[var(--ec-primary)] transition-all duration-150"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleCancelUpload}
                    className="text-[11px] font-semibold text-red-600 hover:underline"
                  >
                    Cancel Upload
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {error && (
        <div className="px-4 py-2 bg-red-50 border-t border-red-200 text-xs text-red-700">{error}</div>
      )}

      <form onSubmit={handleSendText} className="p-3 border-t border-slate-200 bg-white space-y-2.5">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Type a message or caption..."
            disabled={recordingMode !== 'none'}
            className="flex-1 min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[var(--ec-primary)] focus:outline-none focus:ring-2 focus:ring-[rgba(var(--ec-primary-rgb),0.2)]"
          />
          <button
            type="submit"
            disabled={!text.trim() || sending || recordingMode !== 'none'}
            aria-label="Send message"
            className="min-h-[44px] min-w-[44px] px-4 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 ec-btn-tactile"
          >
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">Send</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {recordingMode === 'none' ? (
            <>
              <label
                className={`min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer ${
                  uploadProgress !== null || sending ? 'opacity-50 pointer-events-none' : ''
                }`}
              >
                <Paperclip className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                <span>Attach Image / File</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,.doc,.docx,.txt,.csv,.xls,.xlsx,.ppt,.pptx"
                  onChange={handleSelectAttachment}
                  className="hidden"
                />
              </label>

              <label
                className={`sm:hidden min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer ${
                  uploadProgress !== null || sending ? 'opacity-50 pointer-events-none' : ''
                }`}
              >
                <Camera className="w-3.5 h-3.5 text-[var(--ec-accent-text)]" />
                <span>Photo</span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleSelectAttachment}
                  className="hidden"
                />
              </label>

              <button
                type="button"
                disabled={sending || uploadProgress !== null}
                onClick={() => startRecording('audio')}
                className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 disabled:opacity-50"
              >
                <Mic className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                <span>Voice</span>
              </button>
              <button
                type="button"
                disabled={sending || uploadProgress !== null}
                onClick={() => startRecording('screen')}
                className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 disabled:opacity-50"
              >
                <Monitor className="w-3.5 h-3.5 text-[var(--ec-accent-text)]" />
                <span>Screen Clip</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={stopRecording}
              className="min-h-[40px] px-4 py-1.5 rounded-lg bg-[var(--ec-accent)] hover:opacity-90 text-[var(--ec-on-accent)] text-xs font-semibold flex items-center gap-1.5"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Stop &amp; Send {recordingMode === 'audio' ? 'Voice Note' : 'Screen Recording'}</span>
            </button>
          )}
          {sending && <span className="text-xs text-slate-500">Uploading media clip...</span>}
        </div>
      </form>

      {/* Zoomable Image Lightbox Modal */}
      {lightboxImage && (
        <div
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 bg-slate-950/90 flex flex-col p-4 ec-backdrop-fade"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex items-center justify-between gap-3 text-white pb-3 border-b border-white/15 shrink-0"
          >
            <p className="text-sm font-semibold truncate">{lightboxImage.name}</p>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                aria-label="Zoom out"
                className="min-h-[36px] min-w-[36px] rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-xs font-mono tabular-nums px-1.5">
                {Math.round(lightboxZoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                aria-label="Zoom in"
                className="min-h-[36px] min-w-[36px] rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setLightboxZoom(1)}
                aria-label="Reset zoom"
                className="min-h-[36px] min-w-[36px] rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
              <a
                href={lightboxImage.downloadUrl}
                download={lightboxImage.name}
                className="min-h-[36px] px-3 rounded-lg bg-[var(--ec-primary)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </a>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                aria-label="Close preview"
                className="min-h-[36px] min-w-[36px] rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            className="flex-1 overflow-auto flex items-center justify-center p-4"
          >
            <img
              src={lightboxImage.src}
              alt={lightboxImage.name}
              style={{ transform: `scale(${lightboxZoom})`, transformOrigin: 'center center' }}
              className="max-w-full max-h-full object-contain rounded transition-transform duration-150"
            />
          </div>
        </div>
      )}
    </div>
  );
};
