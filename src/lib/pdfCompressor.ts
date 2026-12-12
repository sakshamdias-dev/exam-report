import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument } from 'pdf-lib';
import { fileToBase64, uint8ArrayToBase64 } from './api.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

export type PdfCompressionPreset = 'balanced' | 'high_clarity' | 'original';

export interface PdfCompressionProgress {
  currentPage: number;
  totalPages: number;
  percent: number;
  phase: string;
}

export interface PdfCompressionResult {
  preset: PdfCompressionPreset;
  blob: Blob;
  fileName: string;
  base64Data: string;
  originalBytes: number;
  compressedBytes: number;
  savedPercent: number;
  pageCount: number;
  keptOriginal: boolean;
}

const PRESET_SETTINGS: Record<Exclude<PdfCompressionPreset, 'original'>, { dpi: number; jpegQuality: number }> = {
  high_clarity: { dpi: 150, jpegQuality: 0.82 },
  balanced: { dpi: 120, jpegQuality: 0.72 },
};

export function formatBytesReadable(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

async function compressOnMainThread(
  pdfBuffer: ArrayBuffer,
  dpi: number,
  jpegQuality: number,
  onProgress?: (progress: PdfCompressionProgress) => void,
): Promise<{ bytes: Uint8Array; pageCount: number }> {
  onProgress?.({
    currentPage: 0,
    totalPages: 0,
    percent: 4,
    phase: 'Analyzing question paper pages...',
  });

  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBuffer.slice(0)),
  });
  const pdfDoc = await loadingTask.promise;
  const totalPages = pdfDoc.numPages;
  if (totalPages <= 0) {
    throw new Error('PDF has no pages');
  }

  const outPdf = await PDFDocument.create();
  const scale = dpi / 72;

  for (let pageIdx = 1; pageIdx <= totalPages; pageIdx += 1) {
    const page = await pdfDoc.getPage(pageIdx);
    const origViewport = page.getViewport({ scale: 1 });
    const renderViewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(renderViewport.width));
    canvas.height = Math.max(1, Math.round(renderViewport.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable');
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvas,
      canvasContext: ctx,
      viewport: renderViewport,
    }).promise;

    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error(`Failed to encode page ${pageIdx}`));
        },
        'image/jpeg',
        jpegQuality,
      );
    });

    const jpegBytes = await jpegBlob.arrayBuffer();
    const embeddedJpg = await outPdf.embedJpg(jpegBytes);
    const newPage = outPdf.addPage([origViewport.width, origViewport.height]);
    newPage.drawImage(embeddedJpg, {
      x: 0,
      y: 0,
      width: origViewport.width,
      height: origViewport.height,
    });

    // Release memory promptly on large mobile PDFs
    canvas.width = 0;
    canvas.height = 0;

    const pct = Math.min(92, Math.round(8 + (pageIdx / totalPages) * 84));
    onProgress?.({
      currentPage: pageIdx,
      totalPages,
      percent: pct,
      phase: `Optimizing page ${pageIdx} of ${totalPages}...`,
    });

    // Yield back to UI loop every page so progress renders smoothly
    await new Promise((r) => setTimeout(r, 0));
  }

  onProgress?.({
    currentPage: totalPages,
    totalPages,
    percent: 96,
    phase: 'Packaging compressed PDF...',
  });

  const outBytes = await outPdf.save({ useObjectStreams: true });
  return { bytes: outBytes, pageCount: totalPages };
}

