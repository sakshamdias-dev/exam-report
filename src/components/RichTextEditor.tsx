import React, { useEffect, useRef, useState } from 'react';
import { EditorContent, mergeAttributes, Node, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Color, FontSize, LineHeight, TextStyle } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Ban,
  Bold,
  Code,
  Eraser,
  Highlighter,
  Italic,
  List,
  ListOrdered,
  Palette,
  Sigma,
  Subscript as SubscriptIcon,
  Superscript as SuperscriptIcon,
  Table as TableIcon,
  Underline as UnderlineIcon,
} from 'lucide-react';
import { renderTexToSvgElementHtml } from '../lib/mathRender.ts';
import { sanitizeRichClientHtml } from '../lib/htmlSanitize.ts';
import { MathEquationModal } from './MathEquationModal.tsx';

interface MathFormulaOptions {
  onRequestEdit?: (info: { tex: string; display: boolean; getPos: () => number | undefined }) => void;
}

const MathFormulaNode = Node.create<MathFormulaOptions>({
  name: 'mathFormula',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return {
      onRequestEdit: undefined,
    };
  },

  addAttributes() {
    return {
      tex: {
        default: '',
        parseHTML: (el) => (el as HTMLElement).getAttribute('data-tex') || '',
      },
      display: {
        default: false,
        parseHTML: (el) => (el as HTMLElement).getAttribute('data-display') === 'true',
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-tex]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const tex = String(HTMLAttributes.tex || '');
    const display = Boolean(HTMLAttributes.display);
    return [
      'span',
      mergeAttributes({
        'data-tex': tex,
        'data-display': display ? 'true' : 'false',
        class: 'ec-math-chip',
      }),
      display ? `$$${tex}$$` : `$${tex}$`,
    ];
  },

  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement('span');
      const tex = String(node.attrs.tex || '');
      const display = Boolean(node.attrs.display);
      dom.className = display
        ? 'ec-math-chip ec-math-chip-block'
        : 'ec-math-chip ec-math-chip-inline';
      dom.setAttribute('data-tex', tex);
      dom.setAttribute('data-display', display ? 'true' : 'false');
      dom.setAttribute('contenteditable', 'false');
      dom.title = editor.isEditable ? `Click to edit equation: ${tex}` : tex;
      dom.innerHTML = renderTexToSvgElementHtml(tex, display) || `$${tex}$`;

      dom.addEventListener('click', (ev) => {
        if (!editor.isEditable) return;
        ev.preventDefault();
        ev.stopPropagation();
        this.options.onRequestEdit?.({ tex, display, getPos });
      });

      return { dom };
    };
  },
});

const TEXT_COLOR_SWATCHES = [
  { label: 'Slate', value: '#0F172A' },
  { label: 'Blue', value: '#0D6EFD' },
  { label: 'Red', value: '#DC2626' },
  { label: 'Green', value: '#15803D' },
  { label: 'Orange', value: '#C2410C' },
  { label: 'Purple', value: '#7E22CE' },
];

const HIGHLIGHT_SWATCHES = [
  { label: 'Yellow', value: '#FEF08A' },
  { label: 'Mint', value: '#BBF7D0' },
  { label: 'Sky', value: '#BAE6FD' },
  { label: 'Rose', value: '#FECDD3' },
];

const FONT_SIZE_OPTIONS = ['12px', '14px', '16px', '18px', '22px', '26px'];
const LINE_HEIGHT_OPTIONS = [
  { label: '1.0×', value: '1' },
  { label: '1.2×', value: '1.2' },
  { label: '1.5×', value: '1.5' },
  { label: '1.75×', value: '1.75' },
  { label: '2.0×', value: '2' },
];

interface RichTextEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  disableCopyPaste?: boolean;
  disabled?: boolean;
  compact?: boolean;
  minHeightClass?: string;
  autoFocus?: boolean;
}

