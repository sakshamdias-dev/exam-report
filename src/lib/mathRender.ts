import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';
import { sanitizeRichClientHtml } from './htmlSanitize.ts';

let adaptorInstance: ReturnType<typeof liteAdaptor> | null = null;
let mathDocInstance: ReturnType<typeof mathjax.document> | null = null;

function getMathJaxEnv() {
  if (!adaptorInstance || !mathDocInstance) {
    adaptorInstance = liteAdaptor();
    RegisterHTMLHandler(adaptorInstance);
    const tex = new TeX({ packages: AllPackages });
    const svg = new SVG({ fontCache: 'none' });
    mathDocInstance = mathjax.document('', { InputJax: tex, OutputJax: svg });
  }
  return { adaptor: adaptorInstance, doc: mathDocInstance };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderTexToSvgElementHtml(tex: string, display = false): string {
  const cleanTex = (tex || '').trim();
  if (!cleanTex) return '';
  try {
    const { adaptor, doc } = getMathJaxEnv();
    const node = doc.convert(cleanTex, { display });
    const outer = adaptor.outerHTML(node);
    const svgMatch = outer.match(/<svg[\s\S]*?<\/svg>/i);
    if (svgMatch) {
      const cls = display ? 'ec-math-block' : 'ec-math-inline';
      return `<span class="${cls}" data-rendered-math="true">${svgMatch[0]}</span>`;
    }
  } catch {
    // Fallback cleanly to monospace code if malformed LaTeX is entered
  }
  return `<code class="ec-math-fallback">${escapeHtml(display ? `$$${cleanTex}$$` : `$${cleanTex}$`)}</code>`;
}

/**
 * Parses sanitized rich HTML and replaces:
 * 1) <span data-tex="..." data-display="..."> nodes (from Tiptap + MathLive)
 * 2) $$...$$ / $...$ / \[...\] / \(...\) delimiters in text nodes (excluding code/pre)
 * with crisp inline MathJax SVG elements.
 */
export function renderRichHtmlWithMath(rawHtml?: string | null): string {
  const safeHtml = sanitizeRichClientHtml(rawHtml);
  if (!safeHtml) return '';
  if (typeof DOMParser === 'undefined') return safeHtml;

  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${safeHtml}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return safeHtml;

  // 1. Replace explicit MathLive / Tiptap formula nodes
  const texSpans = Array.from(root.querySelectorAll('span[data-tex]'));
  for (const el of texSpans) {
    const tex = el.getAttribute('data-tex') || '';
    const display = el.getAttribute('data-display') === 'true';
    const wrapper = doc.createElement('span');
    wrapper.innerHTML = renderTexToSvgElementHtml(tex, display);
    const rendered = wrapper.firstElementChild;
    if (rendered) {
      el.replaceWith(rendered);
    }
  }

  // 2. Replace TeX delimiters inside text nodes (ignoring <code>, <pre>, and already-rendered math)
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    const parentEl = current.parentElement;
    if (
      parentEl &&
      !parentEl.closest('code, pre, [data-rendered-math="true"], svg') &&
      current.nodeValue &&
      /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\))/.test(current.nodeValue)
    ) {
      textNodes.push(current as Text);
    }
    current = walker.nextNode();
  }

  const mathTokenRegex = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^$\n]+?\$|\\\([\s\S]+?\\\))/g;
  for (const textNode of textNodes) {
    const val = textNode.nodeValue || '';
    const frag = doc.createDocumentFragment();
    let lastIdx = 0;
    let match: RegExpExecArray | null;
    mathTokenRegex.lastIndex = 0;
    while ((match = mathTokenRegex.exec(val)) !== null) {
      if (match.index > lastIdx) {
        frag.appendChild(doc.createTextNode(val.slice(lastIdx, match.index)));
      }
      const token = match[0];
      const isDisplay = token.startsWith('$$') || token.startsWith('\\[');
      const innerTex = token.startsWith('$$')
        ? token.slice(2, -2)
        : token.startsWith('\\[') || token.startsWith('\\(')
          ? token.slice(2, -2)
          : token.slice(1, -1);
      const span = doc.createElement('span');
      span.innerHTML = renderTexToSvgElementHtml(innerTex, isDisplay);
      while (span.firstChild) {
        frag.appendChild(span.firstChild);
      }
      lastIdx = match.index + token.length;
    }
    if (lastIdx < val.length) {
      frag.appendChild(doc.createTextNode(val.slice(lastIdx)));
    }
    textNode.replaceWith(frag);
  }

  return root.innerHTML;
}

