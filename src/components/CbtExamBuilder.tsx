import React, { useEffect, useState } from 'react';
import {
  Plus,
  Trash2,
  ChevronDown,
  ChevronUp,
  Sigma,
  Upload,
  Library,
  Search,
  X,
  Image as ImageIcon,
  Video,
  AlertTriangle,
  Bookmark,
  Check,
  Copy,
  ShieldAlert,
} from 'lucide-react';
import {
  apiFetch,
  fileToBase64,
  getAuthorizedFileUrl,
  uploadFileWithProgress,
} from '../lib/api.ts';
import type {
  CbtBankQuestionItem,
  CbtGradingMode,
  CbtMatchPair,
  CbtMediaType,
  CbtOptionItem,
  CbtQuestionType,
  CbtSectionBlueprint,
} from '../types.ts';
import { MathEquationModal } from './MathEquationModal.tsx';
import { MathHtml } from './MathHtml.tsx';
import { RichOptionEditor } from './RichOptionEditor.tsx';
import { RichTextEditor } from './RichTextEditor.tsx';

export interface CbtQuestionDraft {
  id: string;
  question_type: CbtQuestionType;
  prompt_html: string;
  options_json: CbtOptionItem[] | CbtMatchPair[];
  media_url: string | null;
  media_file_id: string | null;
  media_type: CbtMediaType | null;
  shuffle_options: boolean;
  is_in_bank: boolean;
  key: {
    correct_answer_json: {
      option_id?: string;
      option_ids?: string[];
      boolean_val?: boolean;
      match_map?: Record<string, string>;
      accepted_answers?: string[];
      case_sensitive?: boolean;
    };
    grading_mode: CbtGradingMode;
    rubric_html: string;
    model_answer_html: string;
  };
}

export interface CbtSectionDraft {
  id: string;
  section_title: string;
  questions_to_pick: number;
  marks_per_question: number;
  negative_marks: number;
  questions: CbtQuestionDraft[];
}

export function mapBlueprintToDraft(sections: CbtSectionBlueprint[]): CbtSectionDraft[] {
  return sections.map((sec) => ({
    id: sec.id,
    section_title: sec.section_title,
    questions_to_pick: sec.questions_to_pick,
    marks_per_question: sec.marks_per_question,
    negative_marks: sec.negative_marks,
    questions: sec.questions.map((q) => ({
      id: q.id,
      question_type: q.question_type,
      prompt_html: q.prompt_html,
      options_json: q.options_json || [],
      media_url: q.media_url || null,
      media_file_id: q.media_file_id || null,
      media_type: q.media_type || null,
      shuffle_options: q.shuffle_options !== false,
      is_in_bank: Boolean(q.is_in_bank),
      key: {
        correct_answer_json: q.key?.correct_answer_json || {},
        grading_mode: q.key?.grading_mode || 'exact',
        rubric_html: q.key?.rubric_html || '',
        model_answer_html: q.key?.model_answer_html || '',
      },
    })),
  }));
}

export function createEmptyCbtQuestion(type: CbtQuestionType = 'mcq_single'): CbtQuestionDraft {
  const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  if (type === 'mcq_single' || type === 'mcq_multi') {
    const o1 = { id: `opt_${uid}_1`, html: 'Option A' };
    const o2 = { id: `opt_${uid}_2`, html: 'Option B' };
    const o3 = { id: `opt_${uid}_3`, html: 'Option C' };
    const o4 = { id: `opt_${uid}_4`, html: 'Option D' };
    return {
      id: `tmp_q_${uid}`,
      question_type: type,
      prompt_html: '',
      options_json: [o1, o2, o3, o4],
      media_url: null,
      media_file_id: null,
      media_type: null,
      shuffle_options: true,
      is_in_bank: false,
      key: {
        correct_answer_json:
          type === 'mcq_single' ? { option_id: o1.id } : { option_ids: [o1.id] },
        grading_mode: 'exact',
        rubric_html: '',
        model_answer_html: '',
      },
    };
  }
  if (type === 'true_false') {
    return {
      id: `tmp_q_${uid}`,
      question_type: 'true_false',
      prompt_html: '',
      options_json: [],
      media_url: null,
      media_file_id: null,
      media_type: null,
      shuffle_options: false,
      is_in_bank: false,
      key: {
        correct_answer_json: { boolean_val: true },
        grading_mode: 'exact',
        rubric_html: '',
        model_answer_html: '',
      },
    };
  }
  if (type === 'match') {
    const p1: CbtMatchPair = { id: `pair_${uid}_1`, left_html: 'Term 1', right_html: 'Match 1' };
    const p2: CbtMatchPair = { id: `pair_${uid}_2`, left_html: 'Term 2', right_html: 'Match 2' };
    return {
      id: `tmp_q_${uid}`,
      question_type: 'match',
      prompt_html: '<p>Match the following items cleanly:</p>',
      options_json: [p1, p2],
      media_url: null,
      media_file_id: null,
      media_type: null,
      shuffle_options: true,
      is_in_bank: false,
      key: {
        correct_answer_json: { match_map: { [p1.id]: p1.id, [p2.id]: p2.id } },
        grading_mode: 'exact',
        rubric_html: '',
        model_answer_html: '',
      },
    };
  }
  if (type === 'fill_blank') {
    return {
      id: `tmp_q_${uid}`,
      question_type: 'fill_blank',
      prompt_html: '',
      options_json: [],
      media_url: null,
      media_file_id: null,
      media_type: null,
      shuffle_options: false,
      is_in_bank: false,
      key: {
        correct_answer_json: { accepted_answers: [''], case_sensitive: false },
        grading_mode: 'exact',
        rubric_html: '',
        model_answer_html: '',
      },
    };
  }
  return {
    id: `tmp_q_${uid}`,
    question_type: type,
    prompt_html: '',
    options_json: [],
    media_url: null,
    media_file_id: null,
    media_type: null,
    shuffle_options: false,
    is_in_bank: false,
    key: {
      correct_answer_json: {},
      grading_mode: 'exact',
      rubric_html: '',
      model_answer_html: '',
    },
  };
}

