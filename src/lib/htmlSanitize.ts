import DOMPurify from 'dompurify';

const ALLOWED_TAGS = [
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'sub',
  'sup',
  'mark',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'span',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'a',
];

const ALLOWED_ATTR = [
  'href',
  'target',
  'rel',
  'class',
  'style',
  'data-color',
  'data-tex',
  'data-display',
  'colspan',
  'rowspan',
];

function sanitizeClientInlineStyle(styleValue: string): string {
  const safeParts: string[] = [];
  for (const decl of styleValue.split(';')) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (!val || /url\(|expression\(|javascript:|vbscript:|@import|behavior:/i.test(val)) continue;

    if (prop === 'color' || prop === 'background-color') {
      if (
        /^(#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(0|1|0?\.\d+)\s*\)|[a-z]{3,20}|transparent)$/i.test(
          val,
        )
      ) {
        safeParts.push(`${prop}: ${val}`);
      }
    } else if (prop === 'font-size') {
      if (/^\d{1,3}(\.\d+)?(px|pt|em|rem|%)$/i.test(val)) {
        safeParts.push(`font-size: ${val}`);
      }
    } else if (prop === 'text-align') {
      if (/^(left|center|right|justify|start|end)$/i.test(val)) {
        safeParts.push(`text-align: ${val.toLowerCase()}`);
      }
    } else if (prop === 'line-height') {
      if (/^(\d+(\.\d+)?(px|pt|em|rem|%)?|normal)$/i.test(val)) {
        safeParts.push(`line-height: ${val}`);
      }
    }
  }
  return safeParts.join('; ');
}

let hookRegistered = false;
function ensureDomPurifyHooks() {
  if (hookRegistered || typeof window === 'undefined') return;
  hookRegistered = true;
  DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
    if (data.attrName === 'style' && typeof data.attrValue === 'string') {
      const cleaned = sanitizeClientInlineStyle(data.attrValue);
      if (cleaned) {
        data.attrValue = cleaned;
      } else {
        data.keepAttr = false;
      }
    }
  });
}

export function sanitizeExternalUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function sanitizeRichClientHtml(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  ensureDomPurifyHooks();
  return DOMPurify.sanitize(raw, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'select', 'button'],
  });
}

export function stripHtmlToPlainText(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  if (typeof document === 'undefined') {
    return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const div = document.createElement('div');
  div.innerHTML = sanitizeRichClientHtml(raw);
  // Preserve math tokens nicely when converting to plain text
  div.querySelectorAll('span[data-tex]').forEach((el) => {
    const tex = el.getAttribute('data-tex') || '';
    const isDisplay = el.getAttribute('data-display') === 'true';
    el.textContent = isDisplay ? ` $$${tex}$$ ` : ` $${tex}$ `;
  });
  return (div.textContent || div.innerText || '').replace(/\s+/g, ' ').trim();
}