export const RichTextEditor: React.FC<RichTextEditorProps> = ({
  value,
  onChange,
  placeholder = 'Write your response here...',
  disableCopyPaste = false,
  disabled = false,
  compact = false,
  minHeightClass,
  autoFocus = false,
}) => {
  const [mathModalOpen, setMathModalOpen] = useState(false);
  const [editingMath, setEditingMath] = useState<{
    tex: string;
    display: boolean;
    pos: number | null;
  }>({ tex: '', display: false, pos: null });
  const [blockedHint, setBlockedHint] = useState<string | null>(null);
  const hintTimerRef = useRef<number | null>(null);
  const lastEmittedRef = useRef<string>(value || '');

  const showBlockedHint = () => {
    setBlockedHint('Copy/paste and drag-drop are disabled by exam policy.');
    if (hintTimerRef.current) window.clearTimeout(hintTimerRef.current);
    hintTimerRef.current = window.setTimeout(() => setBlockedHint(null), 2400);
  };

  useEffect(() => {
    return () => {
      if (hintTimerRef.current) window.clearTimeout(hintTimerRef.current);
    };
  }, []);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: compact ? false : { levels: [2, 3] },
      }),
      Underline,
      Subscript,
      Superscript,
      TextStyle,
      Color.configure({ types: ['textStyle'] }),
      FontSize.configure({ types: ['textStyle'] }),
      LineHeight.configure({ types: ['textStyle'] }),
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      MathFormulaNode.configure({
        onRequestEdit: ({ tex, display, getPos }) => {
          const pos = typeof getPos === 'function' ? getPos() : undefined;
          setEditingMath({ tex, display, pos: typeof pos === 'number' ? pos : null });
          setMathModalOpen(true);
        },
      }),
    ],
    content: sanitizeRichClientHtml(value || ''),
    editable: !disabled,
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        class: `ec-tiptap-prose focus:outline-none ${
          minHeightClass || (compact ? 'min-h-[84px]' : 'min-h-[180px]')
        } px-3.5 py-2.5 text-sm text-slate-900`,
        'data-placeholder': placeholder,
      },
      handleDOMEvents: disableCopyPaste
        ? {
            paste: (_view, event) => {
              event.preventDefault();
              showBlockedHint();
              return true;
            },
            copy: (_view, event) => {
              event.preventDefault();
              showBlockedHint();
              return true;
            },
            cut: (_view, event) => {
              event.preventDefault();
              showBlockedHint();
              return true;
            },
            drop: (_view, event) => {
              event.preventDefault();
              showBlockedHint();
              return true;
            },
            dragstart: (_view, event) => {
              event.preventDefault();
              return true;
            },
            contextmenu: (_view, event) => {
              event.preventDefault();
              return true;
            },
          }
        : undefined,
    },
    onUpdate: ({ editor: ed }) => {
      const html = ed.getHTML();
      const cleaned = html === '<p></p>' ? '' : html;
      lastEmittedRef.current = cleaned;
      onChange(cleaned);
    },
  });

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor) return;
    const normalizedIncoming = sanitizeRichClientHtml(value || '');
    if (normalizedIncoming !== lastEmittedRef.current && normalizedIncoming !== editor.getHTML()) {
      lastEmittedRef.current = normalizedIncoming;
      editor.commands.setContent(normalizedIncoming || '', { emitUpdate: false });
    }
  }, [editor, value]);

  function openNewEquationModal() {
    setEditingMath({ tex: '', display: false, pos: null });
    setMathModalOpen(true);
  }

  function handleInsertEquation(tex: string, display: boolean) {
    if (!editor) return;
    if (editingMath.pos !== null) {
      editor
        .chain()
        .focus()
        .setNodeSelection(editingMath.pos)
        .insertContent({
          type: 'mathFormula',
          attrs: { tex, display },
        })
        .run();
    } else {
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'mathFormula',
          attrs: { tex, display },
        })
        .run();
    }
  }

  const activeTextStyle = editor ? (editor.getAttributes('textStyle') as {
    color?: string;
    fontSize?: string;
    lineHeight?: string;
  }) : {};
  const activeHighlight = editor ? (editor.getAttributes('highlight') as { color?: string }) : {};

  const btnCls = (active: boolean) =>
    `min-h-[34px] min-w-[34px] px-1.5 py-1 rounded-md text-xs font-medium flex items-center justify-center gap-1 transition-colors ${
      active
        ? 'bg-[var(--ec-primary)] text-[var(--ec-on-primary)]'
        : 'text-slate-700 hover:bg-slate-200/80'
    }`;

  return (
    <div
      className={`border rounded-xl overflow-hidden bg-white ${
        disabled ? 'border-slate-200 bg-slate-50 opacity-85' : 'border-slate-300 focus-within:ring-2 focus-within:ring-[var(--ec-primary)]'
      }`}
      onCopy={
        disableCopyPaste
          ? (e) => {
              e.preventDefault();
              showBlockedHint();
            }
          : undefined
      }
      onPaste={
        disableCopyPaste
          ? (e) => {
              e.preventDefault();
              showBlockedHint();
            }
          : undefined
      }
      onCut={
        disableCopyPaste
          ? (e) => {
              e.preventDefault();
              showBlockedHint();
            }
          : undefined
      }
      onContextMenu={
        disableCopyPaste
          ? (e) => {
              e.preventDefault();
            }
          : undefined
      }
    >
      {!disabled && editor && (
        <div className="px-2 py-1.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={btnCls(editor.isActive('bold'))}
            title="Bold"
          >
            <Bold className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={btnCls(editor.isActive('italic'))}
            title="Italic"
          >
            <Italic className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleUnderline().run()}
            className={btnCls(editor.isActive('underline'))}
            title="Underline"
          >
            <UnderlineIcon className="w-3.5 h-3.5" />
          </button>

          <div className="w-px h-5 bg-slate-300 mx-0.5" />

          <button
            type="button"
            onClick={() => editor.chain().focus().toggleSubscript().run()}
            className={btnCls(editor.isActive('subscript'))}
            title="Subscript"
          >
            <SubscriptIcon className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleSuperscript().run()}
            className={btnCls(editor.isActive('superscript'))}
            title="Superscript"
          >
            <SuperscriptIcon className="w-3.5 h-3.5" />
          </button>

          <div className="w-px h-5 bg-slate-300 mx-0.5" />

          {/* Font Size */}
          <select
            aria-label="Font size"
            value={activeTextStyle.fontSize || ''}
            onChange={(e) => {
              const val = e.target.value;
              if (!val) {
                editor.chain().focus().unsetFontSize().run();
              } else {
                editor.chain().focus().setFontSize(val).run();
              }
            }}
            className="h-[34px] px-1.5 rounded-md border border-slate-300 bg-white text-xs text-slate-700 font-medium focus:outline-none focus:ring-1 focus:ring-[var(--ec-primary)]"
            title="Font Size"
          >
            <option value="">Size</option>
            {FONT_SIZE_OPTIONS.map((sz) => (
              <option key={sz} value={sz}>
                {sz}
              </option>
            ))}
          </select>

          {/* Line Spacing */}
          {!compact && (
            <select
              aria-label="Line spacing"
              value={activeTextStyle.lineHeight || ''}
              onChange={(e) => {
                const val = e.target.value;
                if (!val) {
                  editor.chain().focus().unsetLineHeight().run();
                } else {
                  editor.chain().focus().setLineHeight(val).run();
                }
              }}
              className="h-[34px] px-1.5 rounded-md border border-slate-300 bg-white text-xs text-slate-700 font-medium focus:outline-none focus:ring-1 focus:ring-[var(--ec-primary)]"
              title="Line Spacing"
            >
              <option value="">Spacing</option>
              {LINE_HEIGHT_OPTIONS.map((lh) => (
                <option key={lh.value} value={lh.value}>
                  {lh.label}
                </option>
              ))}
            </select>
          )}

          {/* Text Color Swatches */}
          <div className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md border border-slate-200 bg-white">
            <Palette className="w-3.5 h-3.5 text-slate-500" />
            {TEXT_COLOR_SWATCHES.map((sw) => {
              const isSelected = activeTextStyle.color?.toLowerCase() === sw.value.toLowerCase();
              return (
                <button
                  key={sw.value}
                  type="button"
                  onClick={() => editor.chain().focus().setColor(sw.value).run()}
                  title={`Text Color: ${sw.label}`}
                  className={`w-4 h-4 rounded-sm border transition-transform ${
                    isSelected ? 'ring-2 ring-offset-1 ring-slate-900 scale-110' : 'border-slate-300'
                  }`}
                  style={{ backgroundColor: sw.value }}
                />
              );
            })}
            <button
              type="button"
              onClick={() => editor.chain().focus().unsetColor().run()}
              title="Reset Text Color"
              className="w-4 h-4 rounded-sm border border-slate-300 flex items-center justify-center text-slate-500 hover:bg-slate-100"
            >
              <Eraser className="w-2.5 h-2.5" />
            </button>
          </div>

          {/* Highlight Swatches */}
          <div className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md border border-slate-200 bg-white">
            <Highlighter className="w-3.5 h-3.5 text-slate-500" />
            {HIGHLIGHT_SWATCHES.map((sw) => {
              const isSelected = activeHighlight.color?.toLowerCase() === sw.value.toLowerCase();
              return (
                <button
                  key={sw.value}
                  type="button"
                  onClick={() => editor.chain().focus().toggleHighlight({ color: sw.value }).run()}
                  title={`Highlight: ${sw.label}`}
                  className={`w-4 h-4 rounded-sm border transition-transform ${
                    isSelected ? 'ring-2 ring-offset-1 ring-slate-900 scale-110' : 'border-slate-300'
                  }`}
                  style={{ backgroundColor: sw.value }}
                />
              );
            })}
            <button
              type="button"
              onClick={() => editor.chain().focus().unsetHighlight().run()}
              title="Clear Highlight"
              className="w-4 h-4 rounded-sm border border-slate-300 flex items-center justify-center text-slate-500 hover:bg-slate-100"
            >
              <Eraser className="w-2.5 h-2.5" />
            </button>
          </div>

          {!compact && (
            <>
              <div className="w-px h-5 bg-slate-300 mx-0.5" />
              <button
                type="button"
                onClick={() => editor.chain().focus().setTextAlign('left').run()}
                className={btnCls(editor.isActive({ textAlign: 'left' }))}
                title="Align Left"
              >
                <AlignLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => editor.chain().focus().setTextAlign('center').run()}
                className={btnCls(editor.isActive({ textAlign: 'center' }))}
                title="Align Center"
              >
                <AlignCenter className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => editor.chain().focus().setTextAlign('right').run()}
                className={btnCls(editor.isActive({ textAlign: 'right' }))}
                title="Align Right"
              >
                <AlignRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => editor.chain().focus().setTextAlign('justify').run()}
                className={btnCls(editor.isActive({ textAlign: 'justify' }))}
                title="Justify"
              >
                <AlignJustify className="w-3.5 h-3.5" />
              </button>
              <div className="w-px h-5 bg-slate-300 mx-0.5" />
              <button
                type="button"
                onClick={() => editor.chain().focus().toggleBulletList().run()}
                className={btnCls(editor.isActive('bulletList'))}
                title="Bullet List"
              >
                <List className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => editor.chain().focus().toggleOrderedList().run()}
                className={btnCls(editor.isActive('orderedList'))}
                title="Numbered List"
              >
                <ListOrdered className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => editor.chain().focus().toggleCodeBlock().run()}
                className={btnCls(editor.isActive('codeBlock'))}
                title="Code Block"
              >
                <Code className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() =>
                  editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
                }
                className={btnCls(editor.isActive('table'))}
                title="Insert 3x3 Table"
              >
                <TableIcon className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <div className="w-px h-5 bg-slate-300 mx-0.5" />
          <button
            type="button"
            onClick={openNewEquationModal}
            className="min-h-[34px] px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--ec-primary-soft)] text-[var(--ec-primary-text)] hover:brightness-95 flex items-center gap-1.5 transition-all"
            title="Insert Mathematical or Scientific Equation"
          >
            <Sigma className="w-3.5 h-3.5" />
            <span>Insert Equation</span>
          </button>
        </div>
      )}

      <EditorContent editor={editor} />

      {blockedHint && (
        <div className="px-3 py-1.5 bg-amber-50 border-t border-amber-200 text-xs text-amber-800 flex items-center gap-1.5">
          <Ban className="w-3.5 h-3.5 shrink-0" />
          <span>{blockedHint}</span>
        </div>
      )}

      <MathEquationModal
        isOpen={mathModalOpen}
        initialTex={editingMath.tex}
        initialDisplay={editingMath.display}
        onClose={() => setMathModalOpen(false)}
        onInsert={handleInsertEquation}
      />
    </div>
  );
};
