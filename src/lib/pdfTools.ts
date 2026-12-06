import { jsPDF } from 'jspdf';
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import type { PlacedStamp, QPQuestionPart } from '../types.ts';
import { base64ToUint8Array, fileToBase64, uint8ArrayToBase64 } from './api.ts';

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
}): Promise<{ base64Data: string; blob: Blob; fileName: string }> {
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

  const totalPages = input.pages.length;
  const pageWidth = 210;
  const pageHeight = 297;
  const marginX = 10;
  const headerH = hasInst || normalizedLogo ? 21 : 16;
  const footerH = 12;
  const usableW = pageWidth - marginX * 2;
  const usableH = pageHeight - headerH - footerH - 4;

  for (let i = 0; i < totalPages; i += 1) {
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
      doc.text(`EXAM: ${input.examCode} · ${input.examDate}`, pageWidth - marginX, 14, { align: 'right' });
    } else {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(10, 61, 98);
      doc.text(`CANDIDATE: ${input.candidateId} (${input.studentName})`, marginX, 9.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(`EXAM: ${input.examCode} · ${input.examDate}`, pageWidth - marginX, 9.5, { align: 'right' });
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
  }

  const arrayBuf = doc.output('arraybuffer');
  const bytes = new Uint8Array(arrayBuf);
  const base64Data = uint8ArrayToBase64(bytes);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const fileName = `${input.examCode}_${input.candidateId}_AnswerBooklet.pdf`.replace(/[^a-zA-Z0-9_.-]/g, '_');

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
}): Promise<{ base64Data: string; fileName: string }> {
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
  const copiedPages = await outPdf.copyPages(srcPdf, srcPdf.getPageIndices());
  for (let i = 0; i < copiedPages.length; i += 1) {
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
  }

  const outBytes = await outPdf.save();
  const base64Data = uint8ArrayToBase64(outBytes);
  const fileName = `${input.examCode}_${input.candidateId}_Checked.pdf`.replace(/[^a-zA-Z0-9_.-]/g, '_');
  return { base64Data, fileName };
}
