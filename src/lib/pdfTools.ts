import { jsPDF } from 'jspdf';
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import type {
  CbtMatchPair,
  CbtOptionItem,
  CbtReviewPayload,
  PlacedStamp,
  QPQuestionPart,
} from '../types.ts';
import { base64ToUint8Array, fetchFileBase64Cached, fileToBase64, uint8ArrayToBase64 } from './api.ts';
import {
  extractStyledPdfBlocks,
  extractTextAndMathSegmentsForPdf,
  rasterizeTexToPngForPdf,
  type PdfRgbTuple,
  type RasterizedMathPng,
  type StyledPdfSegment,
} from './mathRender.ts';

export interface CompressedImagePage {
  id: string;
  name: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface CompressedChatImage {
  blob: Blob;
  base64Data: string;
  mimeType: string;
  fileName: string;
  width: number;
  height: number;
}

/**
 * Client-side image compression for Doubts chat attachments.
 * Preserves animated GIFs directly (within size guard), compresses JPG/PNG/WEBP cleanly.
 */
export async function compressChatImage(file: File, maxDimension = 1400): Promise<CompressedChatImage> {
  if (file.type === 'image/gif') {
    const base64Data = await fileToBase64(file);
    return {
      blob: file,
      base64Data,
      mimeType: 'image/gif',
      fileName: file.name,
      width: 0,
      height: 0,
    };
  }

  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Unable to load image ${file.name}`));
      el.src = bitmapUrl;
    });

    const natW = img.naturalWidth || 800;
    const natH = img.naturalHeight || 600;
    const scale = Math.min(1, maxDimension / Math.max(natW, natH));
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');

    if (file.type === 'image/png' || file.type === 'image/webp') {
      ctx.clearRect(0, 0, targetW, targetH);
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outMime = file.type === 'image/png' ? 'image/webp' : 'image/jpeg';
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error('Failed to encode compressed image'));
        },
        outMime,
        0.82,
      );
    });

    // If browser couldn't encode WebP and fell back or blew up size, encode JPEG cleanly
    const finalMime = blob.type || outMime;
    const ext = finalMime === 'image/webp' ? 'webp' : 'jpg';
    const baseName = file.name.replace(/\.[^.]+$/, '');
    const base64Data = await fileToBase64(blob);

    return {
      blob,
      base64Data,
      mimeType: finalMime,
      fileName: `${baseName}.${ext}`,
      width: targetW,
      height: targetH,
    };
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

/**
 * Client-side image compression and normalization to Portrait orientation.
 */
export async function compressAndNormalizePhoto(file: File, maxDimension = 1600): Promise<CompressedImagePage> {
  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Unable to load image ${file.name}`));
      el.src = bitmapUrl;
    });

    const isLandscape = img.naturalWidth > img.naturalHeight;
    const rawW = isLandscape ? img.naturalHeight : img.naturalWidth;
    const rawH = isLandscape ? img.naturalWidth : img.naturalHeight;

    const scale = Math.min(1, maxDimension / Math.max(rawW, rawH));
    const targetW = Math.round(rawW * scale);
    const targetH = Math.round(rawH * scale);

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);

    if (isLandscape) {
      // Rotate 90deg clockwise to normalize to Portrait
      ctx.save();
      ctx.translate(targetW / 2, targetH / 2);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(img, -targetH / 2, -targetW / 2, targetH, targetW);
      ctx.restore();
    } else {
      ctx.drawImage(img, 0, 0, targetW, targetH);
    }

    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    return {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: file.name,
      dataUrl,
      width: targetW,
      height: targetH,
    };
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

async function normalizeLogoForPdf(dataUrl: string): Promise<string | null> {
  if (typeof document === 'undefined') return null;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid logo'));
      el.src = dataUrl;
    });
    const maxSide = 128;
    const ratio = Math.min(maxSide / (img.naturalWidth || maxSide), maxSide / (img.naturalHeight || maxSide), 1);
    const w = Math.max(16, Math.round((img.naturalWidth || maxSide) * ratio));
    const h = Math.max(16, Math.round((img.naturalHeight || maxSide) * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function hexToRgbTupleNums(hex?: string | null): [number, number, number] {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return [10, 61, 98];
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  // Ensure readable dark color on white PDF paper
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  if (lum > 0.65) return [10, 61, 98];
  return [r, g, b];
}

function hexToPdfRgb(hex?: string | null) {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return rgb(0.86, 0.15, 0.15);
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return rgb(r, g, b);
}

/**
 * Standard Type-1 fonts in pdf-lib (TimesRoman, Helvetica) only encode WinAnsi.
 * Convert common Unicode symbols (checkmarks, fractions, smart punctuation) cleanly to WinAnsi-safe text.
 */
export function toWinAnsiSafe(text: string): string {
  return String(text ?? '')
    .replace(/\u2713\u2713/g, 'SEEN')
    .replace(/[\u2713\u2714]/g, 'OK')
    .replace(/[\u2717\u2718]/g, 'X')
    .replace(/\u00BD/g, '1/2')
    .replace(/\u2605/g, '*')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/[\u2022\u00B7]/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ');
}

function wrapTextToWidth(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const safe = toWinAnsiSafe(text).trim();
  if (!safe) return ['—'.replace('—', '-')];
  const words = safe.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
        current = word;
      } else {
        // Hard-break unusually long unspaced tokens
        let chunk = '';
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      }
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : ['-'];
}

function drawCheckPath(page: PDFPage, cx: number, cy: number, s: number, color: ReturnType<typeof rgb>, thickness: number) {
  page.drawLine({
    start: { x: cx - 10 * s, y: cy + 1 * s },
    end: { x: cx - 3 * s, y: cy - 8 * s },
    thickness,
    color,
  });
  page.drawLine({
    start: { x: cx - 3 * s, y: cy - 8 * s },
    end: { x: cx + 11 * s, y: cy + 9 * s },
    thickness,
    color,
  });
}

function drawVectorStampOnPdfPage(
  page: PDFPage,
  stamp: PlacedStamp,
  fontBold: PDFFont,
): void {
  const { width, height } = page.getSize();
  const cx = stamp.xPct * width;
  const cy = (1 - stamp.yPct) * height;
  const scale = stamp.size === 'sm' ? 0.78 : stamp.size === 'lg' ? 1.32 : 1.0;
  const color = hexToPdfRgb(stamp.color);
  const thickness = 2.4 * scale;

  if (stamp.kind === 'check') {
    drawCheckPath(page, cx, cy, scale, color, thickness);
    return;
  }

  if (stamp.kind === 'seen') {
    drawCheckPath(page, cx - 5 * scale, cy + 2 * scale, scale * 0.8, color, thickness * 0.85);
    drawCheckPath(page, cx + 3 * scale, cy + 2 * scale, scale * 0.8, color, thickness * 0.85);
    const label = 'SEEN';
    const fs = 7.5 * scale;
    const tw = fontBold.widthOfTextAtSize(label, fs);
    page.drawText(label, {
      x: cx - tw / 2,
      y: cy - 12 * scale,
      size: fs,
      font: fontBold,
      color,
    });
    return;
  }

  if (stamp.kind === 'cross') {
    const r = 9 * scale;
    page.drawLine({
      start: { x: cx - r, y: cy - r },
      end: { x: cx + r, y: cy + r },
      thickness,
      color,
    });
    page.drawLine({
      start: { x: cx - r, y: cy + r },
      end: { x: cx + r, y: cy - r },
      thickness,
      color,
    });
    return;
  }

  if (stamp.kind === 'good') {
    // Draw a crisp vector double-ring stamp + GOOD text
    const w = 44 * scale;
    const h = 18 * scale;
    page.drawRectangle({
      x: cx - w / 2,
      y: cy - h / 2,
      width: w,
      height: h,
      borderColor: color,
      borderWidth: 1.4 * scale,
      color: rgb(1, 1, 1),
      opacity: 0.9,
    });
    const label = 'GOOD *';
    const fs = 9 * scale;
    const tw = fontBold.widthOfTextAtSize(label, fs);
    page.drawText(label, {
      x: cx - tw / 2,
      y: cy - fs * 0.34,
      size: fs,
      font: fontBold,
      color,
    });
    return;
  }

  if (stamp.kind === 'question') {
    const radius = 11 * scale;
    page.drawCircle({
      x: cx,
      y: cy,
      size: radius,
      borderColor: color,
      borderWidth: 1.5 * scale,
      color: rgb(1, 1, 1),
      opacity: 0.9,
    });
    const fs = 13 * scale;
    const tw = fontBold.widthOfTextAtSize('?', fs);
    page.drawText('?', {
      x: cx - tw / 2,
      y: cy - fs * 0.35,
      size: fs,
      font: fontBold,
      color,
    });
    return;
  }

  // Badge stamps: half, step, calc, +1/2, +1, +2, +5, 0, custom numeric
  const displayLabel = toWinAnsiSafe(stamp.label).trim() || 'MARK';
  const fs = 10.5 * scale;
  const tw = fontBold.widthOfTextAtSize(displayLabel, fs);
  const padX = 7 * scale;
  const w = Math.max(24 * scale, tw + padX * 2);
  const h = 18 * scale;

  page.drawRectangle({
    x: cx - w / 2,
    y: cy - h / 2,
    width: w,
    height: h,
    borderColor: color,
    borderWidth: 1.4 * scale,
    color: rgb(1, 1, 1),
    opacity: 0.92,
  });
  page.drawText(displayLabel, {
    x: cx - tw / 2,
    y: cy - fs * 0.35,
    size: fs,
    font: fontBold,
    color,
  });
}

/**
 * Generates an A4 Portrait (210mm x 297mm) Answer Booklet PDF with stamped institution & candidate header/footer.
 */
export async function generateStampedA4AnswerPdf(input: {
  pages: CompressedImagePage[];
  candidateId: string;
  studentName: string;
  examCode: string;
  examName: string;
  examDate: string;
  institutionName?: string | null;
  institutionLogoDataUrl?: string | null;
  institutionColorHex?: string | null;
  questionSetLabel?: string | null;
  onProgress?: (percent: number, stage: string) => void;
}): Promise<{ base64Data: string; blob: Blob; fileName: string }> {
  input.onProgress?.(4, 'Preparing A4 Answer Booklet...');
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const normalizedLogo = input.institutionLogoDataUrl
    ? await normalizeLogoForPdf(input.institutionLogoDataUrl)
    : null;
  const [brandR, brandG, brandB] = hexToRgbTupleNums(input.institutionColorHex);
  const hasInst = Boolean(input.institutionName?.trim());
  const setSuffix = input.questionSetLabel?.trim() ? ` · SET: ${input.questionSetLabel.trim()}` : '';

  const totalPages = input.pages.length;
  const pageWidth = 210;
  const pageHeight = 297;
  const marginX = 10;
  const headerH = hasInst || normalizedLogo ? 21 : 16;
  const footerH = 12;
  const usableW = pageWidth - marginX * 2;
  const usableH = pageHeight - headerH - footerH - 4;

  for (let i = 0; i < totalPages; i += 1) {
    input.onProgress?.(
      Math.min(88, Math.round(10 + ((i + 1) / Math.max(1, totalPages)) * 78)),
      `Stamping page ${i + 1} of ${totalPages}...`,
    );
    if (i > 0) doc.addPage('a4', 'portrait');
    const page = input.pages[i];

    // White A4 backdrop
    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, pageWidth, pageHeight, 'F');

    // Header Stamp
    const dividerY = headerH - 3;
    doc.setDrawColor(215, 222, 232);
    doc.line(marginX, dividerY, pageWidth - marginX, dividerY);

    let textStartX = marginX;
    if (normalizedLogo) {
      try {
        doc.addImage(normalizedLogo, 'PNG', marginX, 4.5, 10, 10, undefined, 'FAST');
        textStartX = marginX + 12.5;
      } catch {
        textStartX = marginX;
      }
    }

    if (hasInst || normalizedLogo) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(brandR, brandG, brandB);
      doc.text(input.institutionName?.trim() || 'Examination Centre', textStartX, 9);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(51, 65, 85);
      doc.text(`CANDIDATE: ${input.candidateId} (${input.studentName})`, textStartX, 14);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(`EXAM: ${input.examCode}${setSuffix} · ${input.examDate}`, pageWidth - marginX, 14, { align: 'right' });
    } else {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(10, 61, 98);
      doc.text(`CANDIDATE: ${input.candidateId} (${input.studentName})`, marginX, 9.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(`EXAM: ${input.examCode}${setSuffix} · ${input.examDate}`, pageWidth - marginX, 9.5, { align: 'right' });
    }

    // Uniform scaling inside A4 printable frame
    const ratio = Math.min(usableW / page.width, usableH / page.height);
    const drawW = page.width * ratio;
    const drawH = page.height * ratio;
    const drawX = marginX + (usableW - drawW) / 2;
    const drawY = headerH + (usableH - drawH) / 2;

    doc.addImage(page.dataUrl, 'JPEG', drawX, drawY, drawW, drawH, undefined, 'FAST');

    // Footer Stamp
    doc.setDrawColor(215, 222, 232);
    doc.line(marginX, pageHeight - 10, pageWidth - marginX, pageHeight - 10);
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(`${input.examName}`, marginX, pageHeight - 5.5);
    doc.setFont('helvetica', 'bold');
    doc.text(`Page ${i + 1} of ${totalPages}`, pageWidth - marginX, pageHeight - 5.5, { align: 'right' });
    await new Promise((r) => setTimeout(r, 0));
  }

  input.onProgress?.(94, 'Packaging A4 Answer PDF...');
  const arrayBuf = doc.output('arraybuffer');
  const bytes = new Uint8Array(arrayBuf);
  const base64Data = uint8ArrayToBase64(bytes);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const fileName = `${input.examCode}_${input.candidateId}_AnswerBooklet.pdf`.replace(/[^a-zA-Z0-9_.-]/g, '_');
  input.onProgress?.(100, 'Answer Booklet PDF ready');

  return { base64Data, blob, fileName };
}

