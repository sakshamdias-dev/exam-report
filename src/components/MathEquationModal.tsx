import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MathfieldElement } from 'mathlive';
import 'mathlive/static.css';
import 'mathlive/fonts.css';
import { X, Check, Sigma } from 'lucide-react';

if (typeof window !== 'undefined') {
  MathfieldElement.fontsDirectory = '/mathlive/fonts';
  MathfieldElement.soundsDirectory = '/mathlive/sounds';
}

interface MathEquationModalProps {
  isOpen: boolean;
  initialTex?: string;
  initialDisplay?: boolean;
  onClose: () => void;
  onInsert: (tex: string, display: boolean) => void;
}

const QUICK_TEMPLATES: Array<{ label: string; latex: string }> = [
  { label: 'Fraction a/b', latex: '\\frac{#0}{#?}' },
  { label: 'Power x^n', latex: 'x^{#0}' },
  { label: 'Subscript x_n', latex: 'x_{#0}' },
  { label: 'Sqrt √x', latex: '\\sqrt{#0}' },
  { label: 'Nth Root', latex: '\\sqrt[#0]{#?}' },
  { label: 'Sum Σ', latex: '\\sum_{i=1}^{n} #0' },
  { label: 'Integral ∫', latex: '\\int_{a}^{b} #0\\,dx' },
  { label: 'Limit', latex: '\\lim_{x \\to \\infty} #0' },
  { label: 'Derivative', latex: '\\frac{d}{dx}\\left(#0\\right)' },
  { label: 'Matrix 2×2', latex: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}' },
  { label: 'Alpha α', latex: '\\alpha' },
  { label: 'Beta β', latex: '\\beta' },
  { label: 'Theta θ', latex: '\\theta' },
  { label: 'Pi π', latex: '\\pi' },
  { label: 'Delta Δ', latex: '\\Delta' },
  { label: 'Chem ⇌', latex: '\\rightleftharpoons' },
  { label: 'Arrow →', latex: '\\rightarrow' },
  { label: 'Approx ≈', latex: '\\approx' },
  { label: 'Plus/Minus ±', latex: '\\pm' },
  { label: 'Degree °', latex: '^{\\circ}' },
];

export const MathEquationModal: React.FC<MathEquationModalProps> = ({
  isOpen,
  initialTex = '',
  initialDisplay = false,
  onClose,
  onInsert,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const mfRef = useRef<MathfieldElement | null>(null);
  const [latex, setLatex] = useState(initialTex);
  const [displayMode, setDisplayMode] = useState(initialDisplay);

  useEffect(() => {
    if (!isOpen) return;
    setLatex(initialTex);
    setDisplayMode(initialDisplay);

    const host = hostRef.current;
    if (!host) return;
    host.innerHTML = '';

    const mf = new MathfieldElement();
    mf.value = initialTex;
    mf.smartFence = true;
    mf.smartSuperscript = true;
    mf.mathVirtualKeyboardPolicy = 'manual';
    mf.style.width = '100%';
    mf.style.minHeight = '64px';
    mf.style.padding = '10px 14px';
    mf.style.fontSize = '1.25rem';
    mf.style.borderRadius = '0.5rem';
    mf.style.border = '1px solid #cbd5e1';
    mf.style.backgroundColor = '#ffffff';
    mf.style.color = '#0f172a';

    const onInput = () => {
      setLatex(mf.value);
    };
    mf.addEventListener('input', onInput);

    host.appendChild(mf);
    mfRef.current = mf;

    window.setTimeout(() => {
      try {
        mf.focus();
      } catch {
        // ignore focus errors
      }
    }, 60);

    return () => {
      mf.removeEventListener('input', onInput);
      try {
        window.mathVirtualKeyboard?.hide();
      } catch {
        // ignore
      }
      if (host.contains(mf)) host.removeChild(mf);
      mfRef.current = null;
    };
  }, [isOpen, initialTex, initialDisplay]);

  if (!isOpen || typeof document === 'undefined') return null;

  function insertSnippet(snippet: string) {
    const mf = mfRef.current;
    if (!mf) return;
    mf.executeCommand(['insert', snippet]);
    mf.focus();
    setLatex(mf.value);
  }

  function handleLatexManualChange(val: string) {
    setLatex(val);
    if (mfRef.current && mfRef.current.value !== val) {
      mfRef.current.value = val;
    }
  }

  function handleInsertEquation() {
    const cleaned = latex.trim();
    if (!cleaned) return;
    onInsert(cleaned, displayMode);
    onClose();
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Mathematical and Scientific Equation Editor"
      className="fixed inset-0 z-[120] bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4 ec-backdrop-fade"
    >
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-2xl overflow-hidden ec-modal-pop">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2">
            <Sigma className="w-4 h-4 text-[var(--ec-primary-text)]" />
            <h3 className="font-display font-semibold text-base text-[var(--ec-secondary-text)]">
              Mathematical &amp; Scientific Equation Editor
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200/70"
            aria-label="Close equation editor"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                Visual Formula Input
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    try {
                      mfRef.current?.focus();
                      window.mathVirtualKeyboard?.show();
                    } catch {
                      // ignore
                    }
                  }}
                  className="text-xs font-medium text-[var(--ec-primary-text)] hover:underline"
                >
                  Toggle Math Keyboard
                </button>
              </div>
            </div>
            <div ref={hostRef} className="min-h-[68px]" />
          </div>

          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1.5">
              Quick Symbols &amp; Structures
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.label}
                  type="button"
                  onClick={() => insertSnippet(tpl.latex)}
                  className="px-2.5 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md border border-slate-200 transition-colors"
                >
                  {tpl.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">LaTeX Source</label>
              <input
                type="text"
                value={latex}
                onChange={(e) => handleLatexManualChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    handleInsertEquation();
                  }
                }}
                placeholder="e.g. \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--ec-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Layout</label>
              <select
                value={displayMode ? 'block' : 'inline'}
                onChange={(e) => setDisplayMode(e.target.value === 'block')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[var(--ec-primary)]"
              >
                <option value="inline">Inline with text</option>
                <option value="block">Centered block</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleInsertEquation}
              disabled={!latex.trim()}
              className="px-4 py-2 text-sm font-semibold ec-btn-gradient-primary rounded-lg flex items-center gap-1.5 disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
              Insert Equation
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};