export interface RasterizedMathPng {
  dataUrl: string;
  widthMm: number;
  heightMm: number;
}

/**
 * Converts a LaTeX expression via MathJax SVG into a crisp high-DPI PNG data URL
 * suitable for embedding directly inside jsPDF evaluated Q&A booklets.
 */
export async function rasterizeTexToPngForPdf(
  tex: string,
  display = false,
): Promise<RasterizedMathPng | null> {
  if (typeof document === 'undefined') return null;
  const cleanTex = (tex || '').trim();
  if (!cleanTex) return null;

  try {
    const { adaptor, doc } = getMathJaxEnv();
    const node = doc.convert(cleanTex, { display });
    const outer = adaptor.outerHTML(node);
    const svgMatch = outer.match(/<svg[\s\S]*?<\/svg>/i);
    if (!svgMatch) return null;

    const parser = new DOMParser();
    const svgDoc = parser.parseFromString(svgMatch[0], 'image/svg+xml');
    const svgEl = svgDoc.documentElement;
    if (!svgEl || svgEl.tagName.toLowerCase() !== 'svg') return null;

    const parseEx = (attr: string | null, fallbackEx: number): number => {
      if (!attr) return fallbackEx;
      const m = attr.match(/([\d.]+)\s*ex/i);
      if (m) return Math.max(0.5, Number(m[1]));
      const px = attr.match(/([\d.]+)\s*px/i);
      if (px) return Math.max(0.5, Number(px[1]) / 8.5);
      return fallbackEx;
    };

    const wEx = parseEx(svgEl.getAttribute('width'), 4);
    const hEx = parseEx(svgEl.getAttribute('height'), 1.8);
    const pxPerEx = 18; // high DPI rasterization (~2x-3x PDF points)
    const widthPx = Math.max(12, Math.min(1600, Math.round(wEx * pxPerEx)));
    const heightPx = Math.max(12, Math.min(900, Math.round(hEx * pxPerEx)));

    svgEl.setAttribute('width', `${widthPx}`);
    svgEl.setAttribute('height', `${heightPx}`);
    svgEl.setAttribute('style', 'color:#111827;background:transparent;');
    let serialized = new XMLSerializer().serializeToString(svgEl);
    serialized = serialized.replace(/currentColor/g, '#111827');

    const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('SVG raster load failed'));
        image.src = url;
      });

      const canvas = document.createElement('canvas');
      canvas.width = widthPx;
      canvas.height = heightPx;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.clearRect(0, 0, widthPx, heightPx);
      ctx.drawImage(img, 0, 0, widthPx, heightPx);
      const dataUrl = canvas.toDataURL('image/png');
      // Convert to mm (~2.0 mm per ex matches 10pt-11pt Times/Sans nicely)
      const mmPerEx = display ? 2.2 : 1.95;
      return {
        dataUrl,
        widthMm: Math.max(3, wEx * mmPerEx),
        heightMm: Math.max(3, hEx * mmPerEx),
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

export type PdfContentSegment =
  | { kind: 'text'; text: string }
  | { kind: 'math'; tex: string; display: boolean };

/**
 * Splits sanitized HTML into sequential text and LaTeX math segments for PDF generation.
 */
export function extractTextAndMathSegmentsForPdf(rawHtml?: string | null): PdfContentSegment[] {
  const safeHtml = sanitizeRichClientHtml(rawHtml);
  if (!safeHtml) return [];
  if (typeof DOMParser === 'undefined') {
    const plain = safeHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return plain ? [{ kind: 'text', text: plain }] : [];
  }

  const doc = new DOMParser().parseFromString(`<div>${safeHtml}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return [];

  const segments: PdfContentSegment[] = [];
  const pushText = (t: string) => {
    const mathTokenRegex = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^$\n]+?\$|\\\([\s\S]+?\\\))/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = mathTokenRegex.exec(t)) !== null) {
      if (m.index > last) {
        const piece = t.slice(last, m.index).replace(/\s+/g, ' ');
        if (piece) segments.push({ kind: 'text', text: piece });
      }
      const tok = m[0];
      const display = tok.startsWith('$$') || tok.startsWith('\\[');
      const tex = tok.slice(tok.startsWith('$$') || tok.startsWith('\\[') || tok.startsWith('\\(') ? 2 : 1, -(tok.startsWith('$$') || tok.startsWith('\\[') || tok.startsWith('\\(') ? 2 : 1));
      segments.push({ kind: 'math', tex: tex.trim(), display });
      last = m.index + tok.length;
    }
    if (last < t.length) {
      const piece = t.slice(last).replace(/\s+/g, ' ');
      if (piece) segments.push({ kind: 'text', text: piece });
    }
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue) pushText(node.nodeValue);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'span' && el.hasAttribute('data-tex')) {
      const tex = (el.getAttribute('data-tex') || '').trim();
      const display = el.getAttribute('data-display') === 'true';
      if (tex) segments.push({ kind: 'math', tex, display });
      return;
    }
    if (tag === 'br') {
      segments.push({ kind: 'text', text: '\n' });
      return;
    }
    if (tag === 'li') {
      segments.push({ kind: 'text', text: '\n• ' });
    } else if (tag === 'tr') {
      segments.push({ kind: 'text', text: '\n' });
    }
    el.childNodes.forEach(walk);
    if (tag === 'p' || tag === 'div' || tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'blockquote') {
      segments.push({ kind: 'text', text: '\n' });
    } else if (tag === 'td' || tag === 'th') {
      segments.push({ kind: 'text', text: ' | ' });
    }
  };

  root.childNodes.forEach(walk);
  return segments;
}

export type PdfRgbTuple = [number, number, number];

export type StyledPdfSegment =
  | {
      kind: 'text';
      text: string;
      bold?: boolean;
      italic?: boolean;
      underline?: boolean;
      sub?: boolean;
      sup?: boolean;
      color?: PdfRgbTuple;
      bgColor?: PdfRgbTuple;
      fontSizePt?: number;
    }
  | { kind: 'math'; tex: string; display: boolean };

export interface StyledPdfBlock {
  kind: 'paragraph' | 'heading' | 'list_item' | 'table';
  align: 'left' | 'center' | 'right' | 'justify';
  lineHeightFactor: number;
  fontSizePt?: number;
  listMarker?: string;
  segments: StyledPdfSegment[];
  tableRows?: StyledPdfSegment[][][];
}

function parseCssColorToRgb(raw?: string | null): PdfRgbTuple | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toLowerCase();
  if (!v || v === 'transparent' || v === 'inherit' || v === 'initial') return undefined;
  const hex3 = v.match(/^#([0-9a-f]{3})$/i);
  if (hex3) {
    const h = hex3[1];
    return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
  }
  const hex6 = v.match(/^#([0-9a-f]{6})$/i);
  if (hex6) {
    const h = hex6[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgbMatch = v.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/);
  if (rgbMatch) {
    return [
      Math.min(255, Math.max(0, Number(rgbMatch[1]))),
      Math.min(255, Math.max(0, Number(rgbMatch[2]))),
      Math.min(255, Math.max(0, Number(rgbMatch[3]))),
    ];
  }
  const named: Record<string, PdfRgbTuple> = {
    black: [17, 24, 39],
    red: [185, 28, 28],
    blue: [29, 78, 216],
    green: [4, 120, 87],
    yellow: [254, 240, 138],
    orange: [234, 88, 12],
    purple: [126, 34, 206],
    gray: [100, 116, 139],
    grey: [100, 116, 139],
    white: [255, 255, 255],
  };
  return named[v];
}

function parseStyleMap(styleAttr?: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!styleAttr) return out;
  for (const decl of styleAttr.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop && val) out[prop] = val;
  }
  return out;
}

function parseFontSizePt(raw?: string): number | undefined {
  if (!raw) return undefined;
  const px = raw.match(/^(\d+(?:\.\d+)?)px$/i);
  if (px) return Math.min(24, Math.max(6.5, Number(px[1]) * 0.72));
  const pt = raw.match(/^(\d+(?:\.\d+)?)pt$/i);
  if (pt) return Math.min(24, Math.max(6.5, Number(pt[1])));
  return undefined;
}

function parseLineHeight(raw?: string): number | undefined {
  if (!raw) return undefined;
  const m = raw.match(/^(\d+(?:\.\d+)?)$/);
  if (m) return Math.min(2.6, Math.max(1.0, Number(m[1])));
  return undefined;
}

interface InlineWalkStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  sub?: boolean;
  sup?: boolean;
  color?: PdfRgbTuple;
  bgColor?: PdfRgbTuple;
  fontSizePt?: number;
}

/**
 * Parses sanitized TipTap HTML into block-level PDF structures preserving:
 * color, background-color/mark, font-size, text-align, line-height,
 * bold, italic, underline, sub/sup, lists, tables, and MathJax expressions.
 */
export function extractStyledPdfBlocks(
  rawHtml?: string | null,
  defaultFontSizePt = 9.5,
): StyledPdfBlock[] {
  const safeHtml = sanitizeRichClientHtml(rawHtml);
  if (!safeHtml) return [];
  if (typeof DOMParser === 'undefined') {
    const plain = safeHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return plain
      ? [
          {
            kind: 'paragraph',
            align: 'left',
            lineHeightFactor: 1.32,
            segments: [{ kind: 'text', text: plain }],
          },
        ]
      : [];
  }

  const doc = new DOMParser().parseFromString(`<div>${safeHtml}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return [];

  const blocks: StyledPdfBlock[] = [];
  const mathTokenRegex = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^$\n]+?\$|\\\([\s\S]+?\\\))/g;

  const collectInlineSegments = (node: Node, style: InlineWalkStyle, out: StyledPdfSegment[]) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.nodeValue || '';
      if (!t) return;
      let last = 0;
      let m: RegExpExecArray | null;
      mathTokenRegex.lastIndex = 0;
      while ((m = mathTokenRegex.exec(t)) !== null) {
        if (m.index > last) {
          const piece = t.slice(last, m.index).replace(/\s+/g, ' ');
          if (piece) {
            out.push({ kind: 'text', text: piece, ...style });
          }
        }
        const tok = m[0];
        const display = tok.startsWith('$$') || tok.startsWith('\\[');
        const trimLen =
          tok.startsWith('$$') || tok.startsWith('\\[') || tok.startsWith('\\(') ? 2 : 1;
        const tex = tok.slice(trimLen, -trimLen).trim();
        if (tex) out.push({ kind: 'math', tex, display });
        last = m.index + tok.length;
      }
      if (last < t.length) {
        const piece = t.slice(last).replace(/\s+/g, ' ');
        if (piece) {
          out.push({ kind: 'text', text: piece, ...style });
        }
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();

    if (tag === 'span' && el.hasAttribute('data-tex')) {
      const tex = (el.getAttribute('data-tex') || '').trim();
      const display = el.getAttribute('data-display') === 'true';
      if (tex) out.push({ kind: 'math', tex, display });
      return;
    }

    if (tag === 'br') {
      out.push({ kind: 'text', text: '\n', ...style });
      return;
    }

    const css = parseStyleMap(el.getAttribute('style'));
    const nextStyle: InlineWalkStyle = {
      ...style,
      bold: style.bold || tag === 'strong' || tag === 'b',
      italic: style.italic || tag === 'em' || tag === 'i',
      underline: style.underline || tag === 'u',
      sub: style.sub || tag === 'sub',
      sup: style.sup || tag === 'sup',
      color: parseCssColorToRgb(css.color) || style.color,
      bgColor:
        parseCssColorToRgb(css['background-color']) ||
        parseCssColorToRgb(el.getAttribute('data-color')) ||
        (tag === 'mark' ? style.bgColor || [254, 240, 138] : style.bgColor),
      fontSizePt: parseFontSizePt(css['font-size']) || style.fontSizePt,
    };

    el.childNodes.forEach((child) => collectInlineSegments(child, nextStyle, out));
  };

  let looseInline: StyledPdfSegment[] = [];
  const flushLoose = () => {
    if (looseInline.length > 0) {
      const hasContent = looseInline.some((s) => s.kind === 'math' || s.text.trim().length > 0);
      if (hasContent) {
        blocks.push({
          kind: 'paragraph',
          align: 'left',
          lineHeightFactor: 1.32,
          segments: looseInline,
        });
      }
      looseInline = [];
    }
  };

  const visitBlockNode = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      collectInlineSegments(node, {}, looseInline);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    const css = parseStyleMap(el.getAttribute('style'));
    const alignAttr = (css['text-align'] || '').toLowerCase();
    const align: StyledPdfBlock['align'] =
      alignAttr === 'center' || alignAttr === 'right' || alignAttr === 'justify' ? alignAttr : 'left';
    const lineHeightFactor = parseLineHeight(css['line-height']) || 1.32;
    const blockFontPt = parseFontSizePt(css['font-size']);
    const blockBaseStyle: InlineWalkStyle = {
      color: parseCssColorToRgb(css.color),
      bgColor: parseCssColorToRgb(css['background-color']),
      fontSizePt: blockFontPt,
    };

    if (tag === 'ul' || tag === 'ol') {
      flushLoose();
      let itemNo = 1;
      Array.from(el.children).forEach((li) => {
        if (li.tagName.toLowerCase() !== 'li') return;
        const liSegs: StyledPdfSegment[] = [];
        const liCss = parseStyleMap(li.getAttribute('style'));
        const liAlignRaw = (liCss['text-align'] || '').toLowerCase();
        const liAlign: StyledPdfBlock['align'] =
          liAlignRaw === 'center' || liAlignRaw === 'right' || liAlignRaw === 'justify' ? liAlignRaw : align;
        li.childNodes.forEach((child) => collectInlineSegments(child, blockBaseStyle, liSegs));
        blocks.push({
          kind: 'list_item',
          align: liAlign,
          lineHeightFactor: parseLineHeight(liCss['line-height']) || lineHeightFactor,
          listMarker: tag === 'ol' ? `${itemNo}.` : '•',
          segments: liSegs,
        });
        itemNo += 1;
      });
      return;
    }

    if (tag === 'table') {
      flushLoose();
      const rows: StyledPdfSegment[][][] = [];
      el.querySelectorAll('tr').forEach((tr) => {
        const rowCells: StyledPdfSegment[][] = [];
        Array.from(tr.children).forEach((cell) => {
          const cTag = cell.tagName.toLowerCase();
          if (cTag !== 'td' && cTag !== 'th') return;
          const cellSegs: StyledPdfSegment[] = [];
          cell.childNodes.forEach((child) =>
            collectInlineSegments(child, cTag === 'th' ? { ...blockBaseStyle, bold: true } : blockBaseStyle, cellSegs),
          );
          rowCells.push(cellSegs);
        });
        if (rowCells.length > 0) rows.push(rowCells);
      });
      if (rows.length > 0) {
        blocks.push({
          kind: 'table',
          align: 'left',
          lineHeightFactor: 1.28,
          segments: [],
          tableRows: rows,
        });
      }
      return;
    }

    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      flushLoose();
      const segs: StyledPdfSegment[] = [];
      const hSize = tag === 'h1' ? defaultFontSizePt + 3.5 : tag === 'h2' ? defaultFontSizePt + 2.5 : defaultFontSizePt + 1.5;
      el.childNodes.forEach((child) =>
        collectInlineSegments(child, { ...blockBaseStyle, bold: true, fontSizePt: blockFontPt || hSize }, segs),
      );
      blocks.push({
        kind: 'heading',
        align,
        lineHeightFactor,
        fontSizePt: blockFontPt || hSize,
        segments: segs,
      });
      return;
    }

    if (tag === 'p' || tag === 'div' || tag === 'blockquote') {
      // Check if container holds nested block children
      const hasNestedBlock = Array.from(el.children).some((c) =>
        ['p', 'div', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'table', 'blockquote'].includes(c.tagName.toLowerCase()),
      );
      if (hasNestedBlock) {
        flushLoose();
        el.childNodes.forEach(visitBlockNode);
        flushLoose();
        return;
      }
      flushLoose();
      const segs: StyledPdfSegment[] = [];
      el.childNodes.forEach((child) => collectInlineSegments(child, blockBaseStyle, segs));
      const hasContent = segs.some((s) => s.kind === 'math' || s.text.trim().length > 0);
      if (hasContent) {
        blocks.push({
          kind: 'paragraph',
          align,
          lineHeightFactor,
          fontSizePt: blockFontPt,
          segments: segs,
        });
      }
      return;
    }

    collectInlineSegments(node, blockBaseStyle, looseInline);
  };

  root.childNodes.forEach(visitBlockNode);
  flushLoose();
  return blocks;
}