/**
 * Generates a clean, formal, print-ready A4 Evaluation Report cover sheet in Times New Roman
 * prepended to the flattened checked Answer Booklet PDF (including ink PNGs and vector stamps).
 */
export async function flattenInkedPdfWithMarks(input: {
  originalPdfBase64: string;
  pageAnnotations: Record<number, string>; // 1-indexed page number -> PNG dataUrl
  pageStamps?: Record<number, PlacedStamp[]>; // 1-indexed page number -> vector stamps
  qpStructure: QPQuestionPart[];
  questionMarks: Record<string, number>;
  questionRemarks?: Record<string, string>;
  totalMarks: number;
  studentName: string;
  candidateId: string;
  examCode: string;
  examName: string;
  examDate?: string;
  evaluatorName?: string;
  institutionName?: string | null;
  institutionLogoDataUrl?: string | null;
  questionSetLabel?: string | null;
  submissionStatusNote?: string | null;
  onProgress?: (percent: number, stage: string) => void;
}): Promise<{ base64Data: string; fileName: string }> {
  input.onProgress?.(8, 'Loading original answer booklet...');
  const originalBytes = base64ToUint8Array(input.originalPdfBase64);
  const srcPdf = await PDFDocument.load(originalBytes);
  const outPdf = await PDFDocument.create();

  const timesRegular = await outPdf.embedFont(StandardFonts.TimesRoman);
  const timesBold = await outPdf.embedFont(StandardFonts.TimesRomanBold);
  const helveticaBold = await outPdf.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4 pt
  const pageHeight = 841.89;
  const marginX = 42;
  const contentWidth = pageWidth - marginX * 2; // ~511.28 pt
  const borderColor = rgb(0.12, 0.14, 0.18);
  const headerFill = rgb(0.945, 0.96, 0.976); // Subtle light-gray shading
  const textDark = rgb(0.08, 0.09, 0.11);
  const textMuted = rgb(0.32, 0.36, 0.42);
  const checkedTimestamp = new Date().toLocaleString();

  // 1. Build Prepended Formal Tabulated Evaluation Report (Times New Roman)
  let reportPage = outPdf.addPage([pageWidth, pageHeight]);
  let cursorY = pageHeight - 44;

  const normalizedLogo = input.institutionLogoDataUrl
    ? await normalizeLogoForPdf(input.institutionLogoDataUrl)
    : null;

  let logoDrawnHeight = 0;
  if (normalizedLogo) {
    try {
      const comma = normalizedLogo.indexOf(',');
      const logoBytes = base64ToUint8Array(comma >= 0 ? normalizedLogo.slice(comma + 1) : normalizedLogo);
      const logoImg = await outPdf.embedPng(logoBytes);
      const logoDim = 36;
      reportPage.drawImage(logoImg, {
        x: marginX,
        y: cursorY - logoDim + 10,
        width: logoDim,
        height: logoDim,
      });
      logoDrawnHeight = logoDim;
    } catch {
      logoDrawnHeight = 0;
    }
  }

  const instTitle = toWinAnsiSafe(input.institutionName?.trim() || 'Examination Centre');
  const titleX = logoDrawnHeight > 0 ? marginX + 46 : marginX;
  reportPage.drawText(instTitle, {
    x: titleX,
    y: cursorY,
    size: 16,
    font: timesBold,
    color: textDark,
  });
  reportPage.drawText('FORMAL EXAMINATION EVALUATION REPORT', {
    x: titleX,
    y: cursorY - 17,
    size: 11,
    font: timesBold,
    color: textMuted,
  });

  cursorY -= Math.max(logoDrawnHeight, 26) + 12;
  reportPage.drawLine({
    start: { x: marginX, y: cursorY },
    end: { x: pageWidth - marginX, y: cursorY },
    thickness: 1.2,
    color: borderColor,
  });
  cursorY -= 16;

  // Header Metadata Block (2-column bordered table)
  const metaRows: Array<[string, string, string, string]> = [
    ['Examination Name', toWinAnsiSafe(input.examName), 'Exam Code / ID', toWinAnsiSafe(input.examCode)],
    [
      'Candidate Name',
      toWinAnsiSafe(input.studentName),
      'Candidate ID',
      toWinAnsiSafe(input.candidateId),
    ],
    [
      'Date of Exam',
      toWinAnsiSafe(input.examDate || '-'),
      'Evaluator Name',
      toWinAnsiSafe(input.evaluatorName || 'Assigned Examiner'),
    ],
    [
      'Question Paper Set',
      toWinAnsiSafe(input.questionSetLabel?.trim() || 'Standard'),
      'Submission Status',
      toWinAnsiSafe(input.submissionStatusNote?.trim() || 'On Time'),
    ],
  ];

  const halfW = contentWidth / 2;
  const labelW = 92;
  const valW = halfW - labelW;
  const metaRowH = 22;

  for (const [l1, v1, l2, v2] of metaRows) {
    // Left half
    reportPage.drawRectangle({
      x: marginX,
      y: cursorY - metaRowH,
      width: labelW,
      height: metaRowH,
      color: headerFill,
      borderColor,
      borderWidth: 0.75,
    });
    reportPage.drawRectangle({
      x: marginX + labelW,
      y: cursorY - metaRowH,
      width: valW,
      height: metaRowH,
      borderColor,
      borderWidth: 0.75,
    });
    // Right half
    reportPage.drawRectangle({
      x: marginX + halfW,
      y: cursorY - metaRowH,
      width: labelW,
      height: metaRowH,
      color: headerFill,
      borderColor,
      borderWidth: 0.75,
    });
    reportPage.drawRectangle({
      x: marginX + halfW + labelW,
      y: cursorY - metaRowH,
      width: valW,
      height: metaRowH,
      borderColor,
      borderWidth: 0.75,
    });

    const textY = cursorY - 14.5;
    reportPage.drawText(l1, { x: marginX + 6, y: textY, size: 9, font: timesBold, color: textDark });
    reportPage.drawText(wrapTextToWidth(v1, timesRegular, 9, valW - 10)[0], {
      x: marginX + labelW + 6,
      y: textY,
      size: 9,
      font: timesRegular,
      color: textDark,
    });
    reportPage.drawText(l2, { x: marginX + halfW + 6, y: textY, size: 9, font: timesBold, color: textDark });
    reportPage.drawText(wrapTextToWidth(v2, timesRegular, 9, valW - 10)[0], {
      x: marginX + halfW + labelW + 6,
      y: textY,
      size: 9,
      font: timesRegular,
      color: textDark,
    });

    cursorY -= metaRowH;
  }

  cursorY -= 20;

  // Marks Table Setup
  const colWidths = [46, 155, 62, 74, contentWidth - (46 + 155 + 62 + 74)]; // Sum = contentWidth (~174.28 for Remarks)
  const colHeaders = ['Q. No.', 'Section / Question Title', 'Max Marks', 'Marks Awarded', 'Remarks'];

  const drawMarksTableHeader = (pg: PDFPage, topY: number): number => {
    const hdrH = 24;
    let cx = marginX;
    for (let c = 0; c < colHeaders.length; c += 1) {
      const w = colWidths[c];
      pg.drawRectangle({
        x: cx,
        y: topY - hdrH,
        width: w,
        height: hdrH,
        color: headerFill,
        borderColor,
        borderWidth: 0.75,
      });
      const label = colHeaders[c];
      const fs = 9.5;
      const isCenter = c === 0 || c === 2 || c === 3;
      const textWidth = timesBold.widthOfTextAtSize(label, fs);
      const tx = isCenter ? cx + (w - textWidth) / 2 : cx + 6;
      pg.drawText(label, {
        x: tx,
        y: topY - 15.5,
        size: fs,
        font: timesBold,
        color: textDark,
      });
      cx += w;
    }
    return topY - hdrH;
  };

  cursorY = drawMarksTableHeader(reportPage, cursorY);

  const remarksMap = input.questionRemarks || {};
  const rows =
    input.qpStructure.length > 0
      ? input.qpStructure.map((part) => ({
          qNo: toWinAnsiSafe(part.q),
          title: toWinAnsiSafe(part.label || `Question ${part.q}`),
          maxMarks: Number(part.max_marks || 0),
          awarded: Number(input.questionMarks[part.q] ?? 0),
          remark: toWinAnsiSafe(remarksMap[part.q] || '-'),
        }))
      : [
          {
            qNo: '1',
            title: 'Overall Booklet Evaluation',
            maxMarks: 0,
            awarded: Number(input.totalMarks || 0),
            remark: toWinAnsiSafe(remarksMap.__overall || 'Evaluated online.'),
          },
        ];

  const lineHeight = 12;
  const rowFontSize = 9.5;

  for (const row of rows) {
    const titleLines = wrapTextToWidth(row.title, timesRegular, rowFontSize, colWidths[1] - 12);
    const remarkLines = wrapTextToWidth(row.remark, timesRegular, rowFontSize, colWidths[4] - 12);
    const numLines = Math.max(titleLines.length, remarkLines.length, 1);
    const rowH = Math.max(22, numLines * lineHeight + 10);

    if (cursorY - rowH < 120) {
      reportPage = outPdf.addPage([pageWidth, pageHeight]);
      cursorY = pageHeight - 48;
      reportPage.drawText(`${instTitle} - Evaluation Report (Continued)`, {
        x: marginX,
        y: cursorY,
        size: 11,
        font: timesBold,
        color: textDark,
      });
      cursorY -= 18;
      cursorY = drawMarksTableHeader(reportPage, cursorY);
    }

    let cx = marginX;
    for (const w of colWidths) {
      reportPage.drawRectangle({
        x: cx,
        y: cursorY - rowH,
        width: w,
        height: rowH,
        borderColor,
        borderWidth: 0.75,
      });
      cx += w;
    }

    // Col 0: Q. No. (centered)
    const qW = timesBold.widthOfTextAtSize(row.qNo, rowFontSize);
    reportPage.drawText(row.qNo, {
      x: marginX + (colWidths[0] - qW) / 2,
      y: cursorY - 14.5,
      size: rowFontSize,
      font: timesBold,
      color: textDark,
    });

    // Col 1: Title (left-aligned wrapped)
    titleLines.forEach((line, idx) => {
      reportPage.drawText(line, {
        x: marginX + colWidths[0] + 6,
        y: cursorY - 14.5 - idx * lineHeight,
        size: rowFontSize,
        font: timesRegular,
        color: textDark,
      });
    });

    // Col 2: Max Marks (centered)
    const maxText = row.maxMarks > 0 ? String(row.maxMarks) : '-';
    const maxW = timesRegular.widthOfTextAtSize(maxText, rowFontSize);
    reportPage.drawText(maxText, {
      x: marginX + colWidths[0] + colWidths[1] + (colWidths[2] - maxW) / 2,
      y: cursorY - 14.5,
      size: rowFontSize,
      font: timesRegular,
      color: textDark,
    });

    // Col 3: Marks Awarded (right-aligned inside cell)
    const awardText = String(row.awarded);
    const awardW = timesBold.widthOfTextAtSize(awardText, rowFontSize);
    reportPage.drawText(awardText, {
      x: marginX + colWidths[0] + colWidths[1] + colWidths[2] + colWidths[3] - awardW - 12,
      y: cursorY - 14.5,
      size: rowFontSize,
      font: timesBold,
      color: textDark,
    });

    // Col 4: Remarks (left-aligned wrapped)
    remarkLines.forEach((line, idx) => {
      reportPage.drawText(line, {
        x: marginX + colWidths[0] + colWidths[1] + colWidths[2] + colWidths[3] + 6,
        y: cursorY - 14.5 - idx * lineHeight,
        size: rowFontSize,
        font: timesRegular,
        color: textDark,
      });
    });

    cursorY -= rowH;
  }

  // Summary Footer Row
  const maxTotal = input.qpStructure.reduce((acc, q) => acc + Number(q.max_marks || 0), 0);
  const pct = maxTotal > 0 ? ((input.totalMarks / maxTotal) * 100).toFixed(1) : null;
  const resultStatus =
    maxTotal > 0 ? (input.totalMarks / maxTotal >= 0.35 ? 'Passed' : 'Below Pass Threshold') : 'Evaluated';

  if (cursorY - 56 < 60) {
    reportPage = outPdf.addPage([pageWidth, pageHeight]);
    cursorY = pageHeight - 60;
  }

  const summaryRowH = 26;
  const mergedLeftW = colWidths[0] + colWidths[1];
  reportPage.drawRectangle({
    x: marginX,
    y: cursorY - summaryRowH,
    width: mergedLeftW,
    height: summaryRowH,
    color: headerFill,
    borderColor,
    borderWidth: 0.9,
  });
  reportPage.drawRectangle({
    x: marginX + mergedLeftW,
    y: cursorY - summaryRowH,
    width: colWidths[2],
    height: summaryRowH,
    color: headerFill,
    borderColor,
    borderWidth: 0.9,
  });
  reportPage.drawRectangle({
    x: marginX + mergedLeftW + colWidths[2],
    y: cursorY - summaryRowH,
    width: colWidths[3],
    height: summaryRowH,
    color: headerFill,
    borderColor,
    borderWidth: 0.9,
  });
  reportPage.drawRectangle({
    x: marginX + mergedLeftW + colWidths[2] + colWidths[3],
    y: cursorY - summaryRowH,
    width: colWidths[4],
    height: summaryRowH,
    color: headerFill,
    borderColor,
    borderWidth: 0.9,
  });

  reportPage.drawText('TOTAL MARKS AWARDED / MAX MARKS', {
    x: marginX + 6,
    y: cursorY - 16.5,
    size: 9.5,
    font: timesBold,
    color: textDark,
  });
  const totalMaxStr = maxTotal > 0 ? String(maxTotal) : '-';
  const totalMaxW = timesBold.widthOfTextAtSize(totalMaxStr, 10);
  reportPage.drawText(totalMaxStr, {
    x: marginX + mergedLeftW + (colWidths[2] - totalMaxW) / 2,
    y: cursorY - 16.5,
    size: 10,
    font: timesBold,
    color: textDark,
  });
  const totalAwardStr = String(input.totalMarks);
  const totalAwardW = timesBold.widthOfTextAtSize(totalAwardStr, 10.5);
  reportPage.drawText(totalAwardStr, {
    x: marginX + mergedLeftW + colWidths[2] + colWidths[3] - totalAwardW - 12,
    y: cursorY - 16.5,
    size: 10.5,
    font: timesBold,
    color: textDark,
  });
  const summaryRightText = pct ? `${pct}% | ${resultStatus}` : resultStatus;
  reportPage.drawText(toWinAnsiSafe(summaryRightText), {
    x: marginX + mergedLeftW + colWidths[2] + colWidths[3] + 6,
    y: cursorY - 16.5,
    size: 9.5,
    font: timesBold,
    color: textDark,
  });

  cursorY -= summaryRowH;

  // Footer details row inside formal block
  const footerMetaH = 22;
  const footerHalf = contentWidth / 2;
  reportPage.drawRectangle({
    x: marginX,
    y: cursorY - footerMetaH,
    width: footerHalf,
    height: footerMetaH,
    borderColor,
    borderWidth: 0.75,
  });
  reportPage.drawRectangle({
    x: marginX + footerHalf,
    y: cursorY - footerMetaH,
    width: footerHalf,
    height: footerMetaH,
    borderColor,
    borderWidth: 0.75,
  });
  reportPage.drawText(
    toWinAnsiSafe(`Result Status: ${resultStatus}${pct ? ` (${pct}%)` : ''}`),
    {
      x: marginX + 6,
      y: cursorY - 14.5,
      size: 9,
      font: timesBold,
      color: textDark,
    },
  );
  reportPage.drawText(toWinAnsiSafe(`Checked Timestamp: ${checkedTimestamp}`), {
    x: marginX + footerHalf + 6,
    y: cursorY - 14.5,
    size: 9,
    font: timesRegular,
    color: textMuted,
  });

  // 2. Copy all original submitted answer booklet pages cleanly and apply ink + crisp vector stamps
  input.onProgress?.(22, 'Generating evaluation cover sheet...');
  const copiedPages = await outPdf.copyPages(srcPdf, srcPdf.getPageIndices());
  for (let i = 0; i < copiedPages.length; i += 1) {
    input.onProgress?.(
      Math.min(92, Math.round(25 + ((i + 1) / Math.max(1, copiedPages.length)) * 67)),
      `Flattening ink & stamps on page ${i + 1} of ${copiedPages.length}...`,
    );
    const pageNum = i + 1;
    const page = copiedPages[i];
    outPdf.addPage(page);

    const overlayDataUrl = input.pageAnnotations[pageNum];
    if (overlayDataUrl) {
      const comma = overlayDataUrl.indexOf(',');
      const pngBase64 = comma >= 0 ? overlayDataUrl.slice(comma + 1) : overlayDataUrl;
      const pngBytes = base64ToUint8Array(pngBase64);
      const pngImage = await outPdf.embedPng(pngBytes);
      const { width, height } = page.getSize();
      page.drawImage(pngImage, {
        x: 0,
        y: 0,
        width,
        height,
      });
    }

    const stamps = input.pageStamps?.[pageNum] || [];
    for (const stamp of stamps) {
      drawVectorStampOnPdfPage(page, stamp, helveticaBold);
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  input.onProgress?.(96, 'Finalizing checked booklet PDF...');
  const outBytes = await outPdf.save();
  const base64Data = uint8ArrayToBase64(outBytes);
  const fileName = `${input.examCode}_${input.candidateId}_Checked.pdf`.replace(/[^a-zA-Z0-9_.-]/g, '_');
  input.onProgress?.(100, 'Checked PDF generated');
  return { base64Data, fileName };
}

function formatDurationClock(sec?: number | null): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec <= 0) return '';
  const total = Math.round(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatDriveLinkForCbt(fileId?: string | null, fallbackUrl?: string | null): string {
  if (fileId && !fileId.startsWith('http')) {
    return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
  }
  return fallbackUrl || '#';
}

function getOptionLabelMap(options: CbtOptionItem[]): Map<string, string> {
  const map = new Map<string, string>();
  options.forEach((opt, idx) => {
    const letter = String.fromCharCode(65 + idx);
    const plain = extractTextAndMathSegmentsForPdf(opt.html)
      .map((seg) => (seg.kind === 'text' ? seg.text : `(${seg.tex})`))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    map.set(opt.id, `${letter}. ${plain || opt.id}`);
  });
  return map;
}

interface PreloadedPdfImage {
  dataUrl: string;
  fmt: 'PNG' | 'JPEG' | 'WEBP';
  naturalW: number;
  naturalH: number;
}

async function preloadDriveImageForPdf(fileId: string): Promise<PreloadedPdfImage | null> {
  try {
    const cached = await fetchFileBase64Cached(fileId);
    const mime = cached.mimeType || 'image/png';
    const dataUrl = `data:${mime};base64,${cached.base64Data}`;
    const dims = await new Promise<{ w: number; h: number }>((resolve) => {
      const im = new Image();
      im.onload = () => resolve({ w: im.naturalWidth || 400, h: im.naturalHeight || 240 });
      im.onerror = () => resolve({ w: 400, h: 240 });
      im.src = dataUrl;
    });
    const fmt: 'PNG' | 'JPEG' | 'WEBP' = mime.includes('png')
      ? 'PNG'
      : mime.includes('webp')
        ? 'WEBP'
        : 'JPEG';
    return { dataUrl, fmt, naturalW: dims.w, naturalH: dims.h };
  } catch {
    return null;
  }
}

function getFittedImageSize(
  img: PreloadedPdfImage,
  maxW: number,
  maxH: number,
): { w: number; h: number } {
  const ratio = Math.min(maxW / img.naturalW, maxH / img.naturalH);
  return {
    w: Math.max(4, img.naturalW * ratio),
    h: Math.max(4, img.naturalH * ratio),
  };
}

function getQuestionEvaluationStatus(
  item: CbtReviewPayload['items'][number],
): { label: string; color: PdfRgbTuple; bg: PdfRgbTuple } {
  const q = item.question;
  const resp = item.response;
  const maxM = Number(item.section.marks_per_question || 0);
  const awarded = Number(item.effective_marks || 0);

  if (resp?.needs_manual_review) {
    return { label: 'Needs Review', color: [180, 83, 9], bg: [254, 243, 199] };
  }

  const rj = resp?.response_json || {};
  const attempted =
    q.question_type === 'mcq_single'
      ? Boolean(rj.option_id)
      : q.question_type === 'mcq_multi'
        ? (rj.option_ids?.length || 0) > 0
        : q.question_type === 'true_false'
          ? rj.boolean_val === true || rj.boolean_val === false
          : q.question_type === 'match'
            ? Object.values(rj.match_map || {}).some((v) => Boolean(v))
            : q.question_type === 'fill_blank'
              ? Boolean(rj.blank_text && rj.blank_text.trim())
              : Boolean(
                  (resp?.answer_html && resp.answer_html.replace(/<[^>]+>/g, '').trim()) ||
                    resp?.audio_file_id ||
                    resp?.screen_rec_file_id,
                );

  if (!attempted && awarded === 0) {
    return { label: 'Unattempted', color: [71, 85, 105], bg: [241, 245, 249] };
  }
  if (maxM > 0 && awarded >= maxM - 0.001) {
    return { label: 'Correct', color: [4, 120, 87], bg: [209, 250, 229] };
  }
  if (awarded > 0) {
    return { label: 'Partial Credit', color: [180, 83, 9], bg: [254, 243, 199] };
  }
  return { label: 'Incorrect', color: [185, 28, 28], bg: [254, 226, 226] };
}

/**
 * Generates a high-fidelity CBT Evaluated Q&A PDF Booklet:
 * - Preloads Institution Logo, Question Images, and Option Images from Google Drive
 * - Preserves TipTap rich-text formatting (colors, highlights, sizes, alignments, line spacing, lists, tables)
 *   and rasterized MathJax equations
 * - Renders Header Banner, Candidate Metadata, Section-Wise Marks Breakdown Table,
 *   and non-splitting Comparison Cards with Student vs. Correct Answer, Model Answer, Remarks & clickable Drive links
 */
export async function generateCbtEvaluatedQaPdf(input: {
  review: CbtReviewPayload;
  evaluatorName?: string;
  institutionName?: string | null;
  institutionLogoDataUrl?: string | null;
  onProgress?: (percent: number, stage: string) => void;
}): Promise<{ base64Data: string; fileName: string }> {
  input.onProgress?.(6, 'Preloading attachments & formulas...');
  const { review } = input;
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
  const marginX = 13;
  const contentWidth = pageWidth - marginX * 2; // 184mm
  const topMargin = 14;
  const bottomLimit = pageHeight - 15;

  // --- 1. Preload all Drive images & warm MathJax cache ---
  const normalizedLogo = input.institutionLogoDataUrl
    ? await normalizeLogoForPdf(input.institutionLogoDataUrl)
    : null;

  const imageFileIds = new Set<string>();
  for (const item of review.items) {
    const q = item.question;
    if (q.media_type === 'image' && q.media_file_id) {
      imageFileIds.add(q.media_file_id);
    }
    if (q.question_type === 'mcq_single' || q.question_type === 'mcq_multi') {
      for (const opt of q.options_json as CbtOptionItem[]) {
        if (opt.image_file_id) imageFileIds.add(opt.image_file_id);
      }
    }
  }

  const imageCache = new Map<string, PreloadedPdfImage | null>();
  const idList = Array.from(imageFileIds);
  for (let i = 0; i < idList.length; i += 4) {
    const batch = idList.slice(i, i + 4);
    const loaded = await Promise.all(
      batch.map(async (fid) => [fid, await preloadDriveImageForPdf(fid)] as const),
    );
    for (const [fid, img] of loaded) {
      imageCache.set(fid, img);
    }
  }

  const mathCache = new Map<string, RasterizedMathPng | null>();
  const getMathPng = async (tex: string, display: boolean): Promise<RasterizedMathPng | null> => {
    const key = `${display ? 'D' : 'I'}:${tex}`;
    if (mathCache.has(key)) return mathCache.get(key) || null;
    const png = await rasterizeTexToPngForPdf(tex, display);
    mathCache.set(key, png);
    return png;
  };

  // --- 2. Styled Rich-HTML Flow Engine (supports dryRun height measurement & exact rendering) ---
  interface FlowToken {
    kind: 'word' | 'space' | 'newline' | 'math';
    text?: string;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    sub?: boolean;
    sup?: boolean;
    color?: PdfRgbTuple;
    bgColor?: PdfRgbTuple;
    fontSizePt: number;
    widthMm: number;
    tex?: string;
    display?: boolean;
    png?: RasterizedMathPng | null;
    drawW?: number;
    drawH?: number;
  }

  const renderStyledHtml = async (
    rawHtml: string | null | undefined,
    startX: number,
    startY: number,
    maxWidth: number,
    options?: {
      baseFontPt?: number;
      defaultColor?: PdfRgbTuple;
      forceBold?: boolean;
      dryRun?: boolean;
      allowPageBreak?: boolean;
    },
  ): Promise<{ endY: number }> => {
    const baseFontPt = options?.baseFontPt ?? 9.2;
    const defaultColor: PdfRgbTuple = options?.defaultColor ?? [17, 24, 39];
    const dryRun = Boolean(options?.dryRun);
    const allowPageBreak = options?.allowPageBreak !== false;

    const blocks = extractStyledPdfBlocks(rawHtml, baseFontPt);
    if (blocks.length === 0) return { endY: startY };

    let curY = startY;

    const checkPageBreak = (neededMm: number) => {
      if (!dryRun && allowPageBreak && curY + neededMm > bottomLimit) {
        doc.addPage();
        curY = topMargin + 2;
      }
    };

    const setTokenFont = (tok: Pick<FlowToken, 'bold' | 'italic' | 'fontSizePt' | 'sub' | 'sup'>) => {
      const style = tok.bold && tok.italic ? 'bolditalic' : tok.bold ? 'bold' : tok.italic ? 'italic' : 'normal';
      const sz = tok.sub || tok.sup ? Math.max(6, tok.fontSizePt * 0.72) : tok.fontSizePt;
      doc.setFont('times', style);
      doc.setFontSize(sz);
      return sz;
    };

    const layoutSegmentList = async (
      segments: StyledPdfSegment[],
      boxX: number,
      availW: number,
      align: 'left' | 'center' | 'right' | 'justify',
      lineHeightFactor: number,
      blockBasePt: number,
      prefixText?: string,
      localDryRun = false,
    ) => {
      const tokens: FlowToken[] = [];
      if (prefixText) {
        const safeP = toWinAnsiSafe(`${prefixText} `);
        doc.setFont('times', 'bold');
        doc.setFontSize(blockBasePt);
        tokens.push({
          kind: 'word',
          text: safeP,
          bold: true,
          color: defaultColor,
          fontSizePt: blockBasePt,
          widthMm: doc.getTextWidth(safeP),
        });
      }

      for (const seg of segments) {
        if (seg.kind === 'math') {
          const png = await getMathPng(seg.tex, seg.display);
          if (png) {
            const maxImgW = Math.max(12, availW - 2);
            const scale = png.widthMm > maxImgW ? maxImgW / png.widthMm : 1;
            const drawW = png.widthMm * scale;
            const drawH = png.heightMm * scale;
            tokens.push({
              kind: 'math',
              tex: seg.tex,
              display: seg.display,
              png,
              fontSizePt: blockBasePt,
              widthMm: drawW,
              drawW,
              drawH,
            });
          } else {
            const fallback = toWinAnsiSafe(seg.display ? `$$${seg.tex}$$` : `$${seg.tex}$`);
            doc.setFont('times', 'italic');
            doc.setFontSize(blockBasePt);
            tokens.push({
              kind: 'word',
              text: fallback,
              italic: true,
              color: defaultColor,
              fontSizePt: blockBasePt,
              widthMm: doc.getTextWidth(fallback),
            });
          }
          continue;
        }

        const sz = seg.fontSizePt || blockBasePt;
        const isBold = Boolean(seg.bold || options?.forceBold);
        const parts = seg.text.split(/(\n|\s+)/);
        for (const p of parts) {
          if (!p) continue;
          if (p === '\n') {
            tokens.push({ kind: 'newline', fontSizePt: sz, widthMm: 0 });
            continue;
          }
          const safe = toWinAnsiSafe(p);
          setTokenFont({ bold: isBold, italic: seg.italic, fontSizePt: sz, sub: seg.sub, sup: seg.sup });
          const w = doc.getTextWidth(safe);
          if (/^\s+$/.test(safe)) {
            tokens.push({
              kind: 'space',
              text: ' ',
              bold: isBold,
              italic: seg.italic,
              underline: seg.underline,
              color: seg.color || defaultColor,
              bgColor: seg.bgColor,
              fontSizePt: sz,
              widthMm: doc.getTextWidth(' '),
            });
          } else {
            tokens.push({
              kind: 'word',
              text: safe,
              bold: isBold,
              italic: seg.italic,
              underline: seg.underline,
              sub: seg.sub,
              sup: seg.sup,
              color: seg.color || defaultColor,
              bgColor: seg.bgColor,
              fontSizePt: sz,
              widthMm: w,
            });
          }
        }
      }

      // Build wrapped lines
      interface WrappedLine {
        tokens: FlowToken[];
        widthMm: number;
        maxFontPt: number;
        maxImgH: number;
        displayCenter: boolean;
      }
      const lines: WrappedLine[] = [];
      let curLine: FlowToken[] = [];
      let curLineW = 0;

      const pushCurLine = (displayCenter = false) => {
        while (curLine.length > 0 && curLine[curLine.length - 1].kind === 'space') {
          const popped = curLine.pop()!;
          curLineW -= popped.widthMm;
        }
        if (curLine.length === 0) return;
        let maxFontPt = blockBasePt;
        let maxImgH = 0;
        for (const t of curLine) {
          if (t.fontSizePt > maxFontPt) maxFontPt = t.fontSizePt;
          if (t.kind === 'math' && t.drawH && t.drawH > maxImgH) maxImgH = t.drawH;
        }
        lines.push({
          tokens: curLine,
          widthMm: curLineW,
          maxFontPt,
          maxImgH,
          displayCenter,
        });
        curLine = [];
        curLineW = 0;
      };

      for (const tok of tokens) {
        if (tok.kind === 'newline') {
          pushCurLine(false);
          continue;
        }
        if (tok.kind === 'math' && tok.display) {
          pushCurLine(false);
          curLine = [tok];
          curLineW = tok.widthMm;
          pushCurLine(true);
          continue;
        }
        if (curLine.length === 0 && tok.kind === 'space') continue;
        if (curLine.length > 0 && curLineW + tok.widthMm > availW && tok.kind !== 'space') {
          pushCurLine(false);
        }
        if (curLine.length === 0 && tok.kind === 'space') continue;
        curLine.push(tok);
        curLineW += tok.widthMm;
      }
      pushCurLine(false);

      for (let li = 0; li < lines.length; li += 1) {
        const line = lines[li];
        const baseStep = Math.max(3.6, line.maxFontPt * 0.37 * lineHeightFactor);
        const lineHeightMm = Math.max(baseStep, line.maxImgH > 0 ? line.maxImgH + 1.4 : baseStep);
        checkPageBreak(lineHeightMm + 1);

        const baselineY = curY + Math.max(line.maxFontPt * 0.34, line.maxImgH * 0.72);
        let cursorX = boxX;
        if (line.displayCenter || align === 'center') {
          cursorX = boxX + Math.max(0, (availW - line.widthMm) / 2);
        } else if (align === 'right') {
          cursorX = boxX + Math.max(0, availW - line.widthMm);
        }

        const extraSpacePerGap =
          align === 'justify' && li < lines.length - 1
            ? (() => {
                const spaceCount = line.tokens.filter((t) => t.kind === 'space').length;
                if (spaceCount === 0 || availW <= line.widthMm) return 0;
                return Math.min(2.5, (availW - line.widthMm) / spaceCount);
              })()
            : 0;

        if (!dryRun && !localDryRun) {
          for (const t of line.tokens) {
            if (t.kind === 'math' && t.png && t.drawW && t.drawH) {
              const imgY = t.display
                ? curY + 0.6
                : baselineY - Math.min(t.drawH * 0.76, t.drawH);
              doc.addImage(t.png.dataUrl, 'PNG', cursorX, imgY, t.drawW, t.drawH, undefined, 'FAST');
              cursorX += t.drawW + 0.8;
            } else if (t.kind === 'space') {
              if (t.bgColor) {
                doc.setFillColor(t.bgColor[0], t.bgColor[1], t.bgColor[2]);
                doc.rect(cursorX, baselineY - t.fontSizePt * 0.28, t.widthMm + extraSpacePerGap, t.fontSizePt * 0.38, 'F');
              }
              cursorX += t.widthMm + extraSpacePerGap;
            } else if (t.kind === 'word' && t.text) {
              const drawPt = setTokenFont(t);
              const wordY = t.sup ? baselineY - drawPt * 0.18 : t.sub ? baselineY + drawPt * 0.12 : baselineY;
              if (t.bgColor) {
                doc.setFillColor(t.bgColor[0], t.bgColor[1], t.bgColor[2]);
                doc.rect(cursorX, wordY - drawPt * 0.3, t.widthMm, drawPt * 0.4, 'F');
              }
              const rgbColor = t.color || defaultColor;
              doc.setTextColor(rgbColor[0], rgbColor[1], rgbColor[2]);
              doc.text(t.text, cursorX, wordY);
              if (t.underline) {
                doc.setDrawColor(rgbColor[0], rgbColor[1], rgbColor[2]);
                doc.setLineWidth(0.2);
                doc.line(cursorX, wordY + 0.5, cursorX + t.widthMm, wordY + 0.5);
              }
              cursorX += t.widthMm;
            }
          }
        }
        curY += lineHeightMm;
      }
    };

    for (const block of blocks) {
      if (block.kind === 'table' && block.tableRows && block.tableRows.length > 0) {
        const colCount = Math.max(...block.tableRows.map((r) => r.length), 1);
        const colW = maxWidth / colCount;
        const cellFontPt = Math.max(8, baseFontPt - 0.6);
        for (let ri = 0; ri < block.tableRows.length; ri += 1) {
          const row = block.tableRows[ri];
          const rowOrigY = curY;
          let tallestY = rowOrigY + 5.8;

          // Exact dry-run pass across all cells in row to compute tallest cell
          for (let ci = 0; ci < colCount; ci += 1) {
            curY = rowOrigY + 1.2;
            await layoutSegmentList(
              row[ci] || [],
              startX + ci * colW + 1.5,
              Math.max(12, colW - 3),
              'left',
              1.22,
              cellFontPt,
              undefined,
              true,
            );
            if (curY + 1.2 > tallestY) tallestY = curY + 1.2;
          }

          const rowH = Math.max(6.2, tallestY - rowOrigY);
          curY = rowOrigY;
          checkPageBreak(rowH + 1);
          const drawRowY = curY;

          if (!dryRun) {
            for (let ci = 0; ci < colCount; ci += 1) {
              doc.setDrawColor(203, 213, 225);
              doc.setFillColor(ri === 0 ? 241 : 255, ri === 0 ? 245 : 255, ri === 0 ? 249 : 255);
              doc.rect(startX + ci * colW, drawRowY, colW, rowH, 'FD');
            }
          }
          for (let ci = 0; ci < colCount; ci += 1) {
            curY = drawRowY + 1.2;
            await layoutSegmentList(
              row[ci] || [],
              startX + ci * colW + 1.5,
              Math.max(12, colW - 3),
              'left',
              1.22,
              cellFontPt,
            );
          }
          curY = drawRowY + rowH;
        }
        curY += 1.5;
        continue;
      }

      const indentX = block.kind === 'list_item' ? 3.5 : 0;
      await layoutSegmentList(
        block.segments,
        startX + indentX,
        Math.max(20, maxWidth - indentX),
        block.align,
        block.lineHeightFactor,
        block.fontSizePt || baseFontPt,
        block.listMarker,
      );
      curY += block.kind === 'heading' ? 1.4 : 0.8;
    }

    return { endY: curY };
  };

  let cursorY = topMargin;
  const ensureSpace = (neededMm: number) => {
    if (cursorY + neededMm > bottomLimit) {
      doc.addPage();
      cursorY = topMargin;
    }
  };

  // --- 3. Header Banner & Candidate Metadata ---
  const pct =
    review.total_possible_marks > 0
      ? ((review.total_awarded_marks / review.total_possible_marks) * 100).toFixed(1)
      : '0.0';
  const candidateId = review.student.candidate_or_staff_id || review.student.id;
  const evaluator = input.evaluatorName || review.submission.evaluator_name || 'Assigned Examiner';

  doc.setFillColor(15, 23, 42);
  doc.rect(marginX, cursorY, contentWidth, 20, 'F');

  let headerTextX = marginX + 4;
  if (normalizedLogo) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.rect(marginX + 3, cursorY + 3, 14, 14, 'F');
      doc.addImage(normalizedLogo, 'PNG', marginX + 3.5, cursorY + 3.5, 13, 13, undefined, 'FAST');
      headerTextX = marginX + 20;
    } catch {
      headerTextX = marginX + 4;
    }
  }

  doc.setFont('times', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(255, 255, 255);
  doc.text(
    toWinAnsiSafe(input.institutionName?.trim() || 'Examination Centre'),
    headerTextX,
    cursorY + 7.5,
  );

  doc.setFont('times', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(226, 232, 240);
  doc.text(
    toWinAnsiSafe(`${review.exam.exam_name} (${review.exam.exam_code})  |  Evaluated Q&A Report`),
    headerTextX,
    cursorY + 13.5,
  );

  // Score badge on right of banner
  doc.setFillColor(255, 255, 255);
  doc.rect(pageWidth - marginX - 43, cursorY + 2.5, 40, 15, 'F');
  doc.setFont('times', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(
    toWinAnsiSafe(`${review.total_awarded_marks} / ${review.total_possible_marks}`),
    pageWidth - marginX - 23,
    cursorY + 9,
    { align: 'center' },
  );
  doc.setFont('times', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(`${pct}% Score`, pageWidth - marginX - 23, cursorY + 14.2, { align: 'center' });

  cursorY += 22.5;

  // Candidate Metadata Grid
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.rect(marginX, cursorY, contentWidth, 18.5, 'FD');

  doc.setFont('times', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(toWinAnsiSafe(`Candidate: ${review.student.full_name}`), marginX + 3, cursorY + 5);
  doc.text(toWinAnsiSafe(`Candidate ID: ${candidateId}`), marginX + contentWidth / 2 + 2, cursorY + 5);

  doc.setFont('times', 'normal');
  doc.setFontSize(8.6);
  doc.setTextColor(51, 65, 85);
  const metaLeft2 = [
    review.student.class_name ? `Class: ${review.student.class_name}` : null,
    review.exam.subject_name ? `Subject: ${review.exam.subject_name}` : null,
    `Date: ${review.exam.exam_date}`,
  ]
    .filter(Boolean)
    .join('   |   ');
  doc.text(toWinAnsiSafe(metaLeft2), marginX + 3, cursorY + 10.5);
  doc.text(toWinAnsiSafe(`Evaluator: ${evaluator}`), marginX + contentWidth / 2 + 2, cursorY + 10.5);

  doc.setFontSize(8.2);
  doc.setTextColor(71, 85, 105);
  doc.text(
    toWinAnsiSafe(
      `Attempt Status: ${review.submission.status === 'submitted' ? 'Submitted' : review.submission.status}${
        review.submission.is_late_submission ? ' (Late Override)' : ''
      }   |   Generated: ${new Date().toLocaleString()}`,
    ),
    marginX + 3,
    cursorY + 15.8,
  );
  cursorY += 23;

  // --- 4. Section-Wise Marks Breakdown Table ---
  const sectionAgg = new Map<
    string,
    { title: string; count: number; maxMarks: number; awarded: number }
  >();
  for (const item of review.items) {
    const existing = sectionAgg.get(item.section.id) || {
      title: item.section.section_title,
      count: 0,
      maxMarks: 0,
      awarded: 0,
    };
    existing.count += 1;
    existing.maxMarks += Number(item.section.marks_per_question || 0);
    existing.awarded += Number(item.effective_marks || 0);
    sectionAgg.set(item.section.id, existing);
  }
  const sectionRows = Array.from(sectionAgg.values());
  if (sectionRows.length > 0) {
    ensureSpace(14 + sectionRows.length * 6.5);
    doc.setFont('times', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Section-Wise Marks Breakdown', marginX, cursorY);
    cursorY += 2.5;

    const cols = [84, 24, 26, 26, 24];
    const headers = ['Section', 'Questions', 'Max Marks', 'Obtained', 'Accuracy'];
    doc.setFillColor(238, 242, 248);
    doc.setDrawColor(195, 204, 218);
    let colX = marginX;
    for (let c = 0; c < cols.length; c += 1) {
      doc.rect(colX, cursorY, cols[c], 6.5, 'FD');
      doc.setFont('times', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(30, 41, 59);
      doc.text(headers[c], c === 0 ? colX + 2.5 : colX + cols[c] / 2, cursorY + 4.4, {
        align: c === 0 ? 'left' : 'center',
      });
      colX += cols[c];
    }
    cursorY += 6.5;

    for (const sRow of sectionRows) {
      ensureSpace(7);
      colX = marginX;
      const sPct = sRow.maxMarks > 0 ? `${((sRow.awarded / sRow.maxMarks) * 100).toFixed(0)}%` : '—';
      const vals = [
        toWinAnsiSafe(sRow.title),
        String(sRow.count),
        String(Math.round(sRow.maxMarks * 100) / 100),
        String(Math.round(sRow.awarded * 100) / 100),
        sPct,
      ];
      for (let c = 0; c < cols.length; c += 1) {
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(215, 222, 232);
        doc.rect(colX, cursorY, cols[c], 6.2, 'FD');
        doc.setFont('times', c === 3 ? 'bold' : 'normal');
        doc.setFontSize(8.3);
        doc.setTextColor(17, 24, 39);
        doc.text(vals[c], c === 0 ? colX + 2.5 : colX + cols[c] / 2, cursorY + 4.2, {
          align: c === 0 ? 'left' : 'center',
        });
        colX += cols[c];
      }
      cursorY += 6.2;
    }

    // Total Row
    colX = marginX;
    const totVals = [
      'TOTAL',
      String(review.items.length),
      String(review.total_possible_marks),
      String(review.total_awarded_marks),
      `${pct}%`,
    ];
    for (let c = 0; c < cols.length; c += 1) {
      doc.setFillColor(244, 247, 251);
      doc.setDrawColor(195, 204, 218);
      doc.rect(colX, cursorY, cols[c], 6.5, 'FD');
      doc.setFont('times', 'bold');
      doc.setFontSize(8.4);
      doc.setTextColor(15, 23, 42);
      doc.text(totVals[c], c === 0 ? colX + 2.5 : colX + cols[c] / 2, cursorY + 4.4, {
        align: c === 0 ? 'left' : 'center',
      });
      colX += cols[c];
    }
    cursorY += 10.5;
  }

  // --- 5. Per-Question Comparison Cards (Never split cards that fit on 1 page) ---
  const renderOrMeasureQuestionCard = async (
    idx: number,
    startY: number,
    dryRun: boolean,
  ): Promise<number> => {
    const item = review.items[idx];
    const q = item.question;
    const resp = item.response;
    const rj = resp?.response_json || {};
    const status = getQuestionEvaluationStatus(item);
    const padX = marginX + 3;
    const innerW = contentWidth - 6;

    let y = startY;
    const stepPageIfSplitting = (needed: number) => {
      if (!dryRun && y + needed > bottomLimit) {
        doc.addPage();
        y = topMargin;
      }
    };

    // Card header strip
    if (!dryRun) {
      doc.setFillColor(238, 242, 248);
      doc.setDrawColor(195, 204, 218);
      doc.rect(marginX, y, contentWidth, 7.5, 'FD');

      doc.setFont('times', 'bold');
      doc.setFontSize(9.2);
      doc.setTextColor(15, 23, 42);
      doc.text(
        toWinAnsiSafe(`Q${idx + 1} · ${item.section.section_title} (${q.question_type.replace('_', ' ').toUpperCase()})`),
        padX,
        y + 5,
      );

      // Status pill in card strip
      const statusText = toWinAnsiSafe(status.label.toUpperCase());
      doc.setFont('times', 'bold');
      doc.setFontSize(7.5);
      const stW = doc.getTextWidth(statusText) + 5;
      const marksLabel = toWinAnsiSafe(`Marks: ${item.effective_marks} / ${item.section.marks_per_question}`);
      doc.setFontSize(8.8);
      const marksW = doc.getTextWidth(marksLabel);
      const stX = pageWidth - marginX - marksW - stW - 6;

      doc.setFillColor(status.bg[0], status.bg[1], status.bg[2]);
      doc.rect(stX, y + 1.5, stW, 4.5, 'F');
      doc.setFontSize(7.5);
      doc.setTextColor(status.color[0], status.color[1], status.color[2]);
      doc.text(statusText, stX + stW / 2, y + 4.7, { align: 'center' });

      doc.setFontSize(8.8);
      doc.setTextColor(15, 23, 42);
      doc.text(marksLabel, pageWidth - marginX - 3, y + 5, { align: 'right' });
    }
    y += 10.5;

    // Prompt HTML
    const promptRes = await renderStyledHtml(q.prompt_html, padX, y, innerW, {
      baseFontPt: 9.4,
      dryRun,
      allowPageBreak: !dryRun,
    });
    y = promptRes.endY + 1.5;

    // Question Attachment Image / Video URL
    if (q.media_type === 'image' && q.media_file_id) {
      const qImg = imageCache.get(q.media_file_id);
      if (qImg) {
        const size = getFittedImageSize(qImg, 96, 54);
        stepPageIfSplitting(size.h + 3);
        if (!dryRun) {
          doc.addImage(qImg.dataUrl, qImg.fmt, padX, y, size.w, size.h, undefined, 'FAST');
        }
        y += size.h + 3;
      }
    } else if (q.media_type === 'video' && (q.media_file_id || q.media_url)) {
      stepPageIfSplitting(5.5);
      if (!dryRun) {
        doc.setFont('times', 'italic');
        doc.setFontSize(8.4);
        doc.setTextColor(29, 78, 216);
        const vidUrl = formatDriveLinkForCbt(q.media_file_id, q.media_url);
        doc.textWithLink('Question Video Attachment (Open in Google Drive)', padX, y + 3, { url: vidUrl });
      }
      y += 5.5;
    }

    // Side-by-side or structured Answer Comparison
    if (q.question_type === 'mcq_single' || q.question_type === 'mcq_multi') {
      const opts = q.options_json as CbtOptionItem[];
      const selectedIds =
        q.question_type === 'mcq_single'
          ? rj.option_id
            ? [rj.option_id]
            : []
          : rj.option_ids || [];
      const correctIds =
        q.question_type === 'mcq_single'
          ? q.key.correct_answer_json.option_id
            ? [q.key.correct_answer_json.option_id]
            : []
          : q.key.correct_answer_json.option_ids || [];

      const colGap = 4;
      const halfW = (innerW - colGap) / 2;
      const leftX = padX;
      const rightX = padX + halfW + colGap;

      stepPageIfSplitting(10);
      if (!dryRun) {
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(215, 222, 232);
        doc.rect(leftX, y, halfW, 5.8, 'FD');
        doc.rect(rightX, y, halfW, 5.8, 'FD');
        doc.setFont('times', 'bold');
        doc.setFontSize(8.2);
        doc.setTextColor(51, 65, 85);
        doc.text("Student's Answer", leftX + 2.5, y + 4);
        doc.setTextColor(4, 120, 87);
        doc.text('Correct Answer Key', rightX + 2.5, y + 4);
      }
      y += 7;

      const renderOptionColumn = async (
        colX: number,
        targetIds: string[],
        emptyLabel: string,
        accentColor: PdfRgbTuple,
      ): Promise<number> => {
        let cy = y;
        const matched = opts
          .map((opt, oIdx) => ({ opt, letter: String.fromCharCode(65 + oIdx) }))
          .filter((x) => targetIds.includes(x.opt.id));
        if (matched.length === 0) {
          if (!dryRun) {
            doc.setFont('times', 'italic');
            doc.setFontSize(8.6);
            doc.setTextColor(100, 116, 139);
            doc.text(emptyLabel, colX + 2, cy + 3.5);
          }
          return cy + 5.5;
        }
        for (const { opt, letter } of matched) {
          const optHtml = opt.html?.trim()
            ? `<p><strong>${letter}.</strong> ${opt.html}</p>`
            : `<p><strong>${letter}.</strong> [Option Figure]</p>`;
          const res = await renderStyledHtml(optHtml, colX + 2, cy, halfW - 4, {
            baseFontPt: 8.7,
            defaultColor: accentColor,
            dryRun,
            allowPageBreak: false,
          });
          cy = res.endY + 0.8;
          if (opt.image_file_id) {
            const oImg = imageCache.get(opt.image_file_id);
            if (oImg) {
              const sz = getFittedImageSize(oImg, halfW - 8, 26);
              if (!dryRun) {
                doc.addImage(oImg.dataUrl, oImg.fmt, colX + 4, cy, sz.w, sz.h, undefined, 'FAST');
              }
              cy += sz.h + 1.5;
            }
          }
        }
        return cy;
      };

      const leftEnd = await renderOptionColumn(
        leftX,
        selectedIds,
        'Not Attempted',
        status.label === 'Correct' ? [4, 120, 87] : [185, 28, 28],
      );
      const rightEnd = await renderOptionColumn(rightX, correctIds, 'No key configured', [4, 120, 87]);
      y = Math.max(leftEnd, rightEnd) + 2;
    } else if (q.question_type === 'true_false' || q.question_type === 'fill_blank') {
      const colGap = 4;
      const halfW = (innerW - colGap) / 2;
      const leftX = padX;
      const rightX = padX + halfW + colGap;
      const studentVal =
        q.question_type === 'true_false'
          ? rj.boolean_val === true
            ? 'True'
            : rj.boolean_val === false
              ? 'False'
              : 'Not Attempted'
          : rj.blank_text?.trim() || 'Not Attempted';
      const correctVal =
        q.question_type === 'true_false'
          ? q.key.correct_answer_json.boolean_val
            ? 'True'
            : 'False'
          : (q.key.correct_answer_json.accepted_answers || []).join('  |  ') || '—';

      const sRes = await renderStyledHtml(`<p>${toWinAnsiSafe(studentVal)}</p>`, leftX + 2.5, y + 6.5, halfW - 5, {
        baseFontPt: 9,
        dryRun: true,
        allowPageBreak: false,
      });
      const cRes = await renderStyledHtml(`<p>${toWinAnsiSafe(correctVal)}</p>`, rightX + 2.5, y + 6.5, halfW - 5, {
        baseFontPt: 9,
        dryRun: true,
        allowPageBreak: false,
      });
      const boxH = Math.max(12, Math.max(sRes.endY, cRes.endY) - y + 1.5);
      stepPageIfSplitting(boxH + 2);
      if (!dryRun) {
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(215, 222, 232);
        doc.rect(leftX, y, halfW, boxH, 'FD');
        doc.rect(rightX, y, halfW, boxH, 'FD');
        doc.setFont('times', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(51, 65, 85);
        doc.text("Student's Answer", leftX + 2.5, y + 4.2);
        doc.setTextColor(4, 120, 87);
        doc.text('Correct Answer', rightX + 2.5, y + 4.2);
      }
      await renderStyledHtml(`<p>${toWinAnsiSafe(studentVal)}</p>`, leftX + 2.5, y + 6.5, halfW - 5, {
        baseFontPt: 9,
        defaultColor: status.label === 'Correct' ? [4, 120, 87] : [185, 28, 28],
        dryRun,
        allowPageBreak: false,
      });
      await renderStyledHtml(`<p>${toWinAnsiSafe(correctVal)}</p>`, rightX + 2.5, y + 6.5, halfW - 5, {
        baseFontPt: 9,
        defaultColor: [4, 120, 87],
        dryRun,
        allowPageBreak: false,
      });
      y += boxH + 2;
    } else if (q.question_type === 'match') {
      const pairs = q.options_json as CbtMatchPair[];
      const rightLookup = new Map((rj.right_order || []).map((r) => [r.id, r.html]));
      const matchMap = rj.match_map || {};
      const colW = innerW / 3;
      stepPageIfSplitting(8);
      if (!dryRun) {
        const hdrs = ['Prompt Item', "Student's Match", 'Correct Match'];
        for (let c = 0; c < 3; c += 1) {
          doc.setFillColor(241, 245, 249);
          doc.setDrawColor(203, 213, 225);
          doc.rect(padX + c * colW, y, colW, 5.8, 'FD');
          doc.setFont('times', 'bold');
          doc.setFontSize(8);
          doc.setTextColor(30, 41, 59);
          doc.text(hdrs[c], padX + c * colW + 2, y + 4);
        }
      }
      y += 5.8;

      for (let pIdx = 0; pIdx < pairs.length; pIdx += 1) {
        const p = pairs[pIdx];
        const chosenRightId = matchMap[p.id];
        const chosenHtml = chosenRightId
          ? rightLookup.get(chosenRightId) || chosenRightId
          : '<em>Unmatched</em>';
        const r1 = await renderStyledHtml(`${pIdx + 1}. ${p.left_html}`, padX + 2, y + 1.2, colW - 4, {
          baseFontPt: 8.5,
          dryRun: true,
          allowPageBreak: false,
        });
        const r2 = await renderStyledHtml(chosenHtml, padX + colW + 2, y + 1.2, colW - 4, {
          baseFontPt: 8.5,
          dryRun: true,
          allowPageBreak: false,
        });
        const r3 = await renderStyledHtml(p.right_html, padX + colW * 2 + 2, y + 1.2, colW - 4, {
          baseFontPt: 8.5,
          dryRun: true,
          allowPageBreak: false,
        });
        const rowH = Math.max(6.2, Math.max(r1.endY, r2.endY, r3.endY) - y + 1.5);
        stepPageIfSplitting(rowH);
        if (!dryRun) {
          for (let c = 0; c < 3; c += 1) {
            doc.setFillColor(255, 255, 255);
            doc.setDrawColor(215, 222, 232);
            doc.rect(padX + c * colW, y, colW, rowH, 'FD');
          }
        }
        await renderStyledHtml(`${pIdx + 1}. ${p.left_html}`, padX + 2, y + 1.2, colW - 4, {
          baseFontPt: 8.5,
          dryRun,
          allowPageBreak: false,
        });
        await renderStyledHtml(chosenHtml, padX + colW + 2, y + 1.2, colW - 4, {
          baseFontPt: 8.5,
          defaultColor: chosenRightId === p.id ? [4, 120, 87] : [185, 28, 28],
          dryRun,
          allowPageBreak: false,
        });
        await renderStyledHtml(p.right_html, padX + colW * 2 + 2, y + 1.2, colW - 4, {
          baseFontPt: 8.5,
          defaultColor: [4, 120, 87],
          dryRun,
          allowPageBreak: false,
        });
        y += rowH;
      }
      y += 2;
    } else {
      // Short / Long Answer
      stepPageIfSplitting(7);
      if (!dryRun) {
        doc.setFont('times', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(51, 65, 85);
        doc.text("Student's Written Response:", padX, y + 3.2);
      }
      y += 5;

      if (resp?.answer_html?.trim()) {
        const ansRes = await renderStyledHtml(resp.answer_html, padX + 2, y, innerW - 4, {
          baseFontPt: 9,
          dryRun,
          allowPageBreak: !dryRun,
        });
        y = ansRes.endY + 1.5;
      } else {
        if (!dryRun) {
          doc.setFont('times', 'italic');
          doc.setFontSize(8.8);
          doc.setTextColor(100, 116, 139);
          doc.text('No written response submitted.', padX + 2, y + 3.2);
        }
        y += 5.5;
      }

      if (resp?.audio_file_id || resp?.audio_file_url) {
        stepPageIfSplitting(5.5);
        if (!dryRun) {
          const dur = formatDurationClock(resp.audio_duration_sec);
          const fname = resp.audio_file_name || 'VoiceNote.webm';
          const label = `Voice Note Attachment: ${fname}${dur ? ` (${dur})` : ''} — Open in Google Drive`;
          const url = formatDriveLinkForCbt(resp.audio_file_id, resp.audio_file_url);
          doc.setFont('times', 'normal');
          doc.setFontSize(8.4);
          doc.setTextColor(29, 78, 216);
          doc.textWithLink(toWinAnsiSafe(label), padX + 2, y + 3.2, { url });
        }
        y += 5.2;
      }

      if (resp?.screen_rec_file_id || resp?.screen_rec_file_url) {
        stepPageIfSplitting(5.5);
        if (!dryRun) {
          const dur = formatDurationClock(resp.screen_rec_duration_sec);
          const fname = resp.screen_rec_file_name || 'ScreenRecording.webm';
          const label = `Screen Recording Attachment: ${fname}${dur ? ` (${dur})` : ''} — Open in Google Drive`;
          const url = formatDriveLinkForCbt(resp.screen_rec_file_id, resp.screen_rec_file_url);
          doc.setFont('times', 'normal');
          doc.setFontSize(8.4);
          doc.setTextColor(29, 78, 216);
          doc.textWithLink(toWinAnsiSafe(label), padX + 2, y + 3.2, { url });
        }
        y += 5.2;
      }
    }

    // Model Answer / Reference Rubric
    const modelHtml = (q.key.model_answer_html || q.key.rubric_html || '').trim();
    if (modelHtml && modelHtml.replace(/<[^>]+>/g, '').trim().length > 0) {
      stepPageIfSplitting(8);
      if (!dryRun) {
        doc.setFont('times', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(4, 120, 87);
        doc.text('Model Answer / Reference Rubric:', padX, y + 3.2);
      }
      y += 5;
      const modRes = await renderStyledHtml(modelHtml, padX + 2, y, innerW - 4, {
        baseFontPt: 8.8,
        defaultColor: [20, 83, 45],
        dryRun,
        allowPageBreak: !dryRun,
      });
      y = modRes.endY + 1.5;
    }

    // Teacher Remarks
    if (resp?.teacher_remarks?.trim()) {
      const remarkLines = doc.splitTextToSize(
        toWinAnsiSafe(`Teacher Remarks: ${resp.teacher_remarks.trim()}`),
        innerW - 4,
      );
      const remH = remarkLines.length * 4 + 2;
      stepPageIfSplitting(remH);
      if (!dryRun) {
        doc.setFillColor(255, 251, 235);
        doc.setDrawColor(253, 230, 138);
        doc.rect(padX, y, innerW, remH, 'FD');
        doc.setFont('times', 'bold');
        doc.setFontSize(8.6);
        doc.setTextColor(180, 83, 9);
        doc.text(remarkLines, padX + 2, y + 4);
      }
      y += remH + 1.5;
    }

    // Separator & Card Outer Border (only drawn cleanly when card starts and ends on same page)
    if (!dryRun) {
      doc.setDrawColor(203, 213, 225);
      doc.line(marginX, y + 1, pageWidth - marginX, y + 1);
    }
    return y + 5;
  };

  for (let idx = 0; idx < review.items.length; idx += 1) {
    input.onProgress?.(
      Math.min(92, Math.round(25 + ((idx + 1) / Math.max(1, review.items.length)) * 67)),
      `Rendering Q${idx + 1} of ${review.items.length}...`,
    );
    // Pre-measure total card height cleanly so cards never split across pages unless taller than a full page
    const measuredEndY = await renderOrMeasureQuestionCard(idx, cursorY, true);
    const cardHeight = measuredEndY - cursorY;
    const maxSinglePageHeight = bottomLimit - topMargin;

    if (cardHeight <= maxSinglePageHeight && cursorY + cardHeight > bottomLimit) {
      doc.addPage();
      cursorY = topMargin;
    }

    const startPage = doc.getCurrentPageInfo().pageNumber;
    const cardStartY = cursorY;
    cursorY = await renderOrMeasureQuestionCard(idx, cursorY, false);
    const endPage = doc.getCurrentPageInfo().pageNumber;
    if (startPage === endPage) {
      doc.setDrawColor(203, 213, 225);
      doc.rect(marginX, cardStartY, contentWidth, cursorY - cardStartY - 3, 'S');
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  // --- 6. Page Footer Numbers ---
  input.onProgress?.(96, 'Numbering pages & finalizing Q&A PDF...');
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('times', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      toWinAnsiSafe(`${review.exam.exam_code} | ${candidateId}`),
      marginX,
      pageHeight - 7,
    );
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 7, { align: 'right' });
  }

  const outBuf = doc.output('arraybuffer');
  const base64Data = uint8ArrayToBase64(new Uint8Array(outBuf));
  const fileName = `${candidateId}_QA.pdf`.replace(/[^a-zA-Z0-9_.-]/g, '_');
  input.onProgress?.(100, 'Q&A PDF ready');
  return { base64Data, fileName };
}
