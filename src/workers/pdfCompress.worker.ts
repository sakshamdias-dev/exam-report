import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument } from 'pdf-lib';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

export interface CompressPdfWorkerInput {
  requestId: string;
  pdfBytes: ArrayBuffer;
  dpi: number;
  jpegQuality: number;
}

type WorkerOutMsg =
  | {
      type: 'progress';
      requestId: string;
      currentPage: number;
      totalPages: number;
      percent: number;
      phase: string;
    }
  | {
      type: 'done';
      requestId: string;
      compressedBytes: ArrayBuffer;
      pageCount: number;
    }
  | {
      type: 'error';
      requestId: string;
      message: string;
    };

interface MinimalWorkerScope {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
}

function postOut(msg: WorkerOutMsg, transfer?: Transferable[]) {
  const scope = self as unknown as MinimalWorkerScope;
  if (transfer && transfer.length > 0) {
    scope.postMessage(msg, transfer);
  } else {
    scope.postMessage(msg);
  }
}

self.onmessage = async (event: MessageEvent<CompressPdfWorkerInput>) => {
  const { requestId, pdfBytes, dpi, jpegQuality } = event.data;
  try {
    if (typeof OffscreenCanvas === 'undefined') {
      throw new Error('OffscreenCanvas unavailable in worker');
    }

    postOut({
      type: 'progress',
      requestId,
      currentPage: 0,
      totalPages: 0,
      percent: 4,
      phase: 'Analyzing question paper pages...',
    });

    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(pdfBytes),
      disableAutoFetch: true,
      disableStream: true,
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

      const widthPx = Math.max(1, Math.round(renderViewport.width));
      const heightPx = Math.max(1, Math.round(renderViewport.height));

      const canvas = new OffscreenCanvas(widthPx, heightPx);
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new Error('OffscreenCanvas 2D context unavailable');
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, widthPx, heightPx);

      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        canvasContext: ctx as unknown as CanvasRenderingContext2D,
        viewport: renderViewport,
      }).promise;

      const jpegBlob = await canvas.convertToBlob({
        type: 'image/jpeg',
        quality: jpegQuality,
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

      const pct = Math.min(92, Math.round(8 + (pageIdx / totalPages) * 84));
      postOut({
        type: 'progress',
        requestId,
        currentPage: pageIdx,
        totalPages,
        percent: pct,
        phase: `Optimizing page ${pageIdx} of ${totalPages}...`,
      });
    }

    postOut({
      type: 'progress',
      requestId,
      currentPage: totalPages,
      totalPages,
      percent: 96,
      phase: 'Packaging compressed PDF...',
    });

    const outBytes = await outPdf.save({ useObjectStreams: true });
    const outBuffer = outBytes.buffer.slice(outBytes.byteOffset, outBytes.byteOffset + outBytes.byteLength) as ArrayBuffer;

    postOut(
      {
        type: 'done',
        requestId,
        compressedBytes: outBuffer,
        pageCount: totalPages,
      },
      [outBuffer],
    );
  } catch (err) {
    postOut({
      type: 'error',
      requestId,
      message: err instanceof Error ? err.message : 'PDF worker optimization failed',
    });
  }
};
