import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  Eraser,
  Pen,
  RotateCcw,
  RotateCw,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  CheckCircle2,
  X,
  ClipboardList,
  Stamp,
  FileSpreadsheet,
  Move,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  apiFetch,
  base64ToUint8Array,
  fetchFileBase64Cached,
  uploadFileWithProgress,
} from '../lib/api.ts';
import { flattenInkedPdfWithMarks } from '../lib/pdfTools.ts';
import { wsClient } from '../lib/wsClient.ts';
import type { Exam, PlacedStamp, StampKind, StampSize, Submission, UserProfile } from '../types.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

interface OnlineExamCheckerProps {
  exam: Exam;
  submission: Submission;
  currentUser?: UserProfile;
  onClose: () => void;
  onSaved: (updated: Submission) => void;
}

type CheckerTool = 'pen' | 'eraser' | 'stamp';

interface PageHistorySnapshot {
  inkDataUrl: string;
  stamps: PlacedStamp[];
}

interface StampPreset {
  kind: StampKind;
  label: string;
  defaultColor: string;
  shortDesc: string;
}

const PEN_COLORS = [
  { name: 'Red', value: '#DC2626' },
  { name: 'Blue', value: '#0D6EFD' },
  { name: 'Green', value: '#16A34A' },
  { name: 'Black', value: '#0F172A' },
];

const STAMP_COLORS = [
  { name: 'Green', value: '#16A34A' },
  { name: 'Red', value: '#DC2626' },
  { name: 'Blue', value: '#0D6EFD' },
  { name: 'Amber', value: '#D97706' },
  { name: 'Black', value: '#0F172A' },
];

const CORE_STAMPS: StampPreset[] = [
  { kind: 'check', label: '✓', defaultColor: '#16A34A', shortDesc: 'Correct' },
  { kind: 'cross', label: '✗', defaultColor: '#DC2626', shortDesc: 'Wrong' },
  { kind: 'half', label: '½', defaultColor: '#D97706', shortDesc: 'Half Credit' },
  { kind: 'question', label: '?', defaultColor: '#0D6EFD', shortDesc: 'Unclear' },
  { kind: 'seen', label: '✓✓ SEEN', defaultColor: '#0D6EFD', shortDesc: 'Reviewed' },
  { kind: 'good', label: '★ GOOD', defaultColor: '#16A34A', shortDesc: 'Excellent' },
  { kind: 'step', label: 'STEP?', defaultColor: '#D97706', shortDesc: 'Missing Step' },
  { kind: 'calc', label: 'CALC', defaultColor: '#DC2626', shortDesc: 'Calculation Error' },
];

const SCORE_STAMPS: StampPreset[] = [
  { kind: 'score_half', label: '+½', defaultColor: '#16A34A', shortDesc: '+0.5 Mark' },
  { kind: 'score_1', label: '+1', defaultColor: '#16A34A', shortDesc: '+1 Mark' },
  { kind: 'score_2', label: '+2', defaultColor: '#16A34A', shortDesc: '+2 Marks' },
  { kind: 'score_5', label: '+5', defaultColor: '#0D6EFD', shortDesc: '+5 Marks' },
  { kind: 'score_0', label: '0', defaultColor: '#DC2626', shortDesc: 'Zero Marks' },
];

