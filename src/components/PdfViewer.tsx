import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ZoomIn, ZoomOut, ChevronLeft, ChevronRight, FileText, Download } from 'lucide-react';
import { base64ToUint8Array, fetchFileBase64Cached, getAuthorizedFileUrl } from '../lib/api.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

interface PdfViewerProps {
  fileId: string;
  title?: string;
  secureMode?: boolean;
  allowDownload?: boolean;
}

export const PdfViewer: React.FC<PdfViewerProps> = ({
  fileId,
  title,
  secureMode = false,
  allowDownload = false,
}) => {
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1.25);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);

  useEffect(() => {
    let cancelled = false;
    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    setLoading(true);
    setError(null);
    setCurrentPage(1);

    fetchFileBase64Cached(fileId)
      .then(async (cached) => {
        if (cancelled) return;
        const bytes = base64ToUint8Array(cached.base64Data);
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
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to render PDF');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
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
  }, [fileId]);

  useEffect(() => {
    const doc = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || numPages === 0) return;

    let cancelled = false;
    async function renderPage() {
      if (!doc || !canvas) return;
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
      }
      const page = await doc.getPage(currentPage);
      if (cancelled) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale });
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const task = page.render({ canvasContext: ctx, viewport, canvas });
      renderTaskRef.current = task;
      try {
        await task.promise;
      } catch {
        // cancelled render
      }
    }

    renderPage();
    return () => {
      cancelled = true;
    };
  }, [currentPage, scale, numPages]);

  return (
    <div
      onContextMenu={secureMode ? (e) => e.preventDefault() : undefined}
      className={`flex flex-col bg-slate-100 border border-slate-200 rounded-xl overflow-hidden ${
        secureMode ? 'exam-secure-surface no-print-exam' : ''
      }`}
    >
      {/* Toolbar */}
      <div className="bg-white border-b border-slate-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="w-4 h-4 text-[#0D6EFD] shrink-0" />
          <span className="text-xs sm:text-sm font-semibold text-[#0A3D62] truncate">
            {title || 'PDF Document'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            aria-label="Previous page"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-xs font-mono tabular-nums px-2 text-slate-700">
            {numPages > 0 ? `${currentPage} / ${numPages}` : '—'}
          </span>
          <button
            type="button"
            disabled={currentPage >= numPages}
            onClick={() => setCurrentPage((p) => Math.min(numPages, p + 1))}
            aria-label="Next page"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40"
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          <span className="mx-1 text-slate-300">|</span>

          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.2).toFixed(2))))}
            aria-label="Zoom out"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="text-xs font-mono tabular-nums w-11 text-center text-slate-700">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(2.5, Number((s + 0.2).toFixed(2))))}
            aria-label="Zoom in"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50"
          >
            <ZoomIn className="w-4 h-4" />
          </button>

          {allowDownload && !secureMode && (
            <a
              href={getAuthorizedFileUrl(fileId, true)}
              download
              className="min-h-[36px] px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Download</span>
            </a>
          )}
        </div>
      </div>

      {/* Canvas Viewport */}
      <div className="flex-1 overflow-auto p-4 flex justify-center items-start min-h-[380px] max-h-[75vh]">
        {loading ? (
          <div className="w-full max-w-md h-96 bg-white border border-slate-200 rounded-lg animate-pulse flex items-center justify-center text-sm text-slate-500">
            Rendering PDF document...
          </div>
        ) : error ? (
          <div className="p-6 bg-white border border-red-200 rounded-lg text-sm text-red-700">
            {error}
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            className="bg-white shadow-sm border border-slate-200 rounded select-none"
          />
        )}
      </div>
    </div>
  );
};