export function duplicateCbtQuestion(q: CbtQuestionDraft): CbtQuestionDraft {
  const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const idMap = new Map<string, string>();
  let clonedOptions: CbtOptionItem[] | CbtMatchPair[] = [];

  if (q.question_type === 'match') {
    clonedOptions = (q.options_json as CbtMatchPair[]).map((p, idx) => {
      const nextId = `pair_${uid}_${idx + 1}`;
      idMap.set(p.id, nextId);
      return { ...p, id: nextId };
    });
  } else if (q.question_type === 'mcq_single' || q.question_type === 'mcq_multi') {
    clonedOptions = (q.options_json as CbtOptionItem[]).map((o, idx) => {
      const nextId = `opt_${uid}_${idx + 1}`;
      idMap.set(o.id, nextId);
      return { ...o, id: nextId };
    });
  }

  const prevCorrect = q.key?.correct_answer_json || {};
  const nextCorrect = { ...prevCorrect };
  if (prevCorrect.option_id) {
    nextCorrect.option_id = idMap.get(prevCorrect.option_id) || (clonedOptions[0] as CbtOptionItem | undefined)?.id;
  }
  if (Array.isArray(prevCorrect.option_ids)) {
    nextCorrect.option_ids = prevCorrect.option_ids
      .map((id) => idMap.get(id) || id)
      .filter(Boolean);
  }
  if (prevCorrect.match_map) {
    const mapped: Record<string, string> = {};
    for (const [k, v] of Object.entries(prevCorrect.match_map)) {
      const nk = idMap.get(k) || k;
      const nv = idMap.get(v) || v;
      mapped[nk] = nv;
    }
    nextCorrect.match_map = mapped;
  }
  if (Array.isArray(prevCorrect.accepted_answers)) {
    nextCorrect.accepted_answers = [...prevCorrect.accepted_answers];
  }

  return {
    id: `tmp_q_${uid}`,
    question_type: q.question_type,
    prompt_html: q.prompt_html,
    options_json: clonedOptions,
    media_url: q.media_url,
    media_file_id: q.media_file_id,
    media_type: q.media_type,
    shuffle_options: q.shuffle_options,
    is_in_bank: false,
    key: {
      correct_answer_json: nextCorrect,
      grading_mode: q.key?.grading_mode || 'exact',
      rubric_html: q.key?.rubric_html || '',
      model_answer_html: q.key?.model_answer_html || '',
    },
  };
}

export function createDefaultCbtSection(index = 0): CbtSectionDraft {
  const letter = String.fromCharCode(65 + index);
  return {
    id: `tmp_sec_${Date.now()}_${index}`,
    section_title: `Section ${letter}`,
    questions_to_pick: 1,
    marks_per_question: 1,
    negative_marks: 0,
    questions: [createEmptyCbtQuestion('mcq_single')],
  };
}

const QUESTION_TYPE_LABELS: Record<CbtQuestionType, string> = {
  mcq_single: 'MCQ — Single Choice',
  mcq_multi: 'MCQ — Multiple Select',
  true_false: 'True / False',
  match: 'Match the Following',
  fill_blank: 'Fill in the Blank',
  short_answer: 'Short Answer (Rich Text + Math + Media)',
  long_answer: 'Long Answer (Rich Text + Math + Media)',
};

interface CbtExamBuilderProps {
  examCode: string;
  examClassName: string;
  examSubjectName: string;
  editingExamId: string | null;
  disableCopyPaste: boolean;
  onChangeDisableCopyPaste: (val: boolean) => void;
  sections: CbtSectionDraft[];
  onChangeSections: React.Dispatch<React.SetStateAction<CbtSectionDraft[]>>;
}

