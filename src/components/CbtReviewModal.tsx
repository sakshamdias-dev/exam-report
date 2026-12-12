import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  CheckCircle2,
  AlertCircle,
  Volume2,
  Video,
  FileText,
  Save,
  Filter,
} from 'lucide-react';
import {
  apiFetch,
  fetchFileBase64Cached,
  getAuthorizedFileUrl,
  uploadFileWithProgress,
} from '../lib/api.ts';
import { generateCbtEvaluatedQaPdf } from '../lib/pdfTools.ts';
import type {
  CbtMatchPair,
  CbtOptionItem,
  CbtReviewPayload,
  Exam,
  Submission,
  UserProfile,
} from '../types.ts';
import { MathHtml } from './MathHtml.tsx';

interface CbtReviewModalProps {
  exam: Exam;
  studentId: string;
  currentUser: UserProfile;
  onClose: () => void;
  onSaved: (updated: Submission) => void;
}

function formatDuration(sec?: number | null): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '';
  const total = Math.round(sec);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export const CbtReviewModal: React.FC<CbtReviewModalProps> = ({
  exam,
  studentId,
  currentUser,
  onClose,
  onSaved,
}) => {
  const [review, setReview] = useState<CbtReviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState<{ percent: number; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsReviewOnly, setNeedsReviewOnly] = useState(false);
  const [instLogoDataUrl, setInstLogoDataUrl] = useState<string | null>(null);

  // Per-question draft overrides & remarks
  const [marksDraft, setMarksDraft] = useState<Record<string, string>>({});
  const [remarksDraft, setRemarksDraft] = useState<Record<string, string>>({});

  useEffect(() => {
    const logoFileId = currentUser.institution?.logo_file_id;
    if (!logoFileId) return;
    let cancelled = false;
    fetchFileBase64Cached(logoFileId)
      .then((f) => {
        if (!cancelled) setInstLogoDataUrl(`data:${f.mimeType || 'image/png'};base64,${f.base64Data}`);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentUser.institution?.logo_file_id]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiFetch<CbtReviewPayload>(
      `/api/exams/${encodeURIComponent(exam.id)}/cbt-review/${encodeURIComponent(studentId)}`,
    )
      .then((payload) => {
        if (!active) return;
        setReview(payload);
        const mMap: Record<string, string> = {};
        const rMap: Record<string, string> = {};
        for (const item of payload.items) {
          const val =
            item.response?.manual_marks_awarded !== null &&
            item.response?.manual_marks_awarded !== undefined
              ? item.response.manual_marks_awarded
              : item.response?.auto_marks_awarded;
          mMap[item.question.id] = val !== null && val !== undefined ? String(val) : '0';
          rMap[item.question.id] = item.response?.teacher_remarks || '';
        }
        setMarksDraft(mMap);
        setRemarksDraft(rMap);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load CBT submission');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [exam.id, studentId]);

  const liveTotalMarks = useMemo(() => {
    if (!review) return 0;
    let sum = 0;
    for (const item of review.items) {
      const raw = marksDraft[item.question.id];
      const num = raw !== undefined && raw !== '' && Number.isFinite(Number(raw))
        ? Number(raw)
        : item.effective_marks;
      sum += num;
    }
    return Math.round(sum * 100) / 100;
  }, [review, marksDraft]);

  const displayedItems = useMemo(() => {
    if (!review) return [];
    if (!needsReviewOnly) return review.items;
    return review.items.filter(
      (item) =>
        item.response?.needs_manual_review ||
        item.question.question_type === 'short_answer' ||
        item.question.question_type === 'long_answer' ||
        Boolean(item.response?.audio_file_id) ||
        Boolean(item.response?.screen_rec_file_id),
    );
  }, [review, needsReviewOnly]);

  async function handleSaveAndGeneratePdf() {
    if (!review || saving) return;
    setSaving(true);
    setError(null);
    setSaveProgress({ percent: 5, label: 'Generating Evaluated Q&A PDF...' });
    try {
      const updatedItems = review.items.map((item) => {
        const raw = marksDraft[item.question.id];
        const parsed =
          raw !== undefined && raw.trim() !== '' && Number.isFinite(Number(raw))
            ? Number(raw)
            : item.effective_marks;
        const remark = (remarksDraft[item.question.id] || '').trim() || null;
        return {
          ...item,
          effective_marks: parsed,
          response: item.response
            ? {
                ...item.response,
                manual_marks_awarded: parsed,
                teacher_remarks: remark,
                needs_manual_review: false,
              }
            : null,
        };
      });

      const updatedReview: CbtReviewPayload = {
        ...review,
        items: updatedItems,
        total_awarded_marks: liveTotalMarks,
      };

      // Generate Final Q&A PDF directly (no separate cover sheet) and upload to Drive
      let checkedSheetFileId: string | null = review.submission.checked_sheet_file_id || null;
      const pdfResult = await generateCbtEvaluatedQaPdf({
        review: updatedReview,
        evaluatorName: currentUser.full_name,
        institutionName: currentUser.institution?.name || 'Examination Centre',
        institutionLogoDataUrl: instLogoDataUrl,
        onProgress: (pct, stage) => {
          setSaveProgress({ percent: Math.round(pct * 0.5), label: stage });
        },
      });

      setSaveProgress({ percent: 52, label: 'Uploading Evaluated Q&A PDF...' });
      const uploadRes = await uploadFileWithProgress({
        fileName: pdfResult.fileName,
        mimeType: 'application/pdf',
        base64Data: pdfResult.base64Data,
        folderPath: `exams/${exam.exam_code}/CBT_Evaluated_PDFs`,
        onProgress: (pct) => {
          setSaveProgress({
            percent: 52 + Math.round(pct * 0.38),
            label: `Uploading Evaluated Q&A PDF (${pct}%)...`,
          });
        },
      });
      checkedSheetFileId = uploadRes.fileId;

      setSaveProgress({ percent: 94, label: 'Saving finalized grades...' });
      const gradesPayload = review.items.map((item) => {
        const raw = marksDraft[item.question.id];
        const num =
          raw !== undefined && raw.trim() !== '' && Number.isFinite(Number(raw))
            ? Number(raw)
            : item.effective_marks;
        return {
          question_id: item.question.id,
          manual_marks_awarded: num,
          teacher_remarks: (remarksDraft[item.question.id] || '').trim() || null,
        };
      });

      const savedSub = await apiFetch<Submission>(
        `/api/exams/${encodeURIComponent(exam.id)}/cbt-review/${encodeURIComponent(studentId)}`,
        {
          method: 'POST',
          body: JSON.stringify({
            grades: gradesPayload,
            checked_sheet_file_id: checkedSheetFileId,
          }),
        },
      );

      setSaveProgress({ percent: 100, label: 'Saved & Q&A PDF attached' });
      onSaved(savedSub);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save CBT review');
    } finally {
      setSaving(false);
      window.setTimeout(() => setSaveProgress(null), 600);
    }
  }

  return (
    <div className="fixed inset-0 z-[105] bg-slate-900/65 flex items-center justify-center sm:p-4 ec-backdrop-fade">
      <div className="bg-[#F8F9FA] w-full h-full sm:h-[92vh] sm:max-w-5xl sm:rounded-xl border border-slate-200 flex flex-col overflow-hidden ec-modal-pop">
        {/* Header */}
        <header className="bg-white px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 className="font-display font-bold text-lg text-[var(--ec-secondary-text)] truncate">
              CBT Hybrid Review · {review?.student.full_name || 'Candidate'}
            </h2>
            <p className="text-xs text-slate-500 tabular-nums">
              {exam.exam_code}
              {review?.student.candidate_or_staff_id
                ? ` · ${review.student.candidate_or_staff_id}`
                : ''}
              {review
                ? ` · Score: ${liveTotalMarks} / ${review.total_possible_marks} · Needs Review: ${review.needs_review_count}`
                : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={needsReviewOnly}
                onChange={(e) => setNeedsReviewOnly(e.target.checked)}
                className="w-3.5 h-3.5 accent-[var(--ec-primary)]"
              />
              <Filter className="w-3.5 h-3.5 text-[var(--ec-accent-text)]" />
              <span>Needs Review Only</span>
            </label>

            <button
              type="button"
              disabled={loading || saving || !review}
              onClick={() => void handleSaveAndGeneratePdf()}
              className="min-h-[40px] px-4 py-2 rounded-lg ec-btn-gradient-primary text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'Generating Q&A PDF...' : 'Save Grades & Generate Q&A PDF'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] min-w-[40px] rounded-lg border border-slate-200 hover:bg-slate-100 flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </header>

        {saveProgress && (
          <div className="bg-slate-50 border-b border-slate-200 px-5 py-2.5 space-y-1 shrink-0">
            <div className="flex items-center justify-between text-xs font-medium text-slate-700 tabular-nums">
              <span>{saveProgress.label}</span>
              <span>{saveProgress.percent}%</span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
              <div
                className="h-full bg-[var(--ec-primary)] transition-all duration-150"
                style={{ width: `${saveProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="mx-5 mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
            {error}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {loading ? (
            <div className="space-y-3">
              <div className="h-36 rounded-xl bg-white border border-slate-200 ec-shimmer" />
              <div className="h-36 rounded-xl bg-white border border-slate-200 ec-shimmer" />
            </div>
          ) : !review ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
              Unable to load CBT review data.
            </div>
          ) : displayedItems.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
              No questions require manual review under this filter. Uncheck &ldquo;Needs Review Only&rdquo; to see all auto-graded items.
            </div>
          ) : (
            displayedItems.map((item) => {
              const q = item.question;
              const resp = item.response;
              const rj = resp?.response_json || {};
              const qIdx = review.items.findIndex((x) => x.question.id === q.id);

              return (
                <div
                  key={q.id}
                  className={`bg-white border rounded-xl p-4 sm:p-5 space-y-4 ${
                    resp?.needs_manual_review ? 'border-amber-300' : 'border-slate-200'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-bold text-[var(--ec-secondary-text)]">
                        Q{qIdx + 1}
                      </span>
                      <span className="text-slate-500">·</span>
                      <span className="font-medium text-slate-700">{item.section.section_title}</span>
                      <span className="text-slate-500">·</span>
                      <span className="uppercase font-mono text-[11px] text-slate-500">
                        {q.question_type.replace('_', ' ')}
                      </span>
                      {resp?.needs_manual_review ? (
                        <span className="text-amber-700 font-semibold flex items-center gap-1 ml-1">
                          <AlertCircle className="w-3.5 h-3.5" />
                          Needs Review
                        </span>
                      ) : (
                        <span className="text-emerald-700 font-semibold flex items-center gap-1 ml-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Graded
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      Max Marks: {item.section.marks_per_question}
                      {item.section.negative_marks > 0
                        ? ` · Negative: -${item.section.negative_marks}`
                        : ''}
                    </span>
                  </div>

                  {/* Question Prompt + Media */}
                  <div className="space-y-2">
                    <div className="text-sm font-medium text-slate-900">
                      <MathHtml html={q.prompt_html} />
                    </div>
                    {(q.media_file_id || q.media_url) && (
                      <div>
                        {q.media_type === 'video' ? (
                          <video
                            controls
                            src={
                              q.media_file_id
                                ? getAuthorizedFileUrl(q.media_file_id)
                                : q.media_url || undefined
                            }
                            className="max-h-48 rounded-lg border border-slate-200 bg-black"
                          />
                        ) : (
                          <img
                            src={
                              q.media_file_id
                                ? getAuthorizedFileUrl(q.media_file_id)
                                : q.media_url || undefined
                            }
                            alt="Question attachment"
                            className="max-h-48 rounded-lg border border-slate-200 object-contain"
                          />
                        )}
                      </div>
                    )}
                  </div>

                  {/* Student Response vs Correct Answer */}
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2.5 text-sm">
                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Student Response
                    </div>

                    {q.question_type === 'mcq_single' && (
                      <div className="space-y-1.5">
                        {(q.options_json as CbtOptionItem[]).map((opt, oIdx) => {
                          const selected = rj.option_id === opt.id;
                          const correct = q.key.correct_answer_json.option_id === opt.id;
                          const optImgSrc = opt.image_file_id
                            ? getAuthorizedFileUrl(opt.image_file_id)
                            : opt.image_url || null;
                          return (
                            <div
                              key={opt.id}
                              className={`px-3 py-2 rounded-lg border text-xs flex items-start justify-between gap-2 ${
                                selected && correct
                                  ? 'border-emerald-400 bg-emerald-50 text-emerald-900'
                                  : selected && !correct
                                    ? 'border-red-300 bg-red-50 text-red-900'
                                    : correct
                                      ? 'border-emerald-300 bg-white text-emerald-800'
                                      : 'border-slate-200 bg-white text-slate-700'
                              }`}
                            >
                              <div className="flex items-start gap-2 min-w-0 flex-1">
                                <span className="font-mono font-bold mt-0.5">
                                  {String.fromCharCode(65 + oIdx)}.
                                </span>
                                <div className="min-w-0 flex-1 space-y-1.5">
                                  {opt.html && <MathHtml html={opt.html} />}
                                  {optImgSrc && (
                                    <img
                                      src={optImgSrc}
                                      alt={`Option ${String.fromCharCode(65 + oIdx)}`}
                                      className="max-h-28 rounded border border-slate-200 bg-white object-contain"
                                    />
                                  )}
                                </div>
                              </div>
                              <div className="text-[11px] font-semibold shrink-0">
                                {selected && 'Selected'}
                                {selected && correct && ' · '}
                                {correct && 'Key'}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {q.question_type === 'mcq_multi' && (
                      <div className="space-y-1.5">
                        {(q.options_json as CbtOptionItem[]).map((opt, oIdx) => {
                          const selected = (rj.option_ids || []).includes(opt.id);
                          const correct = (q.key.correct_answer_json.option_ids || []).includes(opt.id);
                          const optImgSrc = opt.image_file_id
                            ? getAuthorizedFileUrl(opt.image_file_id)
                            : opt.image_url || null;
                          return (
                            <div
                              key={opt.id}
                              className={`px-3 py-2 rounded-lg border text-xs flex items-start justify-between gap-2 ${
                                selected && correct
                                  ? 'border-emerald-400 bg-emerald-50 text-emerald-900'
                                  : selected && !correct
                                    ? 'border-red-300 bg-red-50 text-red-900'
                                    : correct
                                      ? 'border-emerald-300 bg-white text-emerald-800'
                                      : 'border-slate-200 bg-white text-slate-700'
                              }`}
                            >
                              <div className="flex items-start gap-2 min-w-0 flex-1">
                                <span className="font-mono font-bold mt-0.5">
                                  {String.fromCharCode(65 + oIdx)}.
                                </span>
                                <div className="min-w-0 flex-1 space-y-1.5">
                                  {opt.html && <MathHtml html={opt.html} />}
                                  {optImgSrc && (
                                    <img
                                      src={optImgSrc}
                                      alt={`Option ${String.fromCharCode(65 + oIdx)}`}
                                      className="max-h-28 rounded border border-slate-200 bg-white object-contain"
                                    />
                                  )}
                                </div>
                              </div>
                              <div className="text-[11px] font-semibold shrink-0">
                                {selected ? 'Checked' : ''}
                                {selected && correct ? ' · ' : ''}
                                {correct ? 'Key' : ''}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {q.question_type === 'true_false' && (
                      <div className="flex flex-wrap gap-4 text-xs">
                        <span>
                          Selected:{' '}
                          <strong className="text-slate-900">
                            {rj.boolean_val === true
                              ? 'True'
                              : rj.boolean_val === false
                                ? 'False'
                                : 'Not Attempted'}
                          </strong>
                        </span>
                        <span>
                          Correct Key:{' '}
                          <strong className="text-emerald-700">
                            {q.key.correct_answer_json.boolean_val ? 'True' : 'False'}
                          </strong>
                        </span>
                      </div>
                    )}

                    {q.question_type === 'match' && (
                      <div className="space-y-1.5 text-xs">
                        {(q.options_json as CbtMatchPair[]).map((pair, pIdx) => {
                          const rightLookup = new Map((rj.right_order || []).map((r) => [r.id, r.html]));
                          const chosenId = rj.match_map?.[pair.id];
                          const chosenHtml = chosenId ? rightLookup.get(chosenId) : null;
                          return (
                            <div
                              key={pair.id}
                              className="p-2 rounded border border-slate-200 bg-white flex flex-wrap items-center gap-2"
                            >
                              <span className="font-mono font-bold">{pIdx + 1}.</span>
                              <MathHtml html={pair.left_html} />
                              <span className="text-slate-400">→</span>
                              <span className="font-medium text-slate-800">
                                {chosenHtml ? <MathHtml html={chosenHtml} /> : <em>Unmatched</em>}
                              </span>
                              <span className="ml-auto text-emerald-700">
                                Key: <MathHtml html={pair.right_html} className="inline" />
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {q.question_type === 'fill_blank' && (
                      <div className="space-y-1 text-xs">
                        <p>
                          Student Entry:{' '}
                          <strong className="font-mono text-slate-900">
                            {rj.blank_text?.trim() || 'Not Attempted'}
                          </strong>
                        </p>
                        <p className="text-emerald-700">
                          Accepted Variants:{' '}
                          <span className="font-mono">
                            {(q.key.correct_answer_json.accepted_answers || []).join(' | ')}
                          </span>
                        </p>
                      </div>
                    )}

                    {(q.question_type === 'short_answer' || q.question_type === 'long_answer') && (
                      <div className="space-y-2">
                        {resp?.answer_html?.trim() ? (
                          <div className="p-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900">
                            <MathHtml html={resp.answer_html} />
                          </div>
                        ) : (
                          <p className="text-xs italic text-slate-500">No text response submitted.</p>
                        )}
                        {q.key.rubric_html && (
                          <div className="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50/40 text-xs">
                            <span className="font-semibold text-emerald-800 block mb-1">
                              Reference Rubric:
                            </span>
                            <MathHtml html={q.key.rubric_html} />
                          </div>
                        )}
                      </div>
                    )}

                    {/* Voice Note & Screen Recording Inline Playback */}
                    {(resp?.audio_file_id || resp?.screen_rec_file_id) && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-200">
                        {resp.audio_file_id && (
                          <div className="bg-white border border-slate-200 rounded-lg p-2.5 space-y-1.5">
                            <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                              <Volume2 className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                              <span className="truncate">
                                {resp.audio_file_name || 'Voice Note'}
                                {resp.audio_duration_sec
                                  ? ` (${formatDuration(resp.audio_duration_sec)})`
                                  : ''}
                              </span>
                            </div>
                            <audio
                              controls
                              preload="metadata"
                              src={getAuthorizedFileUrl(resp.audio_file_id)}
                              className="w-full h-9"
                            />
                          </div>
                        )}

                        {resp.screen_rec_file_id && (
                          <div className="bg-white border border-slate-200 rounded-lg p-2.5 space-y-1.5">
                            <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                              <Video className="w-3.5 h-3.5 text-[var(--ec-accent-text)]" />
                              <span className="truncate">
                                {resp.screen_rec_file_name || 'Screen Recording'}
                                {resp.screen_rec_duration_sec
                                  ? ` (${formatDuration(resp.screen_rec_duration_sec)})`
                                  : ''}
                              </span>
                            </div>
                            <video
                              controls
                              preload="metadata"
                              src={getAuthorizedFileUrl(resp.screen_rec_file_id)}
                              className="w-full max-h-44 rounded bg-black"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Marks & Remarks Controls */}
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                    <div className="sm:col-span-3">
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Marks Awarded
                      </label>
                      <input
                        type="number"
                        step={0.25}
                        min={-Math.abs(item.section.negative_marks || 0)}
                        max={item.section.marks_per_question}
                        value={marksDraft[q.id] ?? '0'}
                        onChange={(e) =>
                          setMarksDraft((prev) => ({ ...prev, [q.id]: e.target.value }))
                        }
                        className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm font-mono font-bold tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-9">
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Teacher Remarks (Optional)
                      </label>
                      <input
                        type="text"
                        value={remarksDraft[q.id] || ''}
                        onChange={(e) =>
                          setRemarksDraft((prev) => ({ ...prev, [q.id]: e.target.value }))
                        }
                        placeholder="Add feedback or deduction note for this question..."
                        className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-xs"
                      />
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer Info */}
        {review?.submission.checked_sheet_file_id && (
          <div className="bg-white border-t border-slate-200 px-5 py-2.5 flex items-center justify-between text-xs text-slate-600 shrink-0">
            <span className="flex items-center gap-1.5 text-emerald-700 font-medium">
              <FileText className="w-4 h-4" />
              Evaluated Q&amp;A PDF is attached in Drive
            </span>
            <a
              href={getAuthorizedFileUrl(review.submission.checked_sheet_file_id, true)}
              download
              className="text-[var(--ec-primary-text)] font-semibold hover:underline"
            >
              Download Current Q&amp;A PDF
            </a>
          </div>
        )}
      </div>
    </div>
  );
};
