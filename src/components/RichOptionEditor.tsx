import React, { useRef, useState } from 'react';
import { ImagePlus, Loader2, Pencil, Trash2, Check } from 'lucide-react';
import { getAuthorizedFileUrl, uploadFileWithProgress } from '../lib/api.ts';
import { compressChatImage } from '../lib/pdfTools.ts';
import type { CbtOptionItem } from '../types.ts';
import { MathHtml } from './MathHtml.tsx';
import { RichTextEditor } from './RichTextEditor.tsx';

interface RichOptionEditorProps {
  option: CbtOptionItem;
  label: string;
  examCode: string;
  isSelectedCorrect: boolean;
  multiSelect: boolean;
  onToggleCorrect: () => void;
  onChange: (next: CbtOptionItem) => void;
  onRemove?: () => void;
  canRemove: boolean;
}

export const RichOptionEditor: React.FC<RichOptionEditorProps> = ({
  option,
  label,
  examCode,
  isSelectedCorrect,
  multiSelect,
  onToggleCorrect,
  onChange,
  onRemove,
  canRemove,
}) => {
  const [editing, setEditing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const imageSrc = option.image_file_id
    ? getAuthorizedFileUrl(option.image_file_id)
    : option.image_url || null;

  async function handleOptionImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const compressed = await compressChatImage(file, 960);
      const res = await uploadFileWithProgress({
        fileName: `opt_${examCode}_${option.id}_${Date.now()}.jpg`,
        mimeType: compressed.mimeType,
        base64Data: compressed.base64Data,
        folderPath: `exams/${examCode}/CBT_Media`,
      });
      onChange({
        ...option,
        image_file_id: res.fileId,
        image_url: res.viewUrl,
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload option image');
    } finally {
      setUploading(false);
    }
  }

  return (
    <div
      className={`rounded-xl border transition-colors ${
        isSelectedCorrect
          ? 'border-emerald-400 bg-emerald-50/40'
          : 'border-slate-200 bg-white'
      }`}
    >
      <div className="px-3 py-2 flex items-start gap-2.5">
        <button
          type="button"
          onClick={onToggleCorrect}
          title={multiSelect ? 'Toggle correct option' : 'Mark as correct option'}
          className={`mt-1 w-6 h-6 shrink-0 flex items-center justify-center border transition-colors ${
            multiSelect ? 'rounded-md' : 'rounded-full'
          } ${
            isSelectedCorrect
              ? 'bg-emerald-600 border-emerald-600 text-white'
              : 'bg-white border-slate-300 text-transparent hover:border-emerald-500'
          }`}
        >
          <Check className="w-3.5 h-3.5" />
        </button>

        <span className="mt-1.5 text-xs font-bold text-slate-500 w-5 shrink-0">{label}.</span>

        <div className="flex-1 min-w-0">
          {editing ? (
            <div className="space-y-2">
              <RichTextEditor
                compact
                autoFocus
                minHeightClass="min-h-[68px]"
                value={option.html || ''}
                onChange={(html) => onChange({ ...option, html })}
                placeholder={`Option ${label} text or equation...`}
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">
                  Tip: Use toolbar for bold, color, highlight, font size, or MathLive equations.
                </span>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="px-2.5 py-1 rounded-md text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <div
              role="button"
              tabIndex={0}
              onClick={() => setEditing(true)}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  setEditing(true);
                }
              }}
              className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-dashed border-slate-200 hover:border-[var(--ec-primary)] hover:bg-slate-50/80 cursor-text transition-colors flex flex-col gap-1.5"
            >
              {option.html ? (
                <MathHtml html={option.html} className="text-sm text-slate-900" />
              ) : (
                <span className="text-xs text-slate-400 italic">
                  {imageSrc ? 'Option image attached (click to add text/equation)' : `Click to edit Option ${label} (text, formula, formatting)...`}
                </span>
              )}
              {imageSrc && (
                <div className="relative inline-flex items-start gap-2 mt-1">
                  <img
                    src={imageSrc}
                    alt={`Option ${label}`}
                    className="max-h-24 rounded-lg border border-slate-200 object-contain bg-white"
                  />
                </div>
              )}
            </div>
          )}

          {imageSrc && editing && (
            <div className="mt-2 flex items-center gap-3">
              <img
                src={imageSrc}
                alt={`Option ${label}`}
                className="max-h-24 rounded-lg border border-slate-200 object-contain bg-white"
              />
              <button
                type="button"
                onClick={() => onChange({ ...option, image_file_id: null, image_url: null })}
                className="px-2 py-1 rounded-md text-xs text-red-600 border border-red-200 hover:bg-red-50"
              >
                Remove Image
              </button>
            </div>
          )}

          {uploadError && (
            <p className="text-xs text-red-600 mt-1">{uploadError}</p>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0 pt-0.5">
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="min-h-[34px] min-w-[34px] px-2 rounded-lg text-xs text-slate-600 hover:bg-slate-100 flex items-center justify-center"
            title={editing ? 'Collapse editor' : 'Edit option text & formulas'}
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleOptionImageUpload}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[34px] min-w-[34px] px-2 rounded-lg text-xs text-slate-600 hover:bg-slate-100 flex items-center justify-center disabled:opacity-50"
            title="Attach Option Image (Diagram / Graph)"
          >
            {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
          </button>

          {imageSrc && !editing && (
            <button
              type="button"
              onClick={() => onChange({ ...option, image_file_id: null, image_url: null })}
              className="min-h-[34px] min-w-[34px] px-2 rounded-lg text-xs text-amber-700 hover:bg-amber-50 flex items-center justify-center"
              title="Remove Option Image"
            >
              ×
            </button>
          )}

          {canRemove && onRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="min-h-[34px] min-w-[34px] px-2 rounded-lg text-xs text-red-600 hover:bg-red-50 flex items-center justify-center"
              title="Delete option"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