export const OnlineExamChecker: React.FC<OnlineExamCheckerProps> = ({
  exam,
  submission,
  currentUser,
  onClose,
  onSaved,
}) => {
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1.2);
  const [tool, setTool] = useState<CheckerTool>('pen');
  const [penColor, setPenColor] = useState('#DC2626');
  const [strokeWidth, setStrokeWidth] = useState(3);
  const [loadingPdf, setLoadingPdf] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState<{ percent: number; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [marksDrawerOpen, setMarksDrawerOpen] = useState(false);
  const [stampDrawerOpen, setStampDrawerOpen] = useState(false);
  const [showReportPreview, setShowReportPreview] = useState(false);
  const [instLogoDataUrl, setInstLogoDataUrl] = useState<string | null>(null);

  // Stamp Tool State
  const [activeStamp, setActiveStamp] = useState<StampPreset>(CORE_STAMPS[0]);
  const [stampSize, setStampSize] = useState<StampSize>('md');
  const [stampColorOverride, setStampColorOverride] = useState<string>('');
  const [customStampInput, setCustomStampInput] = useState<string>('+3');
  const [deleteStampMode, setDeleteStampMode] = useState(false);
  const [pageStamps, setPageStamps] = useState<Record<number, PlacedStamp[]>>({});
  const [draggingStampId, setDraggingStampId] = useState<string | null>(null);

  // Marks & Remarks
  const [questionMarks, setQuestionMarks] = useState<Record<string, number>>(
    submission.question_marks || {},
  );
  const [questionRemarks, setQuestionRemarks] = useState<Record<string, string>>(
    submission.question_remarks || {},
  );
  const [manualTotal, setManualTotal] = useState<string>(
    submission.total_marks !== null && submission.total_marks !== undefined
      ? String(submission.total_marks)
      : '',
  );

  // History counters to update disabled states cleanly
  const [historyTick, setHistoryTick] = useState(0);

  const originalPdfBase64Ref = useRef<string>('');
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasStageRef = useRef<HTMLDivElement | null>(null);
  const pageOverlaysRef = useRef<Record<number, string>>({});
  const pageStampsRef = useRef<Record<number, PlacedStamp[]>>({});
  const undoRef = useRef<Record<number, PageHistorySnapshot[]>>({});
  const redoRef = useRef<Record<number, PageHistorySnapshot[]>>({});
  const isDrawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    pageStampsRef.current = pageStamps;
  }, [pageStamps]);

  // Fetch Institution Logo for Evaluation Report Cover Sheet
  useEffect(() => {
    const logoFileId = currentUser?.institution?.logo_file_id;
    if (!logoFileId) {
      setInstLogoDataUrl(null);
      return;
    }
    let cancelled = false;
    fetchFileBase64Cached(logoFileId)
      .then((file) => {
        if (!cancelled) {
          setInstLogoDataUrl(`data:${file.mimeType || 'image/png'};base64,${file.base64Data}`);
        }
      })
      .catch(() => {
        if (!cancelled) setInstLogoDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser?.institution?.logo_file_id]);

  const matchedSet =
    exam.qp_structure_mode === 'per_set' && exam.question_sets?.length
      ? exam.question_sets.find(
          (s) =>
            (submission.question_set_id && s.id === submission.question_set_id) ||
            (submission.set_label && s.set_label === submission.set_label),
        ) || null
      : null;
  const activeQpStructure =
    matchedSet && matchedSet.qp_structure?.length ? matchedSet.qp_structure : exam.qp_structure || [];
  const activeSetLabel = submission.set_label || matchedSet?.set_label || null;
  const submissionStatusNote = submission.is_late_submission ? 'Late (Approved)' : 'On Time';

  const hasStructure = activeQpStructure.length > 0;
  const computedTotal = hasStructure
    ? activeQpStructure.reduce((sum, part) => sum + Number(questionMarks[part.q] || 0), 0)
    : Number(manualTotal || 0);
  const maxPossibleMarks = activeQpStructure.reduce((sum, part) => sum + Number(part.max_marks || 0), 0);
  const evaluatorName = currentUser?.full_name || exam.examiner_name || 'Assigned Examiner';
  const institutionName =
    currentUser?.institution?.name || exam.institution_name || 'Examination Centre';

  useEffect(() => {
    const targetFileId = submission.answer_sheet_file_id;
    if (!targetFileId) {
      setError('No submitted answer booklet found for this student.');
      setLoadingPdf(false);
      return;
    }

    let cancelled = false;
    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    setLoadingPdf(true);

    fetchFileBase64Cached(targetFileId, true)
      .then(async (file) => {
        if (cancelled) return;
        originalPdfBase64Ref.current = file.base64Data;
        const bytes = base64ToUint8Array(file.base64Data);
        const loadingTask = pdfjsLib.getDocument({ data: bytes });
        activeTask = loadingTask;
        const doc = await loadingTask.promise;
        if (cancelled) {
          await doc.cleanup();
          return;
        }
        pdfDocRef.current = doc;
        setNumPages(doc.numPages);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load answer booklet');
      })
      .finally(() => {
        if (!cancelled) setLoadingPdf(false);
      });

    return () => {
      cancelled = true;
      if (pdfDocRef.current) {
        pdfDocRef.current.cleanup().catch(() => {});
        pdfDocRef.current = null;
      }
      if (activeTask) {
        activeTask.destroy().catch(() => {});
      }
    };
  }, [submission.answer_sheet_file_id]);

  function getCurrentInkDataUrl(): string {
    const ink = inkCanvasRef.current;
    if (!ink || ink.width === 0 || ink.height === 0) {
      return pageOverlaysRef.current[currentPage] || '';
    }
    return ink.toDataURL('image/png');
  }

  function snapshotCurrentPageOverlay(pageNumber: number) {
    const ink = inkCanvasRef.current;
    if (!ink || ink.width === 0 || ink.height === 0) return;
    pageOverlaysRef.current[pageNumber] = ink.toDataURL('image/png');
  }

  const pushHistorySnapshot = useCallback(
    (pageNum = currentPage) => {
      const inkDataUrl = getCurrentInkDataUrl();
      const stampsCopy = (pageStampsRef.current[pageNum] || []).map((s) => ({ ...s }));
      const stack = undoRef.current[pageNum] || [];
      stack.push({ inkDataUrl, stamps: stampsCopy });
      if (stack.length > 30) stack.shift();
      undoRef.current[pageNum] = stack;
      redoRef.current[pageNum] = [];
      setHistoryTick((t) => t + 1);
    },
    [currentPage],
  );

  const applySnapshotToPage = useCallback((pageNum: number, snap: PageHistorySnapshot) => {
    const ink = inkCanvasRef.current;
    if (ink) {
      const ctx = ink.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, ink.width, ink.height);
        if (snap.inkDataUrl) {
          const img = new Image();
          img.onload = () => {
            ctx.clearRect(0, 0, ink.width, ink.height);
            ctx.drawImage(img, 0, 0, ink.width, ink.height);
            pageOverlaysRef.current[pageNum] = snap.inkDataUrl;
          };
          img.src = snap.inkDataUrl;
        } else {
          delete pageOverlaysRef.current[pageNum];
        }
      }
    }
    setPageStamps((prev) => ({
      ...prev,
      [pageNum]: snap.stamps.map((s) => ({ ...s })),
    }));
  }, []);

  const handleUndo = useCallback(() => {
    const stack = undoRef.current[currentPage];
    if (!stack || stack.length === 0) return;

    const currentSnap: PageHistorySnapshot = {
      inkDataUrl: getCurrentInkDataUrl(),
      stamps: (pageStampsRef.current[currentPage] || []).map((s) => ({ ...s })),
    };
    const rStack = redoRef.current[currentPage] || [];
    rStack.push(currentSnap);
    if (rStack.length > 30) rStack.shift();
    redoRef.current[currentPage] = rStack;

    const prevSnap = stack.pop()!;
    applySnapshotToPage(currentPage, prevSnap);
    setHistoryTick((t) => t + 1);
  }, [applySnapshotToPage, currentPage]);

  const handleRedo = useCallback(() => {
    const rStack = redoRef.current[currentPage];
    if (!rStack || rStack.length === 0) return;

    const currentSnap: PageHistorySnapshot = {
      inkDataUrl: getCurrentInkDataUrl(),
      stamps: (pageStampsRef.current[currentPage] || []).map((s) => ({ ...s })),
    };
    const uStack = undoRef.current[currentPage] || [];
    uStack.push(currentSnap);
    undoRef.current[currentPage] = uStack;

    const nextSnap = rStack.pop()!;
    applySnapshotToPage(currentPage, nextSnap);
    setHistoryTick((t) => t + 1);
  }, [applySnapshotToPage, currentPage]);

  // Keyboard shortcuts Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRedo, handleUndo]);

  useEffect(() => {
    const doc = pdfDocRef.current;
    const bg = bgCanvasRef.current;
    const ink = inkCanvasRef.current;
    if (!doc || !bg || !ink || numPages === 0) return;

    let cancelled = false;

    async function renderPageAndRestoreInk() {
      if (!doc || !bg || !ink) return;
      const page = await doc.getPage(currentPage);
      if (cancelled) return;

      const viewport = page.getViewport({ scale });
      const width = Math.floor(viewport.width);
      const height = Math.floor(viewport.height);

      bg.width = width;
      bg.height = height;
      ink.width = width;
      ink.height = height;

      const bgCtx = bg.getContext('2d');
      if (bgCtx) {
        await page.render({ canvasContext: bgCtx, viewport, canvas: bg }).promise;
      }

      const inkCtx = ink.getContext('2d');
      if (inkCtx) {
        inkCtx.clearRect(0, 0, width, height);
        const savedDataUrl = pageOverlaysRef.current[currentPage];
        if (savedDataUrl) {
          const img = new Image();
          img.onload = () => {
            if (!cancelled) {
              inkCtx.drawImage(img, 0, 0, width, height);
            }
          };
          img.src = savedDataUrl;
        }
      }
    }

    renderPageAndRestoreInk();
    return () => {
      cancelled = true;
    };
  }, [currentPage, scale, numPages]);

  function getCanvasCoords(e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const canvas = inkCanvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    if (tool === 'stamp') {
      if (deleteStampMode) return;
      const canvas = inkCanvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const xPct = Math.min(0.96, Math.max(0.04, (e.clientX - rect.left) / rect.width));
      const yPct = Math.min(0.96, Math.max(0.04, (e.clientY - rect.top) / rect.height));
      pushHistorySnapshot(currentPage);

      const newStamp: PlacedStamp = {
        id: `stp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        pageNum: currentPage,
        kind: activeStamp.kind,
        label: activeStamp.label,
        xPct,
        yPct,
        size: stampSize,
        color: stampColorOverride || activeStamp.defaultColor,
      };
      setPageStamps((prev) => ({
        ...prev,
        [currentPage]: [...(prev[currentPage] || []), newStamp],
      }));
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    pushHistorySnapshot(currentPage);
    isDrawingRef.current = true;
    const pt = getCanvasCoords(e);
    lastPointRef.current = pt;

    const ctx = inkCanvasRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, (tool === 'eraser' ? strokeWidth * 3 : strokeWidth) / 2, 0, Math.PI * 2);
    if (tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fill();
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = penColor;
      ctx.fill();
    }
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!isDrawingRef.current || !lastPointRef.current || tool === 'stamp') return;
    const ctx = inkCanvasRef.current?.getContext('2d');
    if (!ctx) return;

    const pt = getCanvasCoords(e);
    const pressureFactor = e.pressure && e.pressure > 0 ? 0.7 + e.pressure * 0.6 : 1;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = strokeWidth * 4;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = penColor;
      ctx.lineWidth = strokeWidth * pressureFactor;
    }
    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    ctx.restore();

    lastPointRef.current = pt;
  }

  function handlePointerUp() {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    lastPointRef.current = null;
    snapshotCurrentPageOverlay(currentPage);
  }

  function handleStampPointerDown(e: React.PointerEvent<HTMLDivElement>, stamp: PlacedStamp) {
    e.stopPropagation();
    if (deleteStampMode) {
      pushHistorySnapshot(currentPage);
      setPageStamps((prev) => ({
        ...prev,
        [currentPage]: (prev[currentPage] || []).filter((s) => s.id !== stamp.id),
      }));
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    pushHistorySnapshot(currentPage);
    setDraggingStampId(stamp.id);
  }

  function handleStampPointerMove(e: React.PointerEvent<HTMLDivElement>, stampId: string) {
    if (draggingStampId !== stampId || !canvasStageRef.current) return;
    const rect = canvasStageRef.current.getBoundingClientRect();
    const xPct = Math.min(0.97, Math.max(0.03, (e.clientX - rect.left) / rect.width));
    const yPct = Math.min(0.97, Math.max(0.03, (e.clientY - rect.top) / rect.height));
    setPageStamps((prev) => ({
      ...prev,
      [currentPage]: (prev[currentPage] || []).map((s) =>
        s.id === stampId ? { ...s, xPct, yPct } : s,
      ),
    }));
  }

  function handleStampPointerUp() {
    if (draggingStampId) setDraggingStampId(null);
  }

  function handleRemoveStamp(stampId: string) {
    pushHistorySnapshot(currentPage);
    setPageStamps((prev) => ({
      ...prev,
      [currentPage]: (prev[currentPage] || []).filter((s) => s.id !== stampId),
    }));
  }

  function handleClearPage() {
    const ink = inkCanvasRef.current;
    if (!ink) return;
    pushHistorySnapshot(currentPage);
    const ctx = ink.getContext('2d');
    ctx?.clearRect(0, 0, ink.width, ink.height);
    delete pageOverlaysRef.current[currentPage];
    setPageStamps((prev) => ({
      ...prev,
      [currentPage]: [],
    }));
  }

  function applyCustomScoreStamp() {
    const val = customStampInput.trim();
    if (!val) return;
    const formatted = /^[0-9.]/.test(val) ? `+${val}` : val;
    setActiveStamp({
      kind: 'custom',
      label: formatted.slice(0, 10),
      defaultColor: '#0D6EFD',
      shortDesc: `Custom (${formatted})`,
    });
    setDeleteStampMode(false);
    setTool('stamp');
  }

  function goToPage(nextPage: number) {
    snapshotCurrentPageOverlay(currentPage);
    setCurrentPage(nextPage);
  }

  const canUndo = useMemo(
    () => (undoRef.current[currentPage]?.length || 0) > 0,
    [currentPage, historyTick],
  );
  const canRedo = useMemo(
    () => (redoRef.current[currentPage]?.length || 0) > 0,
    [currentPage, historyTick],
  );
  const currentStamps = pageStamps[currentPage] || [];

  async function handleFinishAndSave() {
    snapshotCurrentPageOverlay(currentPage);
    setSaving(true);
    setError(null);
    setSaveProgress({ percent: 5, label: 'Flattening stamps & ink...' });
    try {
      const flattened = await flattenInkedPdfWithMarks({
        originalPdfBase64: originalPdfBase64Ref.current,
        pageAnnotations: pageOverlaysRef.current,
        pageStamps: pageStampsRef.current,
        qpStructure: activeQpStructure,
        questionMarks,
        questionRemarks,
        totalMarks: computedTotal,
        studentName: submission.student_name || 'Student',
        candidateId: submission.candidate_id || submission.student_id,
        examCode: exam.exam_code,
        examName: exam.exam_name,
        examDate: exam.exam_date,
        evaluatorName,
        institutionName,
        institutionLogoDataUrl: instLogoDataUrl,
        questionSetLabel: activeSetLabel,
        submissionStatusNote,
        onProgress: (pct, stage) => {
          setSaveProgress({ percent: Math.round(pct * 0.45), label: stage });
        },
      });

      setSaveProgress({ percent: 48, label: 'Uploading Checked Booklet PDF to Drive...' });
      // Override existing checked PDF if re-checking, otherwise upload new
      const fileRes = submission.checked_sheet_file_id
        ? await apiFetch<{ fileId: string }>('/api/files/update', {
            method: 'POST',
            body: JSON.stringify({
              fileId: submission.checked_sheet_file_id,
              base64Data: flattened.base64Data,
              fileName: flattened.fileName,
              mimeType: 'application/pdf',
            }),
          })
        : await uploadFileWithProgress({
            fileName: flattened.fileName,
            mimeType: 'application/pdf',
            base64Data: flattened.base64Data,
            folderPath: `checked/${exam.exam_code}`,
            onProgress: (pct) => {
              setSaveProgress({
                percent: 48 + Math.round(pct * 0.4),
                label: `Uploading Checked Booklet (${pct}%)...`,
              });
            },
          });

      setSaveProgress({ percent: 92, label: 'Recording marks & evaluation status...' });
      const savedSub = await apiFetch<Submission>(`/api/exams/${encodeURIComponent(exam.id)}/evaluate`, {
        method: 'POST',
        body: JSON.stringify({
          student_id: submission.student_id,
          checked_sheet_file_id: fileRes.fileId,
          question_marks: questionMarks,
          question_remarks: questionRemarks,
          total_marks: computedTotal,
        }),
      });

      setSaveProgress({ percent: 100, label: 'Checked PDF saved' });
      wsClient.broadcastFallback({
        type: 'submission:updated',
        targetRoles: ['teacher', 'admin'],
        examId: exam.id,
        studentId: submission.student_id,
        submission: savedSub,
      });
      onSaved(savedSub);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save checked paper');
    } finally {
      setSaving(false);
      window.setTimeout(() => setSaveProgress(null), 600);
    }
  }

  const stampPaletteBody = (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {CORE_STAMPS.map((s) => {
          const selected = tool === 'stamp' && !deleteStampMode && activeStamp.kind === s.kind && activeStamp.label === s.label;
          return (
            <button
              key={`${s.kind}_${s.label}`}
              type="button"
              title={s.shortDesc}
              onClick={() => {
                setTool('stamp');
                setDeleteStampMode(false);
                setActiveStamp(s);
              }}
              className={`min-h-[36px] px-2.5 rounded-lg text-xs font-bold border transition-all ${
                selected
                  ? 'border-[var(--ec-primary)] bg-blue-50 ring-2 ring-[rgba(var(--ec-primary-rgb),0.25)]'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
              style={{ color: stampColorOverride || s.defaultColor }}
            >
              {s.label}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {SCORE_STAMPS.map((s) => {
          const selected = tool === 'stamp' && !deleteStampMode && activeStamp.kind === s.kind && activeStamp.label === s.label;
          return (
            <button
              key={s.kind}
              type="button"
              title={s.shortDesc}
              onClick={() => {
                setTool('stamp');
                setDeleteStampMode(false);
                setActiveStamp(s);
              }}
              className={`min-h-[34px] px-2.5 rounded-lg text-xs font-mono font-bold border transition-all ${
                selected
                  ? 'border-[var(--ec-primary)] bg-blue-50 ring-2 ring-[rgba(var(--ec-primary-rgb),0.25)]'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
              style={{ color: stampColorOverride || s.defaultColor }}
            >
              {s.label}
            </button>
          );
        })}

        {/* Custom numeric stamp input */}
        <div className="flex items-center gap-1 ml-1">
          <input
            type="text"
            value={customStampInput}
            onChange={(e) => setCustomStampInput(e.target.value)}
            placeholder="+3.5"
            aria-label="Custom numeric mark stamp"
            className="w-16 min-h-[34px] rounded-lg border border-slate-300 px-2 text-xs font-mono text-center"
          />
          <button
            type="button"
            onClick={applyCustomScoreStamp}
            className="min-h-[34px] px-2.5 rounded-lg bg-[var(--ec-primary)] text-[var(--ec-on-primary)] text-xs font-semibold"
          >
            Set
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium text-slate-500">Size:</span>
          {(['sm', 'md', 'lg'] as StampSize[]).map((sz) => (
            <button
              key={sz}
              type="button"
              onClick={() => setStampSize(sz)}
              className={`min-h-[30px] px-2 rounded border text-[11px] font-semibold uppercase ${
                stampSize === sz
                  ? 'bg-[var(--ec-secondary)] text-[var(--ec-on-secondary)] border-[var(--ec-secondary)]'
                  : 'border-slate-200 text-slate-600 bg-white'
              }`}
            >
              {sz}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[11px] font-medium text-slate-500 mr-1">Color:</span>
          <button
            type="button"
            onClick={() => setStampColorOverride('')}
            className={`min-h-[28px] px-2 rounded border text-[11px] font-medium ${
              !stampColorOverride ? 'border-slate-800 bg-slate-100' : 'border-slate-200 bg-white text-slate-600'
            }`}
          >
            Auto
          </button>
          {STAMP_COLORS.map((c) => (
            <button
              key={c.value}
              type="button"
              aria-label={`Stamp color ${c.name}`}
              onClick={() => setStampColorOverride(c.value)}
              className={`w-6 h-6 rounded border-2 flex items-center justify-center ${
                stampColorOverride === c.value ? 'border-slate-900 scale-105' : 'border-slate-200'
              }`}
            >
              <span className="w-3.5 h-3.5 rounded-sm" style={{ backgroundColor: c.value }} />
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => {
            setTool('stamp');
            setDeleteStampMode((v) => !v);
          }}
          className={`min-h-[30px] px-2.5 rounded border text-[11px] font-semibold flex items-center gap-1 ${
            deleteStampMode
              ? 'bg-red-600 text-white border-red-600'
              : 'border-slate-200 text-slate-700 bg-white hover:bg-red-50'
          }`}
        >
          <Trash2 className="w-3 h-3" />
          <span>{deleteStampMode ? 'Click Stamp to Delete' : 'Delete Stamp Mode'}</span>
        </button>
      </div>
    </div>
  );

  const marksPanelContent = (
    <div className="space-y-4">
      <div className="flex items-center justify-between border-b border-slate-200 pb-3">
        <div>
          <h3 className="font-display font-bold text-sm text-[var(--ec-secondary-text)]">Marks &amp; Report</h3>
          <p className="text-xs text-slate-500">
            {submission.student_name} · {submission.candidate_id}
            {activeSetLabel ? ` · ${activeSetLabel}` : ''}
            {submission.is_late_submission ? ' · Late Submission' : ''}
          </p>
        </div>
        <div className="text-right">
          <span className="text-xs text-slate-500 block">Total</span>
          <span className="text-lg font-bold font-mono tabular-nums text-[var(--ec-primary-text)]">
            {computedTotal}
            {maxPossibleMarks > 0 ? ` / ${maxPossibleMarks}` : ''}
          </span>
        </div>
      </div>

      {hasStructure ? (
        <div className="space-y-2.5 max-h-[45vh] overflow-y-auto pr-1">
          {activeQpStructure.map((part) => (
            <div key={part.q} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-800">Q{part.q}</p>
                  {part.label && <p className="text-xs text-slate-500 truncate">{part.label}</p>}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <input
                    type="number"
                    min={0}
                    max={part.max_marks}
                    step={0.5}
                    value={questionMarks[part.q] ?? ''}
                    onChange={(e) => {
                      const val =
                        e.target.value === ''
                          ? 0
                          : Math.min(part.max_marks, Math.max(0, Number(e.target.value)));
                      setQuestionMarks((prev) => ({ ...prev, [part.q]: val }));
                    }}
                    className="w-20 min-h-[36px] rounded-md border border-slate-300 px-2 py-1 text-right font-mono tabular-nums text-sm bg-white"
                  />
                  <span className="text-xs font-mono text-slate-500">/ {part.max_marks}</span>
                </div>
              </div>
              <input
                type="text"
                value={questionRemarks[part.q] || ''}
                onChange={(e) =>
                  setQuestionRemarks((prev) => ({ ...prev, [part.q]: e.target.value }))
                }
                placeholder={`Remark for Q${part.q} (optional)`}
                className="w-full min-h-[32px] rounded border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700"
              />
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Total Marks Awarded</label>
            <input
              type="number"
              min={0}
              step={0.5}
              value={manualTotal}
              onChange={(e) => setManualTotal(e.target.value)}
              placeholder="Enter total score"
              className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 font-mono tabular-nums text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Overall Remark</label>
            <textarea
              rows={2}
              value={questionRemarks.__overall || ''}
              onChange={(e) =>
                setQuestionRemarks((prev) => ({ ...prev, __overall: e.target.value }))
              }
              placeholder="Optional evaluation summary remark..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700"
            />
          </div>
        </div>
      )}

      <p className="text-xs text-slate-500">
        Saving prepends the formal Times New Roman evaluation sheet and flattens ink &amp; stamps into the checked PDF.
      </p>

      <div className="space-y-2">
        {saveProgress && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-1">
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-700 tabular-nums">
              <span className="truncate pr-2">{saveProgress.label}</span>
              <span>{saveProgress.percent}%</span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
              <div
                className="h-full bg-[var(--ec-primary)] transition-all duration-150"
                style={{ width: `${saveProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setShowReportPreview(true)}
          className="w-full min-h-[40px] rounded-lg border border-slate-300 hover:bg-slate-50 text-[var(--ec-secondary-text)] font-medium text-xs flex items-center justify-center gap-1.5"
        >
          <FileSpreadsheet className="w-4 h-4" />
          <span>Preview Evaluation Report</span>
        </button>

        <button
          type="button"
          disabled={saving || loadingPdf}
          onClick={handleFinishAndSave}
          className="w-full min-h-[44px] rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60 ec-btn-tactile"
        >
          <CheckCircle2 className="w-4 h-4" />
          <span>{saving ? 'Flattening & Uploading...' : 'Finish & Save Checked PDF'}</span>
        </button>
      </div>
    </div>
  );

  const percentageText =
    maxPossibleMarks > 0 ? `${((computedTotal / maxPossibleMarks) * 100).toFixed(1)}%` : '—';
  const resultStatusText =
    maxPossibleMarks > 0
      ? computedTotal / maxPossibleMarks >= 0.35
        ? 'Passed'
        : 'Below Pass Threshold'
      : 'Evaluated';

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/75 flex flex-col ec-fade-slide-in">
      {/* Top Bar */}
      <header className="bg-[var(--ec-secondary)] text-[var(--ec-on-secondary)] px-4 py-2.5 flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <p className="font-display font-bold text-sm sm:text-base truncate">
            Online Exam Checker · {submission.student_name}
          </p>
          <p className="text-xs opacity-80 truncate">
            {exam.exam_name} ({exam.exam_code})
            {activeSetLabel ? ` · ${activeSetLabel}` : ''}
            {submission.is_late_submission ? ' · Late Submission' : ''}
            {' · '}Evaluator: {evaluatorName}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setMarksDrawerOpen((v) => !v)}
            className="lg:hidden min-h-[40px] px-3 rounded-lg bg-[var(--ec-accent)] text-[var(--ec-on-accent)] text-xs font-semibold flex items-center gap-1.5"
          >
            <ClipboardList className="w-4 h-4" />
            <span>Marks ({computedTotal})</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close checker"
            className="min-h-[40px] min-w-[40px] rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {error && (
        <div className="bg-red-600 text-white px-4 py-2 text-xs font-medium">{error}</div>
      )}

      <div className="flex-1 flex overflow-hidden">
        {/* Left/Center Canvas Area */}
        <div className="flex-1 flex flex-col bg-slate-200 overflow-hidden">
          {/* Pen, Stamps & Page Toolbar */}
          <div className="bg-white border-b border-slate-200 px-3 py-2 space-y-2 shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    setTool('pen');
                    setDeleteStampMode(false);
                  }}
                  className={`min-h-[38px] px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border ${
                    tool === 'pen'
                      ? 'bg-[var(--ec-secondary)] text-[var(--ec-on-secondary)] border-[var(--ec-secondary)]'
                      : 'border-slate-200 text-slate-700'
                  }`}
                >
                  <Pen className="w-3.5 h-3.5" />
                  <span>Pen</span>
                </button>

                {PEN_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    aria-label={`${c.name} pen`}
                    onClick={() => {
                      setTool('pen');
                      setDeleteStampMode(false);
                      setPenColor(c.value);
                    }}
                    className={`w-8 h-8 rounded-lg border-2 flex items-center justify-center ${
                      tool === 'pen' && penColor === c.value
                        ? 'border-[var(--ec-secondary)] scale-105'
                        : 'border-slate-200'
                    }`}
                  >
                    <span className="w-4 h-4 rounded-sm" style={{ backgroundColor: c.value }} />
                  </button>
                ))}

                <button
                  type="button"
                  onClick={() => {
                    setTool('eraser');
                    setDeleteStampMode(false);
                  }}
                  className={`min-h-[38px] px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border ${
                    tool === 'eraser'
                      ? 'bg-[var(--ec-accent)] text-[var(--ec-on-accent)] border-[var(--ec-accent)]'
                      : 'border-slate-200 text-slate-700'
                  }`}
                >
                  <Eraser className="w-3.5 h-3.5" />
                  <span>Eraser</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setTool('stamp');
                    setStampDrawerOpen((open) => (tool === 'stamp' ? !open : true));
                  }}
                  className={`min-h-[38px] px-2.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 border ${
                    tool === 'stamp'
                      ? 'bg-[var(--ec-primary)] text-[var(--ec-on-primary)] border-[var(--ec-primary)]'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Stamp className="w-3.5 h-3.5" />
                  <span>Stamps</span>
                  {stampDrawerOpen ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>

                <select
                  value={strokeWidth}
                  onChange={(e) => setStrokeWidth(Number(e.target.value))}
                  aria-label="Stroke width"
                  className="min-h-[38px] rounded-lg border border-slate-200 px-2 text-xs bg-white"
                >
                  <option value={2}>Fine (2px)</option>
                  <option value={3}>Medium (3px)</option>
                  <option value={6}>Thick (6px)</option>
                </select>

                <button
                  type="button"
                  disabled={!canUndo}
                  onClick={handleUndo}
                  aria-label="Undo"
                  title="Undo (Ctrl+Z)"
                  className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs flex items-center gap-1 disabled:opacity-40"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Undo</span>
                </button>

                <button
                  type="button"
                  disabled={!canRedo}
                  onClick={handleRedo}
                  aria-label="Redo"
                  title="Redo (Ctrl+Shift+Z)"
                  className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs flex items-center gap-1 disabled:opacity-40"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Redo</span>
                </button>

                <button
                  type="button"
                  onClick={handleClearPage}
                  aria-label="Clear page annotations"
                  className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 hover:bg-red-50 text-xs text-red-700 flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Clear</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => goToPage(Math.max(1, currentPage - 1))}
                  className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 flex items-center justify-center disabled:opacity-40"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-xs font-mono tabular-nums px-1.5">
                  {numPages > 0 ? `${currentPage} / ${numPages}` : '—'}
                </span>
                <button
                  type="button"
                  disabled={currentPage >= numPages}
                  onClick={() => goToPage(Math.min(numPages, currentPage + 1))}
                  className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 flex items-center justify-center disabled:opacity-40"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.15).toFixed(2))))}
                  className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 flex items-center justify-center"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setScale((s) => Math.min(2.2, Number((s + 0.15).toFixed(2))))}
                  className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 flex items-center justify-center"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Collapsible Stamp Drawer (compact on mobile, cleanly expandable) */}
            {stampDrawerOpen && (
              <div className="pt-2 border-t border-slate-100 ec-fade-slide-in">{stampPaletteBody}</div>
            )}
          </div>

          {/* Interactive Stacked PDF + Ink Canvas + Placed Stamps Layer */}
          <div className="flex-1 overflow-auto p-4 flex justify-center items-start">
            {loadingPdf ? (
              <div className="p-10 bg-white rounded-xl border border-slate-200 text-sm text-slate-600">
                Decompiling PDF pages for annotation...
              </div>
            ) : (
              <div
                ref={canvasStageRef}
                className="relative inline-block shadow-md border border-slate-300 bg-white select-none"
              >
                <canvas ref={bgCanvasRef} className="block" />
                <canvas
                  ref={inkCanvasRef}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  className={`absolute inset-0 touch-canvas ${
                    tool === 'stamp' ? (deleteStampMode ? 'cursor-not-allowed' : 'cursor-copy') : 'cursor-crosshair'
                  }`}
                />

                {/* Interactive Stamps Overlay */}
                <div className="absolute inset-0 pointer-events-none">
                  {currentStamps.map((stamp) => {
                    const textSizeCls =
                      stamp.size === 'sm'
                        ? 'text-xs px-1.5 py-0.5'
                        : stamp.size === 'lg'
                          ? 'text-lg px-2.5 py-1'
                          : 'text-sm px-2 py-0.5';
                    const isSymbolOnly =
                      stamp.kind === 'check' || stamp.kind === 'cross' || stamp.kind === 'question';
                    return (
                      <div
                        key={stamp.id}
                        onPointerDown={(e) => handleStampPointerDown(e, stamp)}
                        onPointerMove={(e) => handleStampPointerMove(e, stamp.id)}
                        onPointerUp={handleStampPointerUp}
                        onPointerCancel={handleStampPointerUp}
                        style={{
                          left: `${stamp.xPct * 100}%`,
                          top: `${stamp.yPct * 100}%`,
                          color: stamp.color,
                          borderColor: isSymbolOnly ? 'transparent' : stamp.color,
                        }}
                        className={`group pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 font-bold select-none touch-none ${
                          deleteStampMode ? 'cursor-pointer hover:opacity-60' : 'cursor-grab active:cursor-grabbing'
                        } ${
                          isSymbolOnly
                            ? stamp.size === 'sm'
                              ? 'text-xl leading-none'
                              : stamp.size === 'lg'
                                ? 'text-4xl leading-none'
                                : 'text-2xl leading-none'
                            : `${textSizeCls} rounded border-2 bg-white/90 shadow-xs font-mono`
                        }`}
                      >
                        <span className="inline-flex items-center gap-1">
                          <span>{stamp.label}</span>
                          {!deleteStampMode && (
                            <Move className="w-2.5 h-2.5 opacity-0 group-hover:opacity-60 transition-opacity" />
                          )}
                        </span>
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveStamp(stamp.id);
                          }}
                          aria-label="Delete stamp"
                          className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center shadow"
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Desktop Marks Panel */}
        <aside className="hidden lg:block w-84 bg-white border-l border-slate-200 p-5 overflow-y-auto shrink-0">
          {marksPanelContent}
        </aside>
      </div>

      {/* Mobile Marks Drawer */}
      {marksDrawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden bg-slate-900/50 flex items-end ec-backdrop-fade">
          <div className="w-full bg-white rounded-t-2xl p-5 max-h-[85vh] overflow-y-auto ec-modal-pop">
            <div className="flex justify-end mb-2">
              <button
                type="button"
                onClick={() => setMarksDrawerOpen(false)}
                className="min-h-[36px] px-3 rounded-lg border border-slate-200 text-xs font-medium"
              >
                Done
              </button>
            </div>
            {marksPanelContent}
          </div>
        </div>
      )}

      {/* Formal Print-Ready Evaluation Report Preview Modal (Times New Roman) */}
      {showReportPreview && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 flex items-center justify-center p-2 sm:p-6 ec-backdrop-fade">
          <div className="bg-white w-full max-w-4xl max-h-[92vh] rounded-xl border border-slate-300 shadow-2xl flex flex-col overflow-hidden ec-modal-pop">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-2 shrink-0">
              <span className="font-display font-bold text-sm text-[var(--ec-secondary-text)]">
                Formal Evaluation Report Preview (A4 Cover Sheet)
              </span>
              <button
                type="button"
                onClick={() => setShowReportPreview(false)}
                className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold hover:bg-slate-100"
              >
                Close Preview
              </button>
            </div>

            <div className="flex-1 overflow-y-auto bg-slate-100 p-4 sm:p-8">
              <div
                style={{ fontFamily: "'Times New Roman', Times, serif" }}
                className="bg-white text-black mx-auto max-w-[760px] p-6 sm:p-10 border border-slate-400 shadow-sm"
              >
                {/* Header Block */}
                <div className="flex items-center gap-4 pb-3 border-b-2 border-black mb-4">
                  {instLogoDataUrl && (
                    <img
                      src={instLogoDataUrl}
                      alt={institutionName}
                      className="w-12 h-12 object-contain shrink-0"
                    />
                  )}
                  <div>
                    <h1 className="text-xl font-bold tracking-tight uppercase">{institutionName}</h1>
                    <p className="text-xs font-bold tracking-wider text-slate-700 mt-0.5">
                      FORMAL EXAMINATION EVALUATION REPORT
                    </p>
                  </div>
                </div>

                {/* Metadata Grid */}
                <table className="w-full border-collapse text-xs mb-5">
                  <tbody>
                    <tr>
                      <td className="border border-black bg-[#F1F5F9] font-bold px-2.5 py-1.5 w-[20%]">
                        Examination Name
                      </td>
                      <td className="border border-black px-2.5 py-1.5 w-[30%]">{exam.exam_name}</td>
                      <td className="border border-black bg-[#F1F5F9] font-bold px-2.5 py-1.5 w-[20%]">
                        Exam Code / ID
                      </td>
                      <td className="border border-black px-2.5 py-1.5 w-[30%]">{exam.exam_code}</td>
                    </tr>
                    <tr>
                      <td className="border border-black bg-[#F1F5F9] font-bold px-2.5 py-1.5">
                        Candidate Name
                      </td>
                      <td className="border border-black px-2.5 py-1.5">{submission.student_name}</td>
                      <td className="border border-black bg-[#F1F5F9] font-bold px-2.5 py-1.5">
                        Candidate ID
                      </td>
                      <td className="border border-black px-2.5 py-1.5">
                        {submission.candidate_id || submission.student_id}
                      </td>
                    </tr>
                    <tr>
                      <td className="border border-black bg-[#F1F5F9] font-bold px-2.5 py-1.5">
                        Date of Exam
                      </td>
                      <td className="border border-black px-2.5 py-1.5">{exam.exam_date}</td>
                      <td className="border border-black bg-[#F1F5F9] font-bold px-2.5 py-1.5">
                        Evaluator Name
                      </td>
                      <td className="border border-black px-2.5 py-1.5">{evaluatorName}</td>
                    </tr>
                    <tr>
                      <td className="border border-black bg-[#F1F5F9] font-bold px-2.5 py-1.5">
                        Question Paper Set
                      </td>
                      <td className="border border-black px-2.5 py-1.5">{activeSetLabel || 'Standard'}</td>
                      <td className="border border-black bg-[#F1F5F9] font-bold px-2.5 py-1.5">
                        Submission Status
                      </td>
                      <td className="border border-black px-2.5 py-1.5">{submissionStatusNote}</td>
                    </tr>
                  </tbody>
                </table>

                {/* Tabulated Marks Breakdown */}
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#F1F5F9]">
                      <th className="border border-black px-2 py-2 text-center w-14">Q. No.</th>
                      <th className="border border-black px-2.5 py-2 text-left">Section / Question Title</th>
                      <th className="border border-black px-2 py-2 text-center w-20">Max Marks</th>
                      <th className="border border-black px-2 py-2 text-right w-24">Marks Awarded</th>
                      <th className="border border-black px-2.5 py-2 text-left w-48">Remarks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hasStructure ? (
                      activeQpStructure.map((part) => (
                        <tr key={part.q}>
                          <td className="border border-black px-2 py-2 text-center font-bold">
                            {part.q}
                          </td>
                          <td className="border border-black px-2.5 py-2 text-left">
                            {part.label || `Question ${part.q}`}
                          </td>
                          <td className="border border-black px-2 py-2 text-center tabular-nums">
                            {part.max_marks}
                          </td>
                          <td className="border border-black px-2 py-2 text-right font-bold tabular-nums">
                            {questionMarks[part.q] ?? 0}
                          </td>
                          <td className="border border-black px-2.5 py-2 text-left">
                            {questionRemarks[part.q]?.trim() || '—'}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td className="border border-black px-2 py-2 text-center font-bold">1</td>
                        <td className="border border-black px-2.5 py-2 text-left">
                          Overall Booklet Evaluation
                        </td>
                        <td className="border border-black px-2 py-2 text-center">—</td>
                        <td className="border border-black px-2 py-2 text-right font-bold tabular-nums">
                          {computedTotal}
                        </td>
                        <td className="border border-black px-2.5 py-2 text-left">
                          {questionRemarks.__overall?.trim() || 'Evaluated online.'}
                        </td>
                      </tr>
                    )}

                    {/* Summary Footer Row */}
                    <tr className="bg-[#F1F5F9] font-bold">
                      <td colSpan={2} className="border border-black px-2.5 py-2 text-left">
                        TOTAL MARKS AWARDED / TOTAL MAX MARKS
                      </td>
                      <td className="border border-black px-2 py-2 text-center tabular-nums">
                        {maxPossibleMarks > 0 ? maxPossibleMarks : '—'}
                      </td>
                      <td className="border border-black px-2 py-2 text-right tabular-nums">
                        {computedTotal}
                      </td>
                      <td className="border border-black px-2.5 py-2 text-left">
                        {percentageText} · {resultStatusText}
                      </td>
                    </tr>
                    <tr>
                      <td colSpan={2} className="border border-black px-2.5 py-1.5 font-bold">
                        Status / Result: {resultStatusText} ({percentageText})
                      </td>
                      <td colSpan={3} className="border border-black px-2.5 py-1.5">
                        Checked Timestamp: {new Date().toLocaleString()}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
