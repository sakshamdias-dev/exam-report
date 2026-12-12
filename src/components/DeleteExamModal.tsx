import React, { useEffect, useState } from 'react';
import { AlertTriangle, BookOpen, CheckCircle2, Trash2, X } from 'lucide-react';
import { deleteExam, fetchExamDeletePreview } from '../lib/api.ts';
import type { Exam, ExamDeletePreview } from '../types.ts';

interface DeleteExamModalProps {
  exam: Exam;
  onClose: () => void;
  onDeleted: (result: { examId: string; driveDeletedCount: number; preservedBankCount: number }) => void;
}

export const DeleteExamModal: React.FC<DeleteExamModalProps> = ({ exam, onClose, onDeleted }) => {
  const [preview, setPreview] = useState<ExamDeletePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(true);
  const [confirmCode, setConfirmCode] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [progress, setProgress] = useState<{ percent: number; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingPreview(true);
    setError(null);
    fetchExamDeletePreview(exam.id)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to inspect exam before deletion');
      })
      .finally(() => {
        if (active) setLoadingPreview(false);
      });
    return () => {
      active = false;
    };
  }, [exam.id]);

  const requiresCodeConfirmation = Boolean(
    preview && (preview.submissions_count > 0 || preview.is_ongoing),
  );
  const codeMatches =
    !requiresCodeConfirmation || confirmCode.trim() === (preview?.exam_code || exam.exam_code);

  async function handleConfirmDelete() {
    if (!preview || deleting || !codeMatches) return;
    setDeleting(true);
    setError(null);
    setProgress({ percent: 20, label: 'Cleaning Google Drive exam & submission folders...' });

    const stageTimer = window.setTimeout(() => {
      setProgress({ percent: 62, label: 'Removing exam records & preserving banked CBT questions...' });
    }, 650);

    try {
      const res = await deleteExam(exam.id, requiresCodeConfirmation ? confirmCode.trim() : undefined);
      window.clearTimeout(stageTimer);
      setProgress({ percent: 100, label: 'Examination deleted cleanly' });
      window.setTimeout(() => {
        onDeleted({
          examId: exam.id,
          driveDeletedCount: res.driveDeletedCount,
          preservedBankCount: res.preservedBankCount,
        });
      }, 350);
    } catch (err) {
      window.clearTimeout(stageTimer);
      setProgress(null);
      setError(err instanceof Error ? err.message : 'Failed to delete examination');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div
      id="deleteExamModal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-exam-modal-title"
      className="fixed inset-0 z-[115] bg-slate-950/65 flex items-center justify-center p-4 ec-backdrop-fade"
    >
      <div className="bg-white w-full max-w-lg rounded-xl border border-slate-200 shadow-2xl overflow-hidden ec-modal-pop">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-red-50/70">
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
            <div className="min-w-0">
              <h2 id="delete-exam-modal-title" className="font-display font-bold text-base text-slate-900 truncate">
                Delete Examination
              </h2>
              <p className="text-xs text-slate-600 truncate">
                {exam.exam_code} · {exam.exam_name}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={deleting}
            onClick={onClose}
            aria-label="Close delete exam dialog"
            className="min-h-[38px] min-w-[38px] rounded-lg hover:bg-white flex items-center justify-center text-slate-500 disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm">
          {loadingPreview ? (
            <div className="space-y-2.5 py-4">
              <div className="h-4 w-2/3 rounded ec-shimmer" />
              <div className="h-16 rounded-lg ec-shimmer" />
            </div>
          ) : error && !preview ? (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>
          ) : preview ? (
            <>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2 text-xs text-slate-700">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Exam Code:</span>
                  <span className="font-mono font-bold text-slate-900">{preview.exam_code}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Submitted / In-Progress Attempts:</span>
                  <span className="font-mono font-bold tabular-nums text-slate-900">
                    {preview.submissions_count}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Schedule Status:</span>
                  <span className={`font-semibold ${preview.is_ongoing ? 'text-red-700' : 'text-slate-800'}`}>
                    {preview.is_ongoing ? 'Currently Ongoing' : 'Not Currently Active'}
                  </span>
                </div>
              </div>

              {preview.is_ongoing && (
                <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-800">
                  <strong>Ongoing Exam Warning:</strong> Candidates may currently be inside the exam room. Deleting will permanently remove all question sets, student submissions, checked sheets, doubts chat logs, and Drive files for this exam.
                </div>
              )}

              {preview.cbt_bank_preserved_count > 0 && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 flex items-start gap-2">
                  <BookOpen className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  <span>
                    <strong>Question Bank Protected:</strong> {preview.cbt_bank_preserved_count} question
                    {preview.cbt_bank_preserved_count === 1 ? '' : 's'} saved to the Question Bank will remain intact for future exams.
                  </span>
                </div>
              )}

              {requiresCodeConfirmation ? (
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    Type exact exam code <span className="font-mono text-red-700">{preview.exam_code}</span> to confirm permanent deletion:
                  </label>
                  <input
                    type="text"
                    value={confirmCode}
                    disabled={deleting}
                    onChange={(e) => setConfirmCode(e.target.value)}
                    placeholder={preview.exam_code}
                    className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm font-mono focus:outline-none focus:border-red-500"
                  />
                </div>
              ) : (
                <p className="text-xs text-slate-600">
                  This exam has no active submissions. Deleting removes its Drive folders (`exams/{preview.exam_code}`, `submissions/{preview.exam_code}`, `checked/{preview.exam_code}`) and exam configuration permanently.
                </p>
              )}

              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>
              )}

              {progress && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium text-slate-700 tabular-nums">
                    <span className="flex items-center gap-1.5">
                      {progress.percent === 100 && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                      <span>{progress.label}</span>
                    </span>
                    <span>{progress.percent}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        progress.percent === 100 ? 'bg-emerald-600' : 'bg-red-600'
                      }`}
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={deleting}
            onClick={onClose}
            className="min-h-[40px] px-4 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loadingPreview || !preview || !codeMatches || deleting}
            onClick={() => void handleConfirmDelete()}
            className="min-h-[40px] px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Trash2 className="w-4 h-4" />
            <span>{deleting ? 'Deleting...' : 'Delete Permanently'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