async function compressViaWorker(
  pdfBuffer: ArrayBuffer,
  dpi: number,
  jpegQuality: number,
  onProgress?: (progress: PdfCompressionProgress) => void,
): Promise<{ bytes: Uint8Array; pageCount: number }> {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('Web Worker compression unavailable');
  }

  const requestId = `pdf_opt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const transferableBuffer = pdfBuffer.slice(0);

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/pdfCompress.worker.ts', import.meta.url), {
      type: 'module',
    });

    const cleanup = () => {
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    };

    worker.onmessage = (ev: MessageEvent<Record<string, unknown>>) => {
      const msg = ev.data;
      if (!msg || msg.requestId !== requestId) return;

      if (msg.type === 'progress') {
        onProgress?.({
          currentPage: Number(msg.currentPage || 0),
          totalPages: Number(msg.totalPages || 0),
          percent: Number(msg.percent || 0),
          phase: String(msg.phase || 'Optimizing...'),
        });
      } else if (msg.type === 'done') {
        cleanup();
        const buf = msg.compressedBytes as ArrayBuffer;
        resolve({
          bytes: new Uint8Array(buf),
          pageCount: Number(msg.pageCount || 1),
        });
      } else if (msg.type === 'error') {
        cleanup();
        reject(new Error(String(msg.message || 'Worker optimization failed')));
      }
    };

    worker.onerror = (err) => {
      cleanup();
      reject(new Error(err.message || 'Worker crashed during PDF optimization'));
    };

    worker.postMessage(
      {
        requestId,
        pdfBytes: transferableBuffer,
        dpi,
        jpegQuality,
      },
      [transferableBuffer],
    );
  });
}

/**
 * Compresses a Question Paper PDF client-side using the selected preset.
 * Runs in a Web Worker when OffscreenCanvas is available and falls back cleanly
 * to a yielding main-thread canvas pipeline if the browser rejects worker rendering.
 */
export async function compressQuestionPaperPdf(input: {
  file: File;
  preset: PdfCompressionPreset;
  onProgress?: (progress: PdfCompressionProgress) => void;
}): Promise<PdfCompressionResult> {
  const { file, preset, onProgress } = input;
  const originalBytes = file.size;

  if (preset === 'original') {
    onProgress?.({ currentPage: 1, totalPages: 1, percent: 100, phase: 'Using original PDF' });
    const base64Data = await fileToBase64(file);
    return {
      preset: 'original',
      blob: file,
      fileName: file.name,
      base64Data,
      originalBytes,
      compressedBytes: originalBytes,
      savedPercent: 0,
      pageCount: 0,
      keptOriginal: true,
    };
  }

  const settings = PRESET_SETTINGS[preset];
  const rawBuffer = await file.arrayBuffer();

  let compressed: { bytes: Uint8Array; pageCount: number };
  try {
    compressed = await compressViaWorker(rawBuffer, settings.dpi, settings.jpegQuality, onProgress);
  } catch {
    compressed = await compressOnMainThread(rawBuffer, settings.dpi, settings.jpegQuality, onProgress);
  }

  // If compression didn't shrink a compact vector PDF, keep the smaller original file cleanly
  if (compressed.bytes.byteLength >= originalBytes * 0.98) {
    const base64Data = await fileToBase64(file);
    onProgress?.({
      currentPage: compressed.pageCount,
      totalPages: compressed.pageCount,
      percent: 100,
      phase: 'Original PDF is already optimal',
    });
    return {
      preset,
      blob: file,
      fileName: file.name,
      base64Data,
      originalBytes,
      compressedBytes: originalBytes,
      savedPercent: 0,
      pageCount: compressed.pageCount,
      keptOriginal: true,
    };
  }

  const outBlob = new Blob([compressed.bytes as unknown as BlobPart], { type: 'application/pdf' });
  const base64Data = uint8ArrayToBase64(compressed.bytes);
  const compressedBytes = compressed.bytes.byteLength;
  const savedPercent = Math.max(0, Math.round(((originalBytes - compressedBytes) / originalBytes) * 100));

  onProgress?.({
    currentPage: compressed.pageCount,
    totalPages: compressed.pageCount,
    percent: 100,
    phase: `Optimized (${savedPercent}% smaller)`,
  });

  return {
    preset,
    blob: outBlob,
    fileName: file.name,
    base64Data,
    originalBytes,
    compressedBytes,
    savedPercent,
    pageCount: compressed.pageCount,
    keptOriginal: false,
  };
}