export const CbtExamBuilder: React.FC<CbtExamBuilderProps> = ({
  examCode,
  examClassName,
  examSubjectName,
  editingExamId,
  disableCopyPaste,
  onChangeDisableCopyPaste,
  sections,
  onChangeSections,
}) => {
  const [expandedQIds, setExpandedQIds] = useState<Record<string, boolean>>({});
  const [uploadingQId, setUploadingQId] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [builderError, setBuilderError] = useState<string | null>(null);

  // Math equation target for option / match cell
  const [cellMathTarget, setCellMathTarget] = useState<{
    sectionIdx: number;
    qIdx: number;
    kind: 'option' | 'match_left' | 'match_right';
    itemId: string;
  } | null>(null);

  // Bank Importer modal state
  const [bankOpen, setBankOpen] = useState(false);
  const [bankTargetSecIdx, setBankTargetSecIdx] = useState(0);
  const [bankItems, setBankItems] = useState<CbtBankQuestionItem[]>([]);
  const [bankLoading, setBankLoading] = useState(false);
  const [bankSource, setBankSource] = useState<'all' | 'bank' | 'past'>('all');
  const [bankSearch, setBankSearch] = useState('');
  const [bankTypeFilter, setBankTypeFilter] = useState('');
  const [bankClassFilter, setBankClassFilter] = useState('');
  const [bankSubjectFilter, setBankSubjectFilter] = useState('');

  useEffect(() => {
    if (sections.length > 0 && Object.keys(expandedQIds).length === 0) {
      const firstQ = sections[0]?.questions[0];
      if (firstQ) setExpandedQIds({ [firstQ.id]: true });
    }
  }, [sections]);

  async function loadBankQuestions() {
    setBankLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('source', bankSource);
      if (bankSearch.trim()) params.set('search', bankSearch.trim());
      if (bankTypeFilter) params.set('question_type', bankTypeFilter);
      if (bankClassFilter.trim()) params.set('class_name', bankClassFilter.trim());
      if (bankSubjectFilter.trim()) params.set('subject_name', bankSubjectFilter.trim());
      if (editingExamId) params.set('exclude_exam_id', editingExamId);

      const list = await apiFetch<CbtBankQuestionItem[]>(`/api/cbt/bank?${params.toString()}`);
      setBankItems(list);
    } catch (err) {
      setBuilderError(err instanceof Error ? err.message : 'Failed to load question bank');
    } finally {
      setBankLoading(false);
    }
  }

  useEffect(() => {
    if (bankOpen) {
      void loadBankQuestions();
    }
  }, [bankOpen, bankSource, bankTypeFilter]);

  const totalPoolQuestions = sections.reduce((acc, s) => acc + s.questions.length, 0);
  const totalPickedQuestions = sections.reduce(
    (acc, s) => acc + Math.min(s.questions_to_pick, s.questions.length),
    0,
  );
  const totalExamMarks =
    Math.round(
      sections.reduce((acc, s) => acc + Math.max(0, s.questions_to_pick * s.marks_per_question), 0) *
        100,
    ) / 100;

  function updateSection(sIdx: number, updater: (sec: CbtSectionDraft) => CbtSectionDraft) {
    onChangeSections((prev) => prev.map((s, idx) => (idx === sIdx ? updater(s) : s)));
  }

  function updateQuestion(
    sIdx: number,
    qIdx: number,
    updater: (q: CbtQuestionDraft) => CbtQuestionDraft,
  ) {
    updateSection(sIdx, (sec) => ({
      ...sec,
      questions: sec.questions.map((q, idx) => (idx === qIdx ? updater(q) : q)),
    }));
  }

  function changeQuestionType(sIdx: number, qIdx: number, nextType: CbtQuestionType) {
    updateQuestion(sIdx, qIdx, (q) => {
      const fresh = createEmptyCbtQuestion(nextType);
      const keepOpts =
        (q.question_type === 'mcq_single' || q.question_type === 'mcq_multi') &&
        (nextType === 'mcq_single' || nextType === 'mcq_multi')
          ? q.options_json
          : fresh.options_json;
      return {
        ...q,
        question_type: nextType,
        options_json: keepOpts,
        shuffle_options: nextType === 'mcq_single' || nextType === 'mcq_multi' || nextType === 'match',
        key:
          nextType === 'mcq_single' && (keepOpts as CbtOptionItem[])[0]
            ? { ...fresh.key, correct_answer_json: { option_id: (keepOpts as CbtOptionItem[])[0].id } }
            : nextType === 'mcq_multi' && (keepOpts as CbtOptionItem[])[0]
              ? { ...fresh.key, correct_answer_json: { option_ids: [(keepOpts as CbtOptionItem[])[0].id] } }
              : fresh.key,
      };
    });
  }

  async function handleUploadQuestionMedia(
    e: React.ChangeEvent<HTMLInputElement>,
    sIdx: number,
    qIdx: number,
    kind: CbtMediaType,
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const q = sections[sIdx]?.questions[qIdx];
    if (!q) return;

    if (file.size > 15 * 1024 * 1024) {
      setBuilderError('Media attachment exceeds 15 MB limit.');
      return;
    }

    setBuilderError(null);
    setUploadingQId(q.id);
    setUploadProgress(5);
    try {
      const base64Data = await fileToBase64(file);
      const res = await uploadFileWithProgress({
        fileName: file.name,
        mimeType: file.type || (kind === 'image' ? 'image/png' : 'video/mp4'),
        base64Data,
        folderPath: `exams/${examCode}/CBT_QuestionMedia`,
        onProgress: (pct) => setUploadProgress(pct),
      });
      updateQuestion(sIdx, qIdx, (prev) => ({
        ...prev,
        media_file_id: res.fileId,
        media_url: `/api/files/${encodeURIComponent(res.fileId)}/raw`,
        media_type: kind,
      }));
    } catch (err) {
      setBuilderError(err instanceof Error ? err.message : 'Media upload failed');
    } finally {
      setUploadingQId(null);
      setUploadProgress(0);
    }
  }

  function cloneBankItemIntoSection(item: CbtBankQuestionItem) {
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const clonedOptions = Array.isArray(item.options_json)
      ? item.options_json.map((o) => ({ ...o }))
      : [];
    const cloned: CbtQuestionDraft = {
      id: `tmp_q_${uid}`,
      question_type: item.question_type,
      prompt_html: item.prompt_html,
      options_json: clonedOptions as CbtOptionItem[] | CbtMatchPair[],
      media_url: item.media_url || null,
      media_file_id: item.media_file_id || null,
      media_type: item.media_type || null,
      shuffle_options: item.shuffle_options !== false,
      is_in_bank: false,
      key: {
        correct_answer_json: { ...(item.key?.correct_answer_json || {}) },
        grading_mode: item.key?.grading_mode || 'exact',
        rubric_html: item.key?.rubric_html || '',
        model_answer_html: item.key?.model_answer_html || '',
      },
    };
    const targetIdx = Math.min(bankTargetSecIdx, Math.max(0, sections.length - 1));
    updateSection(targetIdx, (sec) => ({
      ...sec,
      questions: [...sec.questions, cloned],
    }));
    setExpandedQIds((prev) => ({ ...prev, [cloned.id]: true }));
    setBankOpen(false);
  }

  return (
    <div className="border-t border-slate-200 pt-5 space-y-5">
      {/* Header & Security Toggle */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-50 border border-slate-200 rounded-xl p-4">
        <div className="space-y-1">
          <h2 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
            CBT Section &amp; Question Pool Builder
          </h2>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 tabular-nums">
            <span>{sections.length} Sections</span>
            <span aria-hidden="true">·</span>
            <span>Pool: {totalPoolQuestions} Questions</span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-[var(--ec-primary-text)]">
              Student Paper: {totalPickedQuestions} Qs · {totalExamMarks} Marks
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 bg-white flex items-center gap-2.5 text-xs font-medium text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={disableCopyPaste}
              onChange={(e) => onChangeDisableCopyPaste(e.target.checked)}
              className="w-4 h-4 accent-[var(--ec-primary)]"
            />
            <ShieldAlert className="w-4 h-4 text-[var(--ec-accent-text)] shrink-0" />
            <span>Lock Copy / Paste / Right-Click</span>
          </label>

          <button
            type="button"
            onClick={() => {
              setBankTargetSecIdx(0);
              setBankClassFilter(examClassName || '');
              setBankSubjectFilter(examSubjectName || '');
              setBankOpen(true);
            }}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[var(--ec-primary)] bg-white hover:bg-[var(--ec-primary-soft)] text-[var(--ec-primary-text)] text-xs font-semibold flex items-center gap-1.5"
          >
            <Library className="w-4 h-4" />
            <span>Import from Bank / Past CBT</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const sec = createDefaultCbtSection(sections.length);
              onChangeSections((prev) => [...prev, sec]);
              if (sec.questions[0]) {
                setExpandedQIds((prev) => ({ ...prev, [sec.questions[0].id]: true }));
              }
            }}
            className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Add Section</span>
          </button>
        </div>
      </div>

      {builderError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 flex items-center justify-between">
          <span>{builderError}</span>
          <button type="button" onClick={() => setBuilderError(null)} className="underline ml-2">
            Dismiss
          </button>
        </div>
      )}

      {/* Sections */}
      <div className="space-y-5">
        {sections.map((sec, sIdx) => {
          const poolShort = sec.questions.length < sec.questions_to_pick;
          const isPooling = sec.questions.length > sec.questions_to_pick;
          return (
            <div
              key={sec.id}
              className="border border-slate-300 rounded-xl overflow-hidden bg-white"
            >
              {/* Section Config Header */}
              <div className="bg-slate-50 border-b border-slate-200 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                    <span className="text-xs font-mono font-bold text-slate-500">
                      S{sIdx + 1}
                    </span>
                    <input
                      type="text"
                      value={sec.section_title}
                      onChange={(e) =>
                        updateSection(sIdx, (prev) => ({ ...prev, section_title: e.target.value }))
                      }
                      placeholder="Section A — Objective MCQs"
                      className="flex-1 min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-[var(--ec-secondary-text)]"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-xs font-medium tabular-nums ${
                        poolShort
                          ? 'text-red-600 font-semibold'
                          : isPooling
                            ? 'text-emerald-700 font-semibold'
                            : 'text-slate-600'
                      }`}
                    >
                      {poolShort
                        ? `Add ${sec.questions_to_pick - sec.questions.length} more question(s)`
                        : isPooling
                          ? `Random Pool: Picking ${sec.questions_to_pick} of ${sec.questions.length}`
                          : `Fixed: ${sec.questions_to_pick} of ${sec.questions.length} Qs`}
                    </span>

                    {sections.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          onChangeSections((prev) => prev.filter((_, idx) => idx !== sIdx))
                        }
                        className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-red-600 flex items-center justify-center"
                        title="Remove Section"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-600 mb-1">
                      Questions to Pick per Student
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={sec.questions_to_pick}
                      onChange={(e) =>
                        updateSection(sIdx, (prev) => ({
                          ...prev,
                          questions_to_pick: Math.max(1, Number(e.target.value || 1)),
                        }))
                      }
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-600 mb-1">
                      Marks per Question
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={0.25}
                      value={sec.marks_per_question}
                      onChange={(e) =>
                        updateSection(sIdx, (prev) => ({
                          ...prev,
                          marks_per_question: Math.max(0, Number(e.target.value || 0)),
                        }))
                      }
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-600 mb-1">
                      Negative Marks (Wrong Objective)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={0.25}
                      value={sec.negative_marks}
                      onChange={(e) =>
                        updateSection(sIdx, (prev) => ({
                          ...prev,
                          negative_marks: Math.max(0, Number(e.target.value || 0)),
                        }))
                      }
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-mono tabular-nums"
                    />
                  </div>
                </div>
              </div>

              {/* Section Questions */}
              <div className="p-4 space-y-3">
                {sec.questions.map((q, qIdx) => {
                  const isOpen = Boolean(expandedQIds[q.id]);
                  const previewText = q.prompt_html
                    .replace(/<[^>]+>/g, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();

                  return (
                    <div
                      key={q.id}
                      className="border border-slate-200 rounded-xl overflow-hidden bg-white"
                    >
                      {/* Question Accordion Header */}
                      <div
                        onClick={() =>
                          setExpandedQIds((prev) => ({ ...prev, [q.id]: !prev[q.id] }))
                        }
                        className="px-4 py-3 bg-slate-50/70 hover:bg-slate-100/70 flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="font-mono text-xs font-bold text-[var(--ec-secondary-text)] shrink-0">
                            Q{qIdx + 1}
                          </span>
                          <span className="text-xs font-medium text-[var(--ec-primary-text)] shrink-0">
                            {QUESTION_TYPE_LABELS[q.question_type].split('—')[0].trim()}
                          </span>
                          <span className="text-xs text-slate-600 truncate">
                            {previewText || 'Untitled question — click to edit'}
                          </span>
                        </div>

                        <div
                          className="flex items-center gap-2 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {q.is_in_bank && (
                            <Bookmark className="w-3.5 h-3.5 text-emerald-600" aria-label="Saved in Question Bank" />
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              const dup = duplicateCbtQuestion(q);
                              updateSection(sIdx, (prev) => {
                                const nextQs = [...prev.questions];
                                nextQs.splice(qIdx + 1, 0, dup);
                                return { ...prev, questions: nextQs };
                              });
                              setExpandedQIds((prev) => ({ ...prev, [dup.id]: true }));
                            }}
                            className="p-1.5 rounded-md text-slate-500 hover:text-[var(--ec-primary-text)] hover:bg-slate-200/70"
                            title="Duplicate Question"
                          >
                            <Copy className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={sec.questions.length <= 1}
                            onClick={() =>
                              updateSection(sIdx, (prev) => ({
                                ...prev,
                                questions: prev.questions.filter((_, idx) => idx !== qIdx),
                              }))
                            }
                            className="p-1.5 rounded-md text-slate-400 hover:text-red-600 disabled:opacity-30"
                            title="Delete Question"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedQIds((prev) => ({ ...prev, [q.id]: !prev[q.id] }))
                            }
                            className="p-1.5 rounded-md text-slate-500 hover:bg-slate-200"
                            aria-label="Toggle question editor"
                          >
                            {isOpen ? (
                              <ChevronUp className="w-4 h-4" />
                            ) : (
                              <ChevronDown className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="p-4 space-y-4 border-t border-slate-200">
                          {/* Type + Bank + Shuffle Row */}
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <select
                                value={q.question_type}
                                onChange={(e) =>
                                  changeQuestionType(sIdx, qIdx, e.target.value as CbtQuestionType)
                                }
                                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800"
                              >
                                {(Object.keys(QUESTION_TYPE_LABELS) as CbtQuestionType[]).map((t) => (
                                  <option key={t} value={t}>
                                    {QUESTION_TYPE_LABELS[t]}
                                  </option>
                                ))}
                              </select>

                              {(q.question_type === 'mcq_single' ||
                                q.question_type === 'mcq_multi' ||
                                q.question_type === 'match') && (
                                <label className="text-xs text-slate-700 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={q.shuffle_options}
                                    onChange={(e) =>
                                      updateQuestion(sIdx, qIdx, (prev) => ({
                                        ...prev,
                                        shuffle_options: e.target.checked,
                                      }))
                                    }
                                    className="w-3.5 h-3.5 accent-[var(--ec-primary)]"
                                  />
                                  <span>Shuffle Options per Student</span>
                                </label>
                              )}
                            </div>

                            <label className="text-xs font-medium text-slate-700 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={q.is_in_bank}
                                onChange={(e) =>
                                  updateQuestion(sIdx, qIdx, (prev) => ({
                                    ...prev,
                                    is_in_bank: e.target.checked,
                                  }))
                                }
                                className="w-3.5 h-3.5 accent-[var(--ec-primary)]"
                              />
                              <Bookmark className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                              <span>Save to Question Bank</span>
                            </label>
                          </div>

                          {/* Rich Prompt Editor */}
                          <div>
                            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                              Question Prompt (supports formatting, tables, code &amp; MathLive equations)
                            </label>
                            <RichTextEditor
                              value={q.prompt_html}
                              onChange={(html) =>
                                updateQuestion(sIdx, qIdx, (prev) => ({ ...prev, prompt_html: html }))
                              }
                              placeholder="Type the question prompt or insert equations..."
                              minHeightClass="min-h-[110px]"
                            />
                          </div>

                          {/* Media Attachment (Image or Video) */}
                          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-slate-700">
                                Question Media Attachment (Optional)
                              </span>
                              <div className="flex flex-wrap items-center gap-2">
                                <label className="min-h-[34px] px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer">
                                  <ImageIcon className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                                  <span>Upload Image</span>
                                  <input
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp"
                                    onChange={(e) => void handleUploadQuestionMedia(e, sIdx, qIdx, 'image')}
                                    className="hidden"
                                  />
                                </label>
                                <label className="min-h-[34px] px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer">
                                  <Video className="w-3.5 h-3.5 text-[var(--ec-accent-text)]" />
                                  <span>Upload Video</span>
                                  <input
                                    type="file"
                                    accept="video/mp4,video/webm"
                                    onChange={(e) => void handleUploadQuestionMedia(e, sIdx, qIdx, 'video')}
                                    className="hidden"
                                  />
                                </label>
                              </div>
                            </div>

                            {uploadingQId === q.id && (
                              <div className="w-full bg-slate-200 h-2 rounded overflow-hidden">
                                <div
                                  className="h-full bg-[var(--ec-primary)] transition-all"
                                  style={{ width: `${uploadProgress}%` }}
                                />
                              </div>
                            )}

                            <div className="flex flex-col sm:flex-row gap-2 items-center">
                              <input
                                type="text"
                                value={q.media_url || ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  updateQuestion(sIdx, qIdx, (prev) => ({
                                    ...prev,
                                    media_url: val || null,
                                    media_type: val
                                      ? /\.(mp4|webm)(\?|$)/i.test(val)
                                        ? 'video'
                                        : prev.media_type || 'image'
                                      : null,
                                  }));
                                }}
                                placeholder="Or paste an external image/video HTTPS URL..."
                                className="flex-1 min-h-[36px] rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                              />
                              {(q.media_url || q.media_file_id) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateQuestion(sIdx, qIdx, (prev) => ({
                                      ...prev,
                                      media_url: null,
                                      media_file_id: null,
                                      media_type: null,
                                    }))
                                  }
                                  className="min-h-[36px] px-2.5 rounded-md border border-red-200 text-xs text-red-600 hover:bg-red-50"
                                >
                                  Clear Media
                                </button>
                              )}
                            </div>

                            {(q.media_file_id || q.media_url) && (
                              <div className="pt-1">
                                {q.media_type === 'video' ? (
                                  <video
                                    controls
                                    src={
                                      q.media_file_id
                                        ? getAuthorizedFileUrl(q.media_file_id)
                                        : q.media_url || undefined
                                    }
                                    className="max-h-44 rounded-lg border border-slate-200 bg-black"
                                  />
                                ) : (
                                  <img
                                    src={
                                      q.media_file_id
                                        ? getAuthorizedFileUrl(q.media_file_id)
                                        : q.media_url || undefined
                                    }
                                    alt="Question diagram"
                                    className="max-h-44 rounded-lg border border-slate-200 object-contain bg-white"
                                  />
                                )}
                              </div>
                            )}
                          </div>

                          {/* Type-Specific Configuration */}
                          {(q.question_type === 'mcq_single' || q.question_type === 'mcq_multi') && (
                            <div className="space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-slate-700">
                                  Options ({q.question_type === 'mcq_single' ? 'Select 1 correct' : 'Check all correct'})
                                </span>
                                {q.question_type === 'mcq_multi' && (
                                  <select
                                    value={q.key.grading_mode}
                                    onChange={(e) =>
                                      updateQuestion(sIdx, qIdx, (prev) => ({
                                        ...prev,
                                        key: {
                                          ...prev.key,
                                          grading_mode: e.target.value as CbtGradingMode,
                                        },
                                      }))
                                    }
                                    className="min-h-[34px] rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium"
                                  >
                                    <option value="exact">Exact Match All-or-Nothing</option>
                                    <option value="partial">Partial Credit (Proportional)</option>
                                  </select>
                                )}
                              </div>

                              {(q.options_json as CbtOptionItem[]).map((opt, oIdx) => {
                                const isCorrect =
                                  q.question_type === 'mcq_single'
                                    ? q.key.correct_answer_json.option_id === opt.id
                                    : (q.key.correct_answer_json.option_ids || []).includes(opt.id);

                                return (
                                  <RichOptionEditor
                                    key={opt.id}
                                    option={opt}
                                    label={String.fromCharCode(65 + oIdx)}
                                    examCode={examCode}
                                    multiSelect={q.question_type === 'mcq_multi'}
                                    isSelectedCorrect={isCorrect}
                                    canRemove={(q.options_json as CbtOptionItem[]).length > 2}
                                    onToggleCorrect={() => {
                                      updateQuestion(sIdx, qIdx, (prev) => {
                                        if (prev.question_type === 'mcq_single') {
                                          return {
                                            ...prev,
                                            key: {
                                              ...prev.key,
                                              correct_answer_json: { option_id: opt.id },
                                            },
                                          };
                                        }
                                        const cur = prev.key.correct_answer_json.option_ids || [];
                                        const next = cur.includes(opt.id)
                                          ? cur.filter((id) => id !== opt.id)
                                          : [...cur, opt.id];
                                        return {
                                          ...prev,
                                          key: {
                                            ...prev.key,
                                            correct_answer_json: { option_ids: next },
                                          },
                                        };
                                      });
                                    }}
                                    onChange={(nextOpt) => {
                                      updateQuestion(sIdx, qIdx, (prev) => ({
                                        ...prev,
                                        options_json: (prev.options_json as CbtOptionItem[]).map((o) =>
                                          o.id === opt.id ? nextOpt : o,
                                        ),
                                      }));
                                    }}
                                    onRemove={() => {
                                      updateQuestion(sIdx, qIdx, (prev) => ({
                                        ...prev,
                                        options_json: (prev.options_json as CbtOptionItem[]).filter(
                                          (o) => o.id !== opt.id,
                                        ),
                                      }));
                                    }}
                                  />
                                );
                              })}

                              <button
                                type="button"
                                onClick={() =>
                                  updateQuestion(sIdx, qIdx, (prev) => ({
                                    ...prev,
                                    options_json: [
                                      ...(prev.options_json as CbtOptionItem[]),
                                      {
                                        id: `opt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                        html: '',
                                      },
                                    ],
                                  }))
                                }
                                className="min-h-[34px] px-3 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>Add Option</span>
                              </button>
                            </div>
                          )}

                          {q.question_type === 'true_false' && (
                            <div className="flex items-center gap-3">
                              <span className="text-xs font-semibold text-slate-700">Correct Answer:</span>
                              {([true, false] as const).map((val) => (
                                <label
                                  key={String(val)}
                                  className={`min-h-[38px] px-4 rounded-lg border text-xs font-semibold flex items-center gap-2 cursor-pointer ${
                                    (q.key.correct_answer_json.boolean_val ?? true) === val
                                      ? 'border-emerald-400 bg-emerald-50 text-emerald-800'
                                      : 'border-slate-300 bg-white text-slate-700'
                                  }`}
                                >
                                  <input
                                    type="radio"
                                    name={`tf_${q.id}`}
                                    checked={(q.key.correct_answer_json.boolean_val ?? true) === val}
                                    onChange={() =>
                                      updateQuestion(sIdx, qIdx, (prev) => ({
                                        ...prev,
                                        key: {
                                          ...prev.key,
                                          correct_answer_json: { boolean_val: val },
                                        },
                                      }))
                                    }
                                    className="w-4 h-4 accent-emerald-600"
                                  />
                                  <span>{val ? 'True' : 'False'}</span>
                                </label>
                              ))}
                            </div>
                          )}

                          {q.question_type === 'match' && (
                            <div className="space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-slate-700">
                                  Matching Pairs (Right column is auto-shuffled per student)
                                </span>
                                <select
                                  value={q.key.grading_mode}
                                  onChange={(e) =>
                                    updateQuestion(sIdx, qIdx, (prev) => ({
                                      ...prev,
                                      key: {
                                        ...prev.key,
                                        grading_mode: e.target.value as CbtGradingMode,
                                      },
                                    }))
                                  }
                                  className="min-h-[34px] rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium"
                                >
                                  <option value="exact">All Pairs Exact</option>
                                  <option value="partial">Partial Credit per Pair</option>
                                </select>
                              </div>

                              {(q.options_json as CbtMatchPair[]).map((pair, pIdx) => (
                                <div key={pair.id} className="grid grid-cols-1 sm:grid-cols-11 gap-2 items-center">
                                  <div className="sm:col-span-5 flex items-center gap-1">
                                    <span className="font-mono text-xs text-slate-500 w-5">{pIdx + 1}.</span>
                                    <input
                                      type="text"
                                      value={pair.left_html}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        updateQuestion(sIdx, qIdx, (prev) => ({
                                          ...prev,
                                          options_json: (prev.options_json as CbtMatchPair[]).map((p) =>
                                            p.id === pair.id ? { ...p, left_html: val } : p,
                                          ),
                                        }));
                                      }}
                                      placeholder="Left prompt"
                                      className="flex-1 min-h-[36px] rounded-md border border-slate-300 px-2.5 text-xs"
                                    />
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setCellMathTarget({
                                          sectionIdx: sIdx,
                                          qIdx,
                                          kind: 'match_left',
                                          itemId: pair.id,
                                        })
                                      }
                                      className="min-h-[34px] px-2 rounded-md border border-slate-300 text-xs text-[var(--ec-primary-text)]"
                                      title="Insert Equation"
                                    >
                                      <Sigma className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                  <div className="hidden sm:flex sm:col-span-1 justify-center text-xs text-slate-400">
                                    →
                                  </div>
                                  <div className="sm:col-span-5 flex items-center gap-1">
                                    <input
                                      type="text"
                                      value={pair.right_html}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        updateQuestion(sIdx, qIdx, (prev) => ({
                                          ...prev,
                                          options_json: (prev.options_json as CbtMatchPair[]).map((p) =>
                                            p.id === pair.id ? { ...p, right_html: val } : p,
                                          ),
                                        }));
                                      }}
                                      placeholder="Correct matching item"
                                      className="flex-1 min-h-[36px] rounded-md border border-slate-300 px-2.5 text-xs"
                                    />
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setCellMathTarget({
                                          sectionIdx: sIdx,
                                          qIdx,
                                          kind: 'match_right',
                                          itemId: pair.id,
                                        })
                                      }
                                      className="min-h-[34px] px-2 rounded-md border border-slate-300 text-xs text-[var(--ec-primary-text)]"
                                      title="Insert Equation"
                                    >
                                      <Sigma className="w-3.5 h-3.5" />
                                    </button>
                                    {(q.options_json as CbtMatchPair[]).length > 2 && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateQuestion(sIdx, qIdx, (prev) => ({
                                            ...prev,
                                            options_json: (prev.options_json as CbtMatchPair[]).filter(
                                              (p) => p.id !== pair.id,
                                            ),
                                          }))
                                        }
                                        className="min-h-[34px] min-w-[34px] rounded-md border border-slate-200 text-slate-400 hover:text-red-600 flex items-center justify-center"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              ))}

                              <button
                                type="button"
                                onClick={() =>
                                  updateQuestion(sIdx, qIdx, (prev) => {
                                    const np: CbtMatchPair = {
                                      id: `pair_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                      left_html: '',
                                      right_html: '',
                                    };
                                    return {
                                      ...prev,
                                      options_json: [...(prev.options_json as CbtMatchPair[]), np],
                                    };
                                  })
                                }
                                className="min-h-[34px] px-3 rounded-md border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>Add Pair</span>
                              </button>
                            </div>
                          )}

                          {q.question_type === 'fill_blank' && (
                            <div className="space-y-2">
                              <label className="block text-xs font-semibold text-slate-700">
                                Accepted Answer Variants (separate multiple acceptable answers with <code className="px-1 bg-slate-100 rounded">|</code> or <code className="px-1 bg-slate-100 rounded">,</code>)
                              </label>
                              <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
                                <input
                                  type="text"
                                  value={(q.key.correct_answer_json.accepted_answers || []).join(' | ')}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    updateQuestion(sIdx, qIdx, (prev) => ({
                                      ...prev,
                                      key: {
                                        ...prev.key,
                                        correct_answer_json: {
                                          ...prev.key.correct_answer_json,
                                          accepted_answers: raw.split(/[|,]/g),
                                        },
                                      },
                                    }));
                                  }}
                                  placeholder="e.g. 9.8 m/s^2 | 9.8 | 9.81"
                                  className="flex-1 min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
                                />
                                <label className="text-xs text-slate-700 flex items-center gap-1.5 cursor-pointer shrink-0">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(q.key.correct_answer_json.case_sensitive)}
                                    onChange={(e) =>
                                      updateQuestion(sIdx, qIdx, (prev) => ({
                                        ...prev,
                                        key: {
                                          ...prev.key,
                                          correct_answer_json: {
                                            ...prev.key.correct_answer_json,
                                            case_sensitive: e.target.checked,
                                          },
                                        },
                                      }))
                                    }
                                    className="w-4 h-4 accent-[var(--ec-primary)]"
                                  />
                                  <span>Case-Sensitive</span>
                                </label>
                              </div>
                            </div>
                          )}

                          {(q.question_type === 'short_answer' || q.question_type === 'long_answer') && (
                            <div className="space-y-4">
                              <div className="space-y-1.5">
                                <label className="block text-xs font-semibold text-slate-700">
                                  Model Answer (Included in Evaluated Q&amp;A Report for Reference)
                                </label>
                                <RichTextEditor
                                  compact
                                  value={q.key.model_answer_html}
                                  onChange={(html) =>
                                    updateQuestion(sIdx, qIdx, (prev) => ({
                                      ...prev,
                                      key: { ...prev.key, model_answer_html: html },
                                    }))
                                  }
                                  placeholder="Optional full model answer with formatted text & equations..."
                                />
                              </div>
                              <div className="space-y-1.5">
                                <label className="block text-xs font-semibold text-slate-700">
                                  Marking Rubric / Examiner Notes (Teacher Only — Never Sent to Students)
                                </label>
                                <RichTextEditor
                                  compact
                                  value={q.key.rubric_html}
                                  onChange={(html) =>
                                    updateQuestion(sIdx, qIdx, (prev) => ({
                                      ...prev,
                                      key: { ...prev.key, rubric_html: html },
                                    }))
                                  }
                                  placeholder="Optional key points or marking scheme..."
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      const nq = createEmptyCbtQuestion('mcq_single');
                      updateSection(sIdx, (prev) => ({
                        ...prev,
                        questions: [...prev.questions, nq],
                      }));
                      setExpandedQIds((prev) => ({ ...prev, [nq.id]: true }));
                    }}
                    className="min-h-[38px] px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-800 flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                    <span>Add Question to {sec.section_title || `Section ${sIdx + 1}`}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setBankTargetSecIdx(sIdx);
                      setBankClassFilter(examClassName || '');
                      setBankSubjectFilter(examSubjectName || '');
                      setBankOpen(true);
                    }}
                    className="min-h-[38px] px-3.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5"
                  >
                    <Library className="w-3.5 h-3.5" />
                    <span>Import Into Section</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Equation Modal for MCQ Options / Match Cells */}
      <MathEquationModal
        isOpen={Boolean(cellMathTarget)}
        onClose={() => setCellMathTarget(null)}
        onInsert={(tex, display) => {
          if (!cellMathTarget) return;
          const token = `<span data-tex="${tex.replace(/"/g, '&quot;')}" data-display="${
            display ? 'true' : 'false'
          }">${display ? `$$${tex}$$` : `$${tex}$`}</span>`;
          updateQuestion(cellMathTarget.sectionIdx, cellMathTarget.qIdx, (prev) => {
            if (cellMathTarget.kind === 'option') {
              return {
                ...prev,
                options_json: (prev.options_json as CbtOptionItem[]).map((o) =>
                  o.id === cellMathTarget.itemId ? { ...o, html: `${o.html ? `${o.html} ` : ''}${token}` } : o,
                ),
              };
            }
            return {
              ...prev,
              options_json: (prev.options_json as CbtMatchPair[]).map((p) => {
                if (p.id !== cellMathTarget.itemId) return p;
                if (cellMathTarget.kind === 'match_left') {
                  return { ...p, left_html: `${p.left_html ? `${p.left_html} ` : ''}${token}` };
                }
                return { ...p, right_html: `${p.right_html ? `${p.right_html} ` : ''}${token}` };
              }),
            };
          });
        }}
      />

      {/* Question Bank & Past CBT Importer Modal */}
      {bankOpen && (
        <div className="fixed inset-0 z-[110] bg-slate-900/60 flex items-center justify-center sm:p-4 ec-backdrop-fade">
          <div className="bg-white w-full h-full sm:h-[86vh] sm:max-w-4xl sm:rounded-xl border border-slate-200 flex flex-col overflow-hidden ec-modal-pop">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                  Import from Question Bank &amp; Past CBTs
                </h3>
                <p className="text-xs text-slate-500">
                  Target section: {sections[bankTargetSecIdx]?.section_title || `Section ${bankTargetSecIdx + 1}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBankOpen(false)}
                className="min-h-[38px] min-w-[38px] rounded-lg hover:bg-slate-200 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Filters Bar */}
            <div className="p-4 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 bg-white">
              <div className="lg:col-span-2 relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={bankSearch}
                  onChange={(e) => setBankSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void loadBankQuestions();
                    }
                  }}
                  placeholder="Search prompt or subject..."
                  className="w-full min-h-[38px] pl-9 pr-3 rounded-lg border border-slate-300 text-xs"
                />
              </div>

              <select
                value={bankSource}
                onChange={(e) => setBankSource(e.target.value as 'all' | 'bank' | 'past')}
                className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
              >
                <option value="all">Bank + Past Exams</option>
                <option value="bank">Saved Bank Only</option>
                <option value="past">Past CBT Exams</option>
              </select>

              <select
                value={bankTypeFilter}
                onChange={(e) => setBankTypeFilter(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
              >
                <option value="">All Question Types</option>
                {(Object.keys(QUESTION_TYPE_LABELS) as CbtQuestionType[]).map((t) => (
                  <option key={t} value={t}>
                    {QUESTION_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => void loadBankQuestions()}
                className="min-h-[38px] px-3 rounded-lg bg-[var(--ec-primary)] text-[var(--ec-on-primary)] text-xs font-semibold"
              >
                Apply Filters
              </button>
            </div>

            <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-3 text-xs">
              <label className="flex items-center gap-1.5">
                <span className="text-slate-500">Class:</span>
                <input
                  type="text"
                  value={bankClassFilter}
                  onChange={(e) => setBankClassFilter(e.target.value)}
                  placeholder="Any"
                  className="w-28 rounded border border-slate-300 px-2 py-1 text-xs bg-white"
                />
              </label>
              <label className="flex items-center gap-1.5">
                <span className="text-slate-500">Subject:</span>
                <input
                  type="text"
                  value={bankSubjectFilter}
                  onChange={(e) => setBankSubjectFilter(e.target.value)}
                  placeholder="Any"
                  className="w-28 rounded border border-slate-300 px-2 py-1 text-xs bg-white"
                />
              </label>
              <span className="ml-auto text-slate-500 tabular-nums">{bankItems.length} item(s)</span>
            </div>

            {/* Bank Results */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#F8F9FA]">
              {bankLoading ? (
                <div className="space-y-3">
                  <div className="h-24 rounded-xl border border-slate-200 ec-shimmer" />
                  <div className="h-24 rounded-xl border border-slate-200 ec-shimmer" />
                </div>
              ) : bankItems.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
                  <AlertTriangle className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                  No reusable questions match your current filters yet.
                </div>
              ) : (
                bankItems.map((item) => (
                  <div
                    key={item.id}
                    className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                  >
                    <div className="space-y-2 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-semibold text-[var(--ec-primary-text)]">
                          {QUESTION_TYPE_LABELS[item.question_type]}
                        </span>
                        {item.is_in_bank && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-emerald-700 font-semibold">Saved Bank</span>
                          </>
                        )}
                        {item.exam_code && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">{item.exam_code}</span>
                          </>
                        )}
                        {(item.class_name || item.subject_name) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{[item.class_name, item.subject_name].filter(Boolean).join(' / ')}</span>
                          </>
                        )}
                      </div>
                      <div className="text-sm text-slate-900">
                        <MathHtml html={item.prompt_html} />
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => cloneBankItemIntoSection(item)}
                        className="min-h-[38px] px-3.5 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Clone Question</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
