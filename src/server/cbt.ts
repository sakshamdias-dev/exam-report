import crypto from 'node:crypto';
import { getSigningSecret } from './auth.ts';
import {
  fisherYatesShuffle,
  getExamById,
  getOrCreateSubmission,
  getSqlite,
  getSupabaseAdmin,
  isMissingColumnError,
  isMissingRelationError,
  isSupabaseConfigured,
  mapSupabaseSubmission,
  parseJsonSafe,
  sanitizeAssetUrl,
} from './db.ts';
import type {
  CbtBankQuestionItem,
  CbtCorrectAnswerPayload,
  CbtGradingMode,
  CbtMatchPair,
  CbtMediaType,
  CbtOptionItem,
  CbtQuestionKey,
  CbtQuestionType,
  CbtQuestionWithKey,
  CbtResponseRecord,
  CbtReviewPayload,
  CbtReviewQuestionEntry,
  CbtSection,
  CbtSectionBlueprint,
  CbtStudentResponsePayload,
  CbtStudentSessionPayload,
  CbtStudentSessionQuestion,
  Exam,
  Submission,
  UserProfile,
} from '../types.ts';

// --- Zero-Dependency Server HTML & Media URL Sanitization ---

function sanitizeInlineStyle(styleValue: string): string {
  const safeParts: string[] = [];
  const decls = styleValue.split(';');
  for (const decl of decls) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (!val || /url\(|expression\(|javascript:|vbscript:|@import|behavior:/i.test(val)) continue;
    if (prop === 'color' || prop === 'background-color') {
      if (/^(#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(0|1|0?\.\d+)\s*\)|[a-z]{3,20}|transparent)$/i.test(val)) {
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

export function sanitizeRichHtml(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let html = raw.trim();
  if (!html) return '';

  // Remove dangerous block tags and their inner content
  html = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, '')
    .replace(/<embed\b[^>]*>[\s\S]*?<\/embed>/gi, '')
    .replace(/<form\b[^>]*>[\s\S]*?<\/form>/gi, '')
    .replace(/<\/?(script|style|iframe|object|embed|link|meta|base|form|input|button|textarea|select)\b[^>]*>/gi, '');

  // Strip event handlers (onclick=, onload=, onerror=, etc.)
  html = html.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Whitelist safe inline style rules (color, background-color, font-size, text-align, line-height)
  html = html.replace(
    /\s+style\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (_full, _quoted: string, dVal?: string, sVal?: string) => {
      const clean = sanitizeInlineStyle(dVal ?? sVal ?? '');
      return clean ? ` style="${clean.replace(/"/g, '&quot;')}"` : '';
    },
  );

  // Strip javascript:, vbscript:, or unsafe data: URLs in href/src/xlink:href
  html = html.replace(
    /\s+(href|src|xlink:href)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (_full, attr: string, _quoted: string, dVal?: string, sVal?: string, uVal?: string) => {
      const val = (dVal ?? sVal ?? uVal ?? '').trim();
      const lower = val.toLowerCase().replace(/[\s\u0000-\u001f]+/g, '');
      if (
        lower.startsWith('javascript:') ||
        lower.startsWith('vbscript:') ||
        (lower.startsWith('data:') && !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(val))
      ) {
        return ` ${attr}="#"`;
      }
      return ` ${attr}="${val.replace(/"/g, '&quot;')}"`;
    },
  );

  return html;
}

export function sanitizeCbtMediaUrl(raw: unknown): string | null {
  return sanitizeAssetUrl(raw);
}

function roundScore(val: number): number {
  return Math.round(val * 100) / 100;
}

export function makeOpaqueMatchRightId(
  examId: string,
  studentId: string,
  questionId: string,
  pairId: string,
): string {
  return `mr_${crypto
    .createHmac('sha256', getSigningSecret())
    .update(`cbt-match:${examId}:${studentId}:${questionId}:${pairId}`)
    .digest('hex')
    .slice(0, 14)}`;
}

function isValidCbtQuestionType(val: unknown): val is CbtQuestionType {
  return (
    val === 'mcq_single' ||
    val === 'mcq_multi' ||
    val === 'true_false' ||
    val === 'match' ||
    val === 'fill_blank' ||
    val === 'short_answer' ||
    val === 'long_answer'
  );
}

function isObjectiveType(t: CbtQuestionType): boolean {
  return t === 'mcq_single' || t === 'mcq_multi' || t === 'true_false' || t === 'match' || t === 'fill_blank';
}

function sanitizeOptionsJson(qType: CbtQuestionType, raw: unknown): CbtOptionItem[] | CbtMatchPair[] {
  const arr = parseJsonSafe<unknown[]>(raw, []);
  if (!Array.isArray(arr)) return [];
  if (qType === 'match') {
    return arr
      .map((item, idx) => {
        const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return {
          id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `p_${idx + 1}`,
          left_html: sanitizeRichHtml(obj.left_html ?? ''),
          right_html: sanitizeRichHtml(obj.right_html ?? ''),
        };
      })
      .filter((p) => p.left_html || p.right_html);
  }
  return arr
    .map((item, idx) => {
      const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const rawId = typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim()
        : typeof obj.option_id === 'string' && obj.option_id.trim()
          ? obj.option_id.trim()
          : `opt_${idx + 1}`;
      const imageFileId =
        typeof obj.image_file_id === 'string' && obj.image_file_id.trim()
          ? obj.image_file_id.trim()
          : typeof obj.image_drive_id === 'string' && obj.image_drive_id.trim()
            ? obj.image_drive_id.trim()
            : null;
      const imageUrl =
        sanitizeCbtMediaUrl(obj.image_url) ||
        (imageFileId ? `/api/files/${encodeURIComponent(imageFileId)}/raw` : null);
      return {
        id: rawId,
        html: sanitizeRichHtml(obj.html ?? ''),
        ...(imageFileId ? { image_file_id: imageFileId } : {}),
        ...(imageUrl ? { image_url: imageUrl } : {}),
      };
    })
    .filter((o) => Boolean(o.html || o.image_file_id || o.image_url));
}

function sanitizeCorrectAnswer(qType: CbtQuestionType, raw: unknown): CbtCorrectAnswerPayload {
  const obj = parseJsonSafe<Record<string, unknown>>(raw, {});
  if (qType === 'mcq_single') {
    return { option_id: typeof obj.option_id === 'string' ? obj.option_id : '' };
  }
  if (qType === 'mcq_multi') {
    const ids = Array.isArray(obj.option_ids) ? obj.option_ids.map(String).filter(Boolean) : [];
    return { option_ids: Array.from(new Set(ids)) };
  }
  if (qType === 'true_false') {
    return { boolean_val: obj.boolean_val === false ? false : true };
  }
  if (qType === 'match') {
    const map: Record<string, string> = {};
    if (obj.match_map && typeof obj.match_map === 'object') {
      for (const [k, v] of Object.entries(obj.match_map as Record<string, unknown>)) {
        if (typeof v === 'string' && v.trim()) map[k] = v.trim();
      }
    }
    return { match_map: map };
  }
  if (qType === 'fill_blank') {
    const rawArr = Array.isArray(obj.accepted_answers)
      ? obj.accepted_answers.map(String)
      : typeof obj.accepted_answers === 'string'
        ? obj.accepted_answers.split(/[|,]/g)
        : [];
    const cleaned = Array.from(new Set(rawArr.map((s) => s.trim()).filter(Boolean)));
    return {
      accepted_answers: cleaned,
      case_sensitive: Boolean(obj.case_sensitive),
    };
  }
  return {};
}

function mapCbtSectionRow(r: Record<string, unknown>): CbtSection {
  return {
    id: String(r.id),
    exam_id: r.exam_id ? String(r.exam_id) : undefined,
    section_title: String(r.section_title || 'Section'),
    sort_order: Number(r.sort_order ?? 0),
    questions_to_pick: Math.max(1, Number(r.questions_to_pick ?? 1)),
    marks_per_question: Number(r.marks_per_question ?? 1),
    negative_marks: Math.max(0, Number(r.negative_marks ?? 0)),
    created_at: r.created_at ? String(r.created_at) : undefined,
  };
}

function mapCbtQuestionRow(r: Record<string, unknown>, keyRow?: Record<string, unknown> | null): CbtQuestionWithKey {
  const qType: CbtQuestionType = isValidCbtQuestionType(r.question_type) ? r.question_type : 'mcq_single';
  const mediaType: CbtMediaType | null =
    r.media_type === 'image' || r.media_type === 'video' ? r.media_type : null;
  const gradingMode: CbtGradingMode = keyRow?.grading_mode === 'partial' ? 'partial' : 'exact';

  return {
    id: String(r.id),
    section_id: String(r.section_id),
    exam_id: r.exam_id ? String(r.exam_id) : undefined,
    institution_id: r.institution_id ? String(r.institution_id) : null,
    class_name: r.class_name ? String(r.class_name) : null,
    subject_name: r.subject_name ? String(r.subject_name) : null,
    question_type: qType,
    prompt_html: sanitizeRichHtml(r.prompt_html),
    options_json: sanitizeOptionsJson(qType, r.options_json),
    media_url: sanitizeCbtMediaUrl(r.media_url),
    media_file_id: r.media_file_id ? String(r.media_file_id) : null,
    media_type: mediaType,
    shuffle_options: r.shuffle_options === undefined || r.shuffle_options === null ? true : Boolean(r.shuffle_options),
    is_in_bank: Boolean(r.is_in_bank),
    sort_order: Number(r.sort_order ?? 0),
    created_by: r.created_by ? String(r.created_by) : null,
    created_at: r.created_at ? String(r.created_at) : undefined,
    key: {
      question_id: String(r.id),
      correct_answer_json: sanitizeCorrectAnswer(qType, keyRow?.correct_answer_json),
      grading_mode: gradingMode,
      rubric_html: keyRow?.rubric_html ? sanitizeRichHtml(keyRow.rubric_html) : null,
      model_answer_html: keyRow?.model_answer_html ? sanitizeRichHtml(keyRow.model_answer_html) : null,
    },
  };
}

function mapCbtResponseRow(r: Record<string, unknown>): CbtResponseRecord {
  return {
    id: r.id ? String(r.id) : undefined,
    exam_id: String(r.exam_id),
    student_id: String(r.student_id),
    question_id: String(r.question_id),
    response_json: parseJsonSafe<CbtStudentResponsePayload>(r.response_json, {}),
    answer_html: r.answer_html ? sanitizeRichHtml(r.answer_html) : null,
    audio_file_id: r.audio_file_id ? String(r.audio_file_id) : null,
    audio_file_url: sanitizeCbtMediaUrl(r.audio_file_url),
    audio_file_name: r.audio_file_name ? String(r.audio_file_name) : null,
    audio_duration_sec: r.audio_duration_sec !== null && r.audio_duration_sec !== undefined ? Number(r.audio_duration_sec) : null,
    screen_rec_file_id: r.screen_rec_file_id ? String(r.screen_rec_file_id) : null,
    screen_rec_file_url: sanitizeCbtMediaUrl(r.screen_rec_file_url),
    screen_rec_file_name: r.screen_rec_file_name ? String(r.screen_rec_file_name) : null,
    screen_rec_duration_sec:
      r.screen_rec_duration_sec !== null && r.screen_rec_duration_sec !== undefined
        ? Number(r.screen_rec_duration_sec)
        : null,
    marked_for_review: Boolean(r.marked_for_review),
    auto_marks_awarded:
      r.auto_marks_awarded !== null && r.auto_marks_awarded !== undefined ? Number(r.auto_marks_awarded) : null,
    manual_marks_awarded:
      r.manual_marks_awarded !== null && r.manual_marks_awarded !== undefined ? Number(r.manual_marks_awarded) : null,
    teacher_remarks: r.teacher_remarks ? String(r.teacher_remarks) : null,
    needs_manual_review: Boolean(r.needs_manual_review),
    updated_at: r.updated_at ? String(r.updated_at) : undefined,
  };
}

// --- Blueprint Read & Save (Teacher/Admin Only) ---

export async function getCbtBlueprint(examId: string): Promise<CbtSectionBlueprint[]> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data: secRows, error: secErr } = await sb
      .from('cbt_sections')
      .select('*')
      .eq('exam_id', examId)
      .order('sort_order', { ascending: true });
    if (secErr) {
      if (isMissingRelationError(secErr)) return [];
      throw new Error(secErr.message);
    }
    const sections = (secRows || []).map((r) => mapCbtSectionRow(r as Record<string, unknown>));
    if (sections.length === 0) return [];

    const { data: qRows, error: qErr } = await sb
      .from('cbt_questions')
      .select('*')
      .eq('exam_id', examId)
      .order('sort_order', { ascending: true });
    if (qErr) throw new Error(qErr.message);

    const qIds = (qRows || []).map((q) => String(q.id));
    const keyMap = new Map<string, Record<string, unknown>>();
    if (qIds.length > 0) {
      const { data: kRows, error: kErr } = await sb
        .from('cbt_question_keys')
        .select('*')
        .in('question_id', qIds);
      if (kErr) throw new Error(kErr.message);
      for (const k of kRows || []) {
        keyMap.set(String(k.question_id), k as Record<string, unknown>);
      }
    }

    const qBySec = new Map<string, CbtQuestionWithKey[]>();
    for (const r of qRows || []) {
      const q = mapCbtQuestionRow(r as Record<string, unknown>, keyMap.get(String(r.id)) || null);
      const list = qBySec.get(q.section_id) || [];
      list.push(q);
      qBySec.set(q.section_id, list);
    }

    return sections.map((sec) => ({
      ...sec,
      questions: qBySec.get(sec.id) || [],
    }));
  }

  const db = getSqlite();
  const secRows = db
    .prepare(`SELECT * FROM cbt_sections WHERE exam_id = ? ORDER BY sort_order ASC`)
    .all(examId) as Array<Record<string, unknown>>;
  const sections = secRows.map(mapCbtSectionRow);
  if (sections.length === 0) return [];

  const qRows = db
    .prepare(`SELECT * FROM cbt_questions WHERE exam_id = ? ORDER BY sort_order ASC`)
    .all(examId) as Array<Record<string, unknown>>;

  const keyMap = new Map<string, Record<string, unknown>>();
  if (qRows.length > 0) {
    const qIds = qRows.map((q) => String(q.id));
    const kRows = db
      .prepare(`SELECT * FROM cbt_question_keys WHERE question_id IN (${qIds.map(() => '?').join(',')})`)
      .all(...qIds) as Array<Record<string, unknown>>;
    for (const k of kRows) keyMap.set(String(k.question_id), k);
  }

  const qBySec = new Map<string, CbtQuestionWithKey[]>();
  for (const r of qRows) {
    const q = mapCbtQuestionRow(r, keyMap.get(String(r.id)) || null);
    const list = qBySec.get(q.section_id) || [];
    list.push(q);
    qBySec.set(q.section_id, list);
  }

  return sections.map((sec) => ({
    ...sec,
    questions: qBySec.get(sec.id) || [],
  }));
}

export interface SaveCbtSectionInput {
  id?: string;
  section_title: string;
  sort_order?: number;
  questions_to_pick: number;
  marks_per_question: number;
  negative_marks?: number;
  questions: Array<{
    id?: string;
    question_type: CbtQuestionType;
    prompt_html: string;
    options_json?: CbtOptionItem[] | CbtMatchPair[];
    media_url?: string | null;
    media_file_id?: string | null;
    media_type?: CbtMediaType | null;
    shuffle_options?: boolean;
    is_in_bank?: boolean;
    sort_order?: number;
    key: {
      correct_answer_json: CbtCorrectAnswerPayload;
      grading_mode?: CbtGradingMode;
      rubric_html?: string | null;
      model_answer_html?: string | null;
    };
  }>;
}

export async function saveCbtBlueprint(input: {
  exam: Exam;
  userId: string;
  sections: SaveCbtSectionInput[];
}): Promise<CbtSectionBlueprint[]> {
  const { exam, userId } = input;
  const rawSections = Array.isArray(input.sections) ? input.sections : [];
  if (rawSections.length === 0) {
    throw new Error('At least one CBT section with questions is required.');
  }

  const normalizedSections = rawSections.map((sec, sIdx) => {
    const title = (sec.section_title || `Section ${String.fromCharCode(65 + sIdx)}`).trim();
    const pick = Math.max(1, Math.floor(Number(sec.questions_to_pick || 1)));
    const marks = Math.max(0, Number(sec.marks_per_question ?? 1));
    const neg = Math.max(0, Number(sec.negative_marks ?? 0));
    const rawQs = Array.isArray(sec.questions) ? sec.questions : [];
    if (rawQs.length < pick) {
      throw new Error(`"${title}" needs at least ${pick} question${pick === 1 ? '' : 's'} (currently ${rawQs.length}).`);
    }

    const sectionId = sec.id && !sec.id.startsWith('tmp_') ? sec.id : crypto.randomUUID();
    const questions = rawQs.map((q, qIdx) => {
      const qId = q.id && !q.id.startsWith('tmp_') ? q.id : crypto.randomUUID();
      const qType: CbtQuestionType = isValidCbtQuestionType(q.question_type) ? q.question_type : 'mcq_single';
      const promptHtml = sanitizeRichHtml(q.prompt_html);
      if (!promptHtml) {
        throw new Error(`Question ${qIdx + 1} in "${title}" is missing prompt text.`);
      }
      const cleanOptions = sanitizeOptionsJson(qType, q.options_json);
      const cleanKey = sanitizeCorrectAnswer(qType, q.key?.correct_answer_json);
      if (qType === 'mcq_single') {
        const opts = cleanOptions as CbtOptionItem[];
        if (opts.length < 2) throw new Error(`MCQ question ${qIdx + 1} in "${title}" needs at least 2 options.`);
        if (!cleanKey.option_id || !opts.some((o) => o.id === cleanKey.option_id)) {
          cleanKey.option_id = opts[0].id;
        }
      } else if (qType === 'mcq_multi') {
        const opts = cleanOptions as CbtOptionItem[];
        if (opts.length < 2) throw new Error(`Multi-select MCQ ${qIdx + 1} in "${title}" needs at least 2 options.`);
        const validIds = new Set(opts.map((o) => o.id));
        const selected = (cleanKey.option_ids || []).filter((id) => validIds.has(id));
        if (selected.length === 0) {
          throw new Error(`Select at least one correct option for Multi-Select question ${qIdx + 1} in "${title}".`);
        }
        cleanKey.option_ids = selected;
      } else if (qType === 'match') {
        const pairs = cleanOptions as CbtMatchPair[];
        if (pairs.length < 2) throw new Error(`Match question ${qIdx + 1} in "${title}" needs at least 2 pairs.`);
        const m: Record<string, string> = {};
        for (const p of pairs) m[p.id] = p.id;
        cleanKey.match_map = m;
      } else if (qType === 'fill_blank') {
        if (!cleanKey.accepted_answers || cleanKey.accepted_answers.length === 0) {
          throw new Error(`Fill-in-the-blank question ${qIdx + 1} in "${title}" needs at least one accepted answer.`);
        }
      }

      const mediaFileId = q.media_file_id ? String(q.media_file_id).trim() : null;
      const mediaUrl =
        sanitizeCbtMediaUrl(q.media_url) ||
        (mediaFileId ? `/api/files/${encodeURIComponent(mediaFileId)}/raw` : null);
      const mediaType: CbtMediaType | null =
        mediaUrl || mediaFileId ? (q.media_type === 'video' ? 'video' : 'image') : null;

      return {
        id: qId,
        section_id: sectionId,
        exam_id: exam.id,
        institution_id: exam.institution_id,
        class_name: exam.class_name || null,
        subject_name: exam.subject_name || null,
        question_type: qType,
        prompt_html: promptHtml,
        options_json: cleanOptions,
        media_url: mediaUrl,
        media_file_id: mediaFileId,
        media_type: mediaType,
        shuffle_options: q.shuffle_options !== undefined ? Boolean(q.shuffle_options) : true,
        is_in_bank: Boolean(q.is_in_bank),
        sort_order: qIdx,
        created_by: userId,
        key: {
          question_id: qId,
          correct_answer_json: cleanKey,
          grading_mode: (q.key?.grading_mode === 'partial' ? 'partial' : 'exact') as CbtGradingMode,
          rubric_html: q.key?.rubric_html ? sanitizeRichHtml(q.key.rubric_html) : null,
          model_answer_html: q.key?.model_answer_html ? sanitizeRichHtml(q.key.model_answer_html) : null,
        },
      };
    });

    return {
      id: sectionId,
      exam_id: exam.id,
      section_title: title,
      sort_order: sIdx,
      questions_to_pick: pick,
      marks_per_question: marks,
      negative_marks: neg,
      questions,
    };
  });

  const keepSectionIds = normalizedSections.map((s) => s.id);
  const keepQuestionIds = normalizedSections.flatMap((s) => s.questions.map((q) => q.id));

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();

    // Remove deleted questions and sections first (preserving IDs of retained rows)
    const { data: oldQs } = await sb.from('cbt_questions').select('id').eq('exam_id', exam.id);
    const delQIds = (oldQs || []).map((r) => String(r.id)).filter((id) => !keepQuestionIds.includes(id));
    if (delQIds.length > 0) {
      await sb.from('cbt_questions').delete().in('id', delQIds);
    }

    const { data: oldSecs } = await sb.from('cbt_sections').select('id').eq('exam_id', exam.id);
    const delSecIds = (oldSecs || []).map((r) => String(r.id)).filter((id) => !keepSectionIds.includes(id));
    if (delSecIds.length > 0) {
      await sb.from('cbt_sections').delete().in('id', delSecIds);
    }

    const { error: secUpErr } = await sb.from('cbt_sections').upsert(
      normalizedSections.map((s) => ({
        id: s.id,
        exam_id: exam.id,
        section_title: s.section_title,
        sort_order: s.sort_order,
        questions_to_pick: s.questions_to_pick,
        marks_per_question: s.marks_per_question,
        negative_marks: s.negative_marks,
      })),
      { onConflict: 'id' },
    );
    if (secUpErr) throw new Error(secUpErr.message);

    const allQs = normalizedSections.flatMap((s) => s.questions);
    const { error: qUpErr } = await sb.from('cbt_questions').upsert(
      allQs.map((q) => ({
        id: q.id,
        section_id: q.section_id,
        exam_id: q.exam_id,
        institution_id: q.institution_id,
        class_name: q.class_name,
        subject_name: q.subject_name,
        question_type: q.question_type,
        prompt_html: q.prompt_html,
        options_json: q.options_json,
        media_url: q.media_url,
        media_file_id: q.media_file_id,
        media_type: q.media_type,
        shuffle_options: q.shuffle_options,
        is_in_bank: q.is_in_bank,
        sort_order: q.sort_order,
        created_by: q.created_by,
      })),
      { onConflict: 'id' },
    );
    if (qUpErr) throw new Error(qUpErr.message);

    let { error: kUpErr } = await sb.from('cbt_question_keys').upsert(
      allQs.map((q) => ({
        question_id: q.id,
        correct_answer_json: q.key.correct_answer_json,
        grading_mode: q.key.grading_mode,
        rubric_html: q.key.rubric_html,
        model_answer_html: q.key.model_answer_html ?? null,
      })),
      { onConflict: 'question_id' },
    );
    if (kUpErr && isMissingColumnError(kUpErr.message)) {
      const fallbackRes = await sb.from('cbt_question_keys').upsert(
        allQs.map((q) => ({
          question_id: q.id,
          correct_answer_json: q.key.correct_answer_json,
          grading_mode: q.key.grading_mode,
          rubric_html: q.key.rubric_html ?? q.key.model_answer_html ?? null,
        })),
        { onConflict: 'question_id' },
      );
      kUpErr = fallbackRes.error;
    }
    if (kUpErr) throw new Error(kUpErr.message);

    return getCbtBlueprint(exam.id);
  }

  const db = getSqlite();
  const tx = db.transaction(() => {
    const oldQs = db.prepare(`SELECT id FROM cbt_questions WHERE exam_id = ?`).all(exam.id) as Array<{ id: string }>;
    for (const r of oldQs) {
      if (!keepQuestionIds.includes(r.id)) {
        db.prepare(`DELETE FROM cbt_questions WHERE id = ?`).run(r.id);
      }
    }
    const oldSecs = db.prepare(`SELECT id FROM cbt_sections WHERE exam_id = ?`).all(exam.id) as Array<{ id: string }>;
    for (const r of oldSecs) {
      if (!keepSectionIds.includes(r.id)) {
        db.prepare(`DELETE FROM cbt_sections WHERE id = ?`).run(r.id);
      }
    }

    const upSec = db.prepare(`
      INSERT INTO cbt_sections (id, exam_id, section_title, sort_order, questions_to_pick, marks_per_question, negative_marks)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        section_title = excluded.section_title,
        sort_order = excluded.sort_order,
        questions_to_pick = excluded.questions_to_pick,
        marks_per_question = excluded.marks_per_question,
        negative_marks = excluded.negative_marks
    `);

    const upQ = db.prepare(`
      INSERT INTO cbt_questions (
        id, section_id, exam_id, institution_id, class_name, subject_name, question_type,
        prompt_html, options_json, media_url, media_file_id, media_type, shuffle_options,
        is_in_bank, sort_order, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        section_id = excluded.section_id,
        class_name = excluded.class_name,
        subject_name = excluded.subject_name,
        question_type = excluded.question_type,
        prompt_html = excluded.prompt_html,
        options_json = excluded.options_json,
        media_url = excluded.media_url,
        media_file_id = excluded.media_file_id,
        media_type = excluded.media_type,
        shuffle_options = excluded.shuffle_options,
        is_in_bank = excluded.is_in_bank,
        sort_order = excluded.sort_order
    `);

    const upKey = db.prepare(`
      INSERT INTO cbt_question_keys (question_id, correct_answer_json, grading_mode, rubric_html, model_answer_html)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(question_id) DO UPDATE SET
        correct_answer_json = excluded.correct_answer_json,
        grading_mode = excluded.grading_mode,
        rubric_html = excluded.rubric_html,
        model_answer_html = excluded.model_answer_html
    `);

    for (const s of normalizedSections) {
      upSec.run(s.id, exam.id, s.section_title, s.sort_order, s.questions_to_pick, s.marks_per_question, s.negative_marks);
      for (const q of s.questions) {
        upQ.run(
          q.id,
          q.section_id,
          q.exam_id,
          q.institution_id,
          q.class_name,
          q.subject_name,
          q.question_type,
          q.prompt_html,
          JSON.stringify(q.options_json),
          q.media_url,
          q.media_file_id,
          q.media_type,
          q.shuffle_options ? 1 : 0,
          q.is_in_bank ? 1 : 0,
          q.sort_order,
          q.created_by,
        );
        upKey.run(
          q.id,
          JSON.stringify(q.key.correct_answer_json),
          q.key.grading_mode,
          q.key.rubric_html,
          q.key.model_answer_html ?? null,
        );
      }
    }
  });
  tx();

  return getCbtBlueprint(exam.id);
}

// --- Question Bank & Past CBT Importer (Teacher/Admin Only) ---

export async function listCbtBankQuestions(filters: {
  institution_id: string | null;
  source?: 'bank' | 'past' | 'all';
  class_name?: string;
  subject_name?: string;
  question_type?: string;
  search?: string;
  exclude_exam_id?: string;
  limit?: number;
}): Promise<CbtBankQuestionItem[]> {
  const source = filters.source || 'all';
  const limit = Math.min(filters.limit ?? 120, 250);
  const searchLower = (filters.search || '').trim().toLowerCase();

  let rawQs: Array<Record<string, unknown>> = [];
  const keyMap = new Map<string, Record<string, unknown>>();
  const examMetaMap = new Map<string, { exam_name: string; exam_code: string }>();

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    let q = sb.from('cbt_questions').select('*').order('created_at', { ascending: false }).limit(limit);
    if (filters.institution_id) q = q.eq('institution_id', filters.institution_id);
    if (source === 'bank') q = q.eq('is_in_bank', true);
    if (filters.class_name?.trim()) q = q.eq('class_name', filters.class_name.trim());
    if (filters.subject_name?.trim()) q = q.eq('subject_name', filters.subject_name.trim());
    if (filters.question_type && isValidCbtQuestionType(filters.question_type)) {
      q = q.eq('question_type', filters.question_type);
    }
    if (filters.exclude_exam_id) q = q.or(`exam_id.is.null,exam_id.neq.${filters.exclude_exam_id}`);

    const { data, error } = await q;
    if (error) {
      if (isMissingRelationError(error)) return [];
      throw new Error(error.message);
    }
    rawQs = (data || []) as Array<Record<string, unknown>>;

    const qIds = rawQs.map((r) => String(r.id));
    const examIds = Array.from(new Set(rawQs.map((r) => (r.exam_id ? String(r.exam_id) : '')).filter(Boolean)));

    const [kRes, eRes] = await Promise.all([
      qIds.length > 0 ? sb.from('cbt_question_keys').select('*').in('question_id', qIds) : Promise.resolve({ data: [], error: null }),
      examIds.length > 0 ? sb.from('exams').select('id, exam_name, exam_code').in('id', examIds) : Promise.resolve({ data: [], error: null }),
    ]);

    for (const k of kRes.data || []) keyMap.set(String((k as Record<string, unknown>).question_id), k as Record<string, unknown>);
    for (const ex of eRes.data || []) {
      const e = ex as Record<string, unknown>;
      examMetaMap.set(String(e.id), { exam_name: String(e.exam_name), exam_code: String(e.exam_code) });
    }
  } else {
    const db = getSqlite();
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters.institution_id) {
      clauses.push('q.institution_id = ?');
      params.push(filters.institution_id);
    }
    if (source === 'bank') {
      clauses.push('q.is_in_bank = 1');
    }
    if (filters.class_name?.trim()) {
      clauses.push('q.class_name = ?');
      params.push(filters.class_name.trim());
    }
    if (filters.subject_name?.trim()) {
      clauses.push('q.subject_name = ?');
      params.push(filters.subject_name.trim());
    }
    if (filters.question_type && isValidCbtQuestionType(filters.question_type)) {
      clauses.push('q.question_type = ?');
      params.push(filters.question_type);
    }
    if (filters.exclude_exam_id) {
      clauses.push('(q.exam_id IS NULL OR q.exam_id != ?)');
      params.push(filters.exclude_exam_id);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit);

    rawQs = db
      .prepare(
        `SELECT q.*, e.exam_name, e.exam_code
         FROM cbt_questions q
         LEFT JOIN exams e ON e.id = q.exam_id
         ${whereSql}
         ORDER BY q.created_at DESC
         LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;

    for (const r of rawQs) {
      if (r.exam_id && r.exam_name) {
        examMetaMap.set(String(r.exam_id), { exam_name: String(r.exam_name), exam_code: String(r.exam_code || '') });
      }
    }

    if (rawQs.length > 0) {
      const qIds = rawQs.map((r) => String(r.id));
      const kRows = db
        .prepare(`SELECT * FROM cbt_question_keys WHERE question_id IN (${qIds.map(() => '?').join(',')})`)
        .all(...qIds) as Array<Record<string, unknown>>;
      for (const k of kRows) keyMap.set(String(k.question_id), k);
    }
  }

  const items: CbtBankQuestionItem[] = [];
  for (const r of rawQs) {
    const mapped = mapCbtQuestionRow(r, keyMap.get(String(r.id)) || null);
    if (source === 'past' && !mapped.exam_id) continue;
    const plainText = mapped.prompt_html.replace(/<[^>]+>/g, ' ').toLowerCase();
    if (
      searchLower &&
      !plainText.includes(searchLower) &&
      !(mapped.subject_name || '').toLowerCase().includes(searchLower) &&
      !(mapped.class_name || '').toLowerCase().includes(searchLower)
    ) {
      continue;
    }
    const exMeta = mapped.exam_id ? examMetaMap.get(mapped.exam_id) : undefined;
    items.push({
      id: mapped.id,
      exam_id: mapped.exam_id || null,
      exam_name: exMeta?.exam_name || null,
      exam_code: exMeta?.exam_code || null,
      institution_id: mapped.institution_id || null,
      class_name: mapped.class_name || null,
      subject_name: mapped.subject_name || null,
      question_type: mapped.question_type,
      prompt_html: mapped.prompt_html,
      options_json: mapped.options_json,
      media_url: mapped.media_url || null,
      media_file_id: mapped.media_file_id || null,
      media_type: mapped.media_type || null,
      shuffle_options: mapped.shuffle_options,
      is_in_bank: mapped.is_in_bank,
      key: mapped.key,
      created_at: mapped.created_at || new Date().toISOString(),
    });
  }
  return items;
}

export async function removeQuestionFromBank(questionId: string, user: UserProfile): Promise<void> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data: q } = await sb.from('cbt_questions').select('id, institution_id, exam_id').eq('id', questionId).maybeSingle();
    if (!q) throw new Error('Bank question not found');
    if (user.role !== 'admin' && q.institution_id && user.institution_id && q.institution_id !== user.institution_id) {
      throw new Error('Unauthorized to modify another institution bank question');
    }
    if (!q.exam_id) {
      const { error } = await sb.from('cbt_questions').delete().eq('id', questionId);
      if (error) throw new Error(error.message);
      return;
    }
    const { error } = await sb.from('cbt_questions').update({ is_in_bank: false }).eq('id', questionId);
    if (error) throw new Error(error.message);
    return;
  }

  const db = getSqlite();
  const q = db.prepare(`SELECT id, institution_id, exam_id FROM cbt_questions WHERE id = ?`).get(questionId) as
    | { id: string; institution_id: string | null; exam_id: string | null }
    | undefined;
  if (!q) throw new Error('Bank question not found');
  if (user.role !== 'admin' && q.institution_id && user.institution_id && q.institution_id !== user.institution_id) {
    throw new Error('Unauthorized to modify another institution bank question');
  }
  if (!q.exam_id) {
    db.prepare(`DELETE FROM cbt_questions WHERE id = ?`).run(questionId);
    return;
  }
  db.prepare(`UPDATE cbt_questions SET is_in_bank = 0 WHERE id = ?`).run(questionId);
}

// --- Student Session Initialization & Locked Pooling (Zero Answer Key Leakage) ---

export async function getOrInitializeStudentCbtSession(
  exam: Exam,
  studentId: string,
): Promise<CbtStudentSessionPayload> {
  if (exam.exam_mode !== 'cbt') {
    throw new Error('This exam is not configured in CBT mode.');
  }

  let sections: CbtSection[] = [];
  let questionsRaw: Array<Record<string, unknown>> = [];
  let drawnQuestionIds: string[] = [];
  let existingResponses: CbtResponseRecord[] = [];

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const [secRes, qRes, esaRes, respRes] = await Promise.all([
      sb.from('cbt_sections').select('*').eq('exam_id', exam.id).order('sort_order', { ascending: true }),
      sb
        .from('cbt_questions')
        .select('id, section_id, exam_id, question_type, prompt_html, options_json, media_url, media_file_id, media_type, shuffle_options, sort_order')
        .eq('exam_id', exam.id)
        .order('sort_order', { ascending: true }),
      sb
        .from('exam_student_assignments')
        .select('id, cbt_drawn_question_ids')
        .eq('exam_id', exam.id)
        .eq('student_id', studentId)
        .maybeSingle(),
      sb
        .from('cbt_responses')
        .select('*')
        .eq('exam_id', exam.id)
        .eq('student_id', studentId),
    ]);

    if (secRes.error) throw new Error(secRes.error.message);
    if (qRes.error) throw new Error(qRes.error.message);
    sections = (secRes.data || []).map((r) => mapCbtSectionRow(r as Record<string, unknown>));
    questionsRaw = (qRes.data || []) as Array<Record<string, unknown>>;
    drawnQuestionIds = Array.isArray(esaRes.data?.cbt_drawn_question_ids)
      ? (esaRes.data!.cbt_drawn_question_ids as string[]).map(String)
      : [];
    existingResponses = (respRes.data || []).map((r) => mapCbtResponseRow(r as Record<string, unknown>));
  } else {
    const db = getSqlite();
    sections = (
      db.prepare(`SELECT * FROM cbt_sections WHERE exam_id = ? ORDER BY sort_order ASC`).all(exam.id) as Array<
        Record<string, unknown>
      >
    ).map(mapCbtSectionRow);
    questionsRaw = db
      .prepare(
        `SELECT id, section_id, exam_id, question_type, prompt_html, options_json, media_url, media_file_id, media_type, shuffle_options, sort_order
         FROM cbt_questions WHERE exam_id = ? ORDER BY sort_order ASC`,
      )
      .all(exam.id) as Array<Record<string, unknown>>;
    const esa = db
      .prepare(`SELECT cbt_drawn_question_ids FROM exam_student_assignments WHERE exam_id = ? AND student_id = ?`)
      .get(exam.id, studentId) as { cbt_drawn_question_ids?: string | null } | undefined;
    drawnQuestionIds = esa?.cbt_drawn_question_ids ? parseJsonSafe<string[]>(esa.cbt_drawn_question_ids, []) : [];
    existingResponses = (
      db.prepare(`SELECT * FROM cbt_responses WHERE exam_id = ? AND student_id = ?`).all(exam.id, studentId) as Array<
        Record<string, unknown>
      >
    ).map(mapCbtResponseRow);
  }

  const questionById = new Map<string, Record<string, unknown>>();
  for (const r of questionsRaw) questionById.set(String(r.id), r);

  // Filter drawn IDs against valid questions; draw once if missing/empty
  const validDrawn = drawnQuestionIds.filter((qid) => questionById.has(qid));
  if (validDrawn.length === 0 && sections.length > 0) {
    const drawn: string[] = [];
    for (const sec of sections) {
      const pool = questionsRaw.filter((q) => String(q.section_id) === sec.id);
      const picked = fisherYatesShuffle(pool).slice(0, Math.min(sec.questions_to_pick, pool.length));
      for (const p of picked) drawn.push(String(p.id));
    }
    drawnQuestionIds = drawn;

    const nowIso = new Date().toISOString();
    if (isSupabaseConfigured()) {
      const sb = getSupabaseAdmin();
      const { data: existingEsa } = await sb
        .from('exam_student_assignments')
        .select('id')
        .eq('exam_id', exam.id)
        .eq('student_id', studentId)
        .maybeSingle();
      if (existingEsa) {
        await sb
          .from('exam_student_assignments')
          .update({ cbt_drawn_question_ids: drawnQuestionIds, updated_at: nowIso })
          .eq('id', existingEsa.id);
      } else {
        await sb.from('exam_student_assignments').insert({
          exam_id: exam.id,
          student_id: studentId,
          cbt_drawn_question_ids: drawnQuestionIds,
          created_at: nowIso,
          updated_at: nowIso,
        });
      }
    } else {
      const db = getSqlite();
      const existingEsa = db
        .prepare(`SELECT id FROM exam_student_assignments WHERE exam_id = ? AND student_id = ?`)
        .get(exam.id, studentId) as { id: string } | undefined;
      if (existingEsa) {
        db.prepare(`UPDATE exam_student_assignments SET cbt_drawn_question_ids = ?, updated_at = ? WHERE id = ?`).run(
          JSON.stringify(drawnQuestionIds),
          nowIso,
          existingEsa.id,
        );
      } else {
        db.prepare(
          `INSERT INTO exam_student_assignments (id, exam_id, student_id, cbt_drawn_question_ids, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(crypto.randomUUID(), exam.id, studentId, JSON.stringify(drawnQuestionIds), nowIso, nowIso);
      }
    }
  } else {
    drawnQuestionIds = validDrawn;
  }

  const sectionById = new Map(sections.map((s) => [s.id, s]));
  const respByQuestion = new Map(existingResponses.map((r) => [r.question_id, r]));
  const pendingSeedResponses: Array<{ questionId: string; responseJson: CbtStudentResponsePayload }> = [];

  const sessionQuestions: CbtStudentSessionQuestion[] = [];
  for (let idx = 0; idx < drawnQuestionIds.length; idx += 1) {
    const qId = drawnQuestionIds[idx];
    const row = questionById.get(qId);
    if (!row) continue;
    const sec = sectionById.get(String(row.section_id));
    if (!sec) continue;

    const qType: CbtQuestionType = isValidCbtQuestionType(row.question_type) ? row.question_type : 'mcq_single';
    const shuffleOpts = row.shuffle_options === undefined || row.shuffle_options === null ? true : Boolean(row.shuffle_options);
    const existingResp = respByQuestion.get(qId);

    let options: CbtOptionItem[] = [];
    let matchRightOptions: CbtOptionItem[] | undefined;

    if (qType === 'mcq_single' || qType === 'mcq_multi') {
      const rawOpts = sanitizeOptionsJson(qType, row.options_json) as CbtOptionItem[];
      const optMap = new Map(rawOpts.map((o) => [o.id, o]));
      let order = existingResp?.response_json?.option_order;
      if (!Array.isArray(order) || order.length !== rawOpts.length || !order.every((id) => optMap.has(id))) {
        order = shuffleOpts ? fisherYatesShuffle(rawOpts).map((o) => o.id) : rawOpts.map((o) => o.id);
        const nextJson: CbtStudentResponsePayload = {
          ...(existingResp?.response_json || {}),
          option_order: order,
        };
        pendingSeedResponses.push({ questionId: qId, responseJson: nextJson });
        if (existingResp) {
          existingResp.response_json = nextJson;
        } else {
          respByQuestion.set(qId, {
            exam_id: exam.id,
            student_id: studentId,
            question_id: qId,
            response_json: nextJson,
            answer_html: null,
            audio_file_id: null,
            audio_file_url: null,
            screen_rec_file_id: null,
            screen_rec_file_url: null,
            marked_for_review: false,
            auto_marks_awarded: null,
            manual_marks_awarded: null,
            teacher_remarks: null,
            needs_manual_review: false,
          });
        }
      }
      options = order.map((id) => optMap.get(id)!).filter(Boolean);
    } else if (qType === 'match') {
      const pairs = sanitizeOptionsJson('match', row.options_json) as CbtMatchPair[];
      options = pairs.map((p) => ({ id: p.id, html: p.left_html }));
      let rightOrder = existingResp?.response_json?.right_order;
      if (!Array.isArray(rightOrder) || rightOrder.length !== pairs.length) {
        const opaqueRights = pairs.map((p) => ({
          id: makeOpaqueMatchRightId(exam.id, studentId, qId, p.id),
          html: p.right_html,
        }));
        rightOrder = fisherYatesShuffle(opaqueRights);
        const nextJson: CbtStudentResponsePayload = {
          ...(existingResp?.response_json || {}),
          right_order: rightOrder,
        };
        pendingSeedResponses.push({ questionId: qId, responseJson: nextJson });
        if (existingResp) {
          existingResp.response_json = nextJson;
        } else {
          respByQuestion.set(qId, {
            exam_id: exam.id,
            student_id: studentId,
            question_id: qId,
            response_json: nextJson,
            answer_html: null,
            audio_file_id: null,
            audio_file_url: null,
            screen_rec_file_id: null,
            screen_rec_file_url: null,
            marked_for_review: false,
            auto_marks_awarded: null,
            manual_marks_awarded: null,
            teacher_remarks: null,
            needs_manual_review: false,
          });
        }
      }
      matchRightOptions = rightOrder.map((r) => ({ id: r.id, html: r.html }));
    }

    sessionQuestions.push({
      id: qId,
      section_id: sec.id,
      section_title: sec.section_title,
      marks_per_question: sec.marks_per_question,
      negative_marks: sec.negative_marks,
      question_type: qType,
      prompt_html: sanitizeRichHtml(row.prompt_html),
      options,
      ...(matchRightOptions ? { match_right_options: matchRightOptions } : {}),
      media_url: sanitizeCbtMediaUrl(row.media_url),
      media_file_id: row.media_file_id ? String(row.media_file_id) : null,
      media_type: row.media_type === 'image' || row.media_type === 'video' ? row.media_type : null,
      sort_order: idx,
    });
  }

  // Persist initial option/right order locks so refresh never re-shuffles options
  if (pendingSeedResponses.length > 0) {
    const nowIso = new Date().toISOString();
    if (isSupabaseConfigured()) {
      const sb = getSupabaseAdmin();
      await sb.from('cbt_responses').upsert(
        pendingSeedResponses.map((p) => {
          const cur = respByQuestion.get(p.questionId);
          return {
            exam_id: exam.id,
            student_id: studentId,
            question_id: p.questionId,
            response_json: p.responseJson,
            answer_html: cur?.answer_html ?? null,
            audio_file_id: cur?.audio_file_id ?? null,
            audio_file_url: cur?.audio_file_url ?? null,
            screen_rec_file_id: cur?.screen_rec_file_id ?? null,
            screen_rec_file_url: cur?.screen_rec_file_url ?? null,
            marked_for_review: cur?.marked_for_review ?? false,
            updated_at: nowIso,
          };
        }),
        { onConflict: 'exam_id,student_id,question_id' },
      );
    } else {
      const db = getSqlite();
      const upSeed = db.prepare(`
        INSERT INTO cbt_responses (id, exam_id, student_id, question_id, response_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(exam_id, student_id, question_id) DO UPDATE SET
          response_json = excluded.response_json,
          updated_at = excluded.updated_at
      `);
      for (const p of pendingSeedResponses) {
        upSeed.run(crypto.randomUUID(), exam.id, studentId, p.questionId, JSON.stringify(p.responseJson), nowIso);
      }
    }
  }

  const submission = await getOrCreateSubmission(exam.id, studentId);
  const totalPossibleMarks = roundScore(
    sessionQuestions.reduce((acc, q) => acc + Math.max(0, q.marks_per_question), 0),
  );

  // Strip scoring fields from responses unless exam results have already been returned
  const sanitizedResponses = Array.from(respByQuestion.values()).map((r) =>
    exam.results_returned
      ? r
      : {
          ...r,
          auto_marks_awarded: null,
          manual_marks_awarded: null,
          teacher_remarks: null,
        },
  );

  return {
    exam,
    sections: sections.map((s) => ({
      id: s.id,
      section_title: s.section_title,
      sort_order: s.sort_order,
      questions_to_pick: s.questions_to_pick,
      marks_per_question: s.marks_per_question,
      negative_marks: s.negative_marks,
    })),
    questions: sessionQuestions,
    responses: sanitizedResponses,
    submission,
    total_possible_marks: totalPossibleMarks,
  };
}

// --- Student Debounced Auto-Save ---

export async function saveStudentCbtResponse(input: {
  exam: Exam;
  studentId: string;
  questionId: string;
  response_json?: CbtStudentResponsePayload;
  answer_html?: string | null;
  audio_file_id?: string | null;
  audio_file_url?: string | null;
  audio_file_name?: string | null;
  audio_duration_sec?: number | null;
  screen_rec_file_id?: string | null;
  screen_rec_file_url?: string | null;
  screen_rec_file_name?: string | null;
  screen_rec_duration_sec?: number | null;
  marked_for_review?: boolean;
}): Promise<CbtResponseRecord> {
  const { exam, studentId, questionId } = input;
  const sub = await getOrCreateSubmission(exam.id, studentId);
  if (sub.status === 'submitted') {
    throw new Error('This CBT exam has already been submitted and locked.');
  }

  const nowIso = new Date().toISOString();
  let drawnIds: string[] = [];
  let existingResp: CbtResponseRecord | null = null;

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const [esaRes, respRes] = await Promise.all([
      sb
        .from('exam_student_assignments')
        .select('cbt_drawn_question_ids')
        .eq('exam_id', exam.id)
        .eq('student_id', studentId)
        .maybeSingle(),
      sb
        .from('cbt_responses')
        .select('*')
        .eq('exam_id', exam.id)
        .eq('student_id', studentId)
        .eq('question_id', questionId)
        .maybeSingle(),
    ]);
    drawnIds = Array.isArray(esaRes.data?.cbt_drawn_question_ids)
      ? (esaRes.data!.cbt_drawn_question_ids as string[]).map(String)
      : [];
    if (respRes.data) existingResp = mapCbtResponseRow(respRes.data as Record<string, unknown>);
  } else {
    const db = getSqlite();
    const esa = db
      .prepare(`SELECT cbt_drawn_question_ids FROM exam_student_assignments WHERE exam_id = ? AND student_id = ?`)
      .get(exam.id, studentId) as { cbt_drawn_question_ids?: string | null } | undefined;
    drawnIds = esa?.cbt_drawn_question_ids ? parseJsonSafe<string[]>(esa.cbt_drawn_question_ids, []) : [];
    const r = db
      .prepare(`SELECT * FROM cbt_responses WHERE exam_id = ? AND student_id = ? AND question_id = ?`)
      .get(exam.id, studentId, questionId) as Record<string, unknown> | undefined;
    if (r) existingResp = mapCbtResponseRow(r);
  }

  if (!drawnIds.includes(questionId)) {
    throw new Error('Question is not part of your assigned CBT paper.');
  }

  // Merge response_json while preserving server-locked option_order / right_order
  const prevJson = existingResp?.response_json || {};
  const incomingJson = input.response_json || {};
  const mergedJson: CbtStudentResponsePayload = {
    option_id: incomingJson.option_id !== undefined ? incomingJson.option_id : prevJson.option_id,
    option_ids: Array.isArray(incomingJson.option_ids)
      ? Array.from(new Set(incomingJson.option_ids.map(String)))
      : prevJson.option_ids,
    boolean_val:
      incomingJson.boolean_val === true || incomingJson.boolean_val === false || incomingJson.boolean_val === null
        ? incomingJson.boolean_val
        : prevJson.boolean_val,
    match_map:
      incomingJson.match_map && typeof incomingJson.match_map === 'object'
        ? incomingJson.match_map
        : prevJson.match_map,
    blank_text: typeof incomingJson.blank_text === 'string' ? incomingJson.blank_text : prevJson.blank_text,
    ...(prevJson.option_order ? { option_order: prevJson.option_order } : {}),
    ...(prevJson.right_order ? { right_order: prevJson.right_order } : {}),
  };

  const cleanAnswerHtml =
    input.answer_html !== undefined
      ? input.answer_html
        ? sanitizeRichHtml(input.answer_html)
        : null
      : existingResp?.answer_html ?? null;

  const audioFileId =
    input.audio_file_id !== undefined ? (input.audio_file_id || null) : existingResp?.audio_file_id ?? null;
  const audioFileUrl =
    input.audio_file_url !== undefined
      ? sanitizeCbtMediaUrl(input.audio_file_url) ||
        (audioFileId ? `/api/files/${encodeURIComponent(audioFileId)}/raw` : null)
      : existingResp?.audio_file_url ?? null;
  const audioFileName =
    input.audio_file_name !== undefined ? (input.audio_file_name || null) : existingResp?.audio_file_name ?? null;
  const audioDurationSec =
    input.audio_duration_sec !== undefined
      ? typeof input.audio_duration_sec === 'number' && Number.isFinite(input.audio_duration_sec)
        ? Math.max(0, input.audio_duration_sec)
        : null
      : existingResp?.audio_duration_sec ?? null;

  const screenFileId =
    input.screen_rec_file_id !== undefined
      ? (input.screen_rec_file_id || null)
      : existingResp?.screen_rec_file_id ?? null;
  const screenFileUrl =
    input.screen_rec_file_url !== undefined
      ? sanitizeCbtMediaUrl(input.screen_rec_file_url) ||
        (screenFileId ? `/api/files/${encodeURIComponent(screenFileId)}/raw` : null)
      : existingResp?.screen_rec_file_url ?? null;
  const screenFileName =
    input.screen_rec_file_name !== undefined
      ? (input.screen_rec_file_name || null)
      : existingResp?.screen_rec_file_name ?? null;
  const screenDurationSec =
    input.screen_rec_duration_sec !== undefined
      ? typeof input.screen_rec_duration_sec === 'number' && Number.isFinite(input.screen_rec_duration_sec)
        ? Math.max(0, input.screen_rec_duration_sec)
        : null
      : existingResp?.screen_rec_duration_sec ?? null;

  const markedForReview =
    input.marked_for_review !== undefined
      ? Boolean(input.marked_for_review)
      : existingResp?.marked_for_review ?? false;

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const { data, error } = await sb
      .from('cbt_responses')
      .upsert(
        {
          exam_id: exam.id,
          student_id: studentId,
          question_id: questionId,
          response_json: mergedJson,
          answer_html: cleanAnswerHtml,
          audio_file_id: audioFileId,
          audio_file_url: audioFileUrl,
          audio_file_name: audioFileName,
          audio_duration_sec: audioDurationSec,
          screen_rec_file_id: screenFileId,
          screen_rec_file_url: screenFileUrl,
          screen_rec_file_name: screenFileName,
          screen_rec_duration_sec: screenDurationSec,
          marked_for_review: markedForReview,
          updated_at: nowIso,
        },
        { onConflict: 'exam_id,student_id,question_id' },
      )
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to auto-save response');
    if (sub.status === 'not_started') {
      await sb.from('submissions').update({ status: 'in_progress', started_at: sub.started_at || nowIso }).eq('id', sub.id);
    }
    return {
      ...mapCbtResponseRow(data as Record<string, unknown>),
      auto_marks_awarded: null,
      manual_marks_awarded: null,
      teacher_remarks: null,
    };
  }

  const db = getSqlite();
  const id = existingResp?.id || crypto.randomUUID();
  db.prepare(`
    INSERT INTO cbt_responses (
      id, exam_id, student_id, question_id, response_json, answer_html,
      audio_file_id, audio_file_url, audio_file_name, audio_duration_sec,
      screen_rec_file_id, screen_rec_file_url, screen_rec_file_name, screen_rec_duration_sec,
      marked_for_review, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(exam_id, student_id, question_id) DO UPDATE SET
      response_json = excluded.response_json,
      answer_html = excluded.answer_html,
      audio_file_id = excluded.audio_file_id,
      audio_file_url = excluded.audio_file_url,
      audio_file_name = excluded.audio_file_name,
      audio_duration_sec = excluded.audio_duration_sec,
      screen_rec_file_id = excluded.screen_rec_file_id,
      screen_rec_file_url = excluded.screen_rec_file_url,
      screen_rec_file_name = excluded.screen_rec_file_name,
      screen_rec_duration_sec = excluded.screen_rec_duration_sec,
      marked_for_review = excluded.marked_for_review,
      updated_at = excluded.updated_at
  `).run(
    id,
    exam.id,
    studentId,
    questionId,
    JSON.stringify(mergedJson),
    cleanAnswerHtml,
    audioFileId,
    audioFileUrl,
    audioFileName,
    audioDurationSec,
    screenFileId,
    screenFileUrl,
    screenFileName,
    screenDurationSec,
    markedForReview ? 1 : 0,
    nowIso,
  );
  if (sub.status === 'not_started') {
    db.prepare(`UPDATE submissions SET status = 'in_progress', started_at = COALESCE(started_at, ?) WHERE id = ?`).run(
      nowIso,
      sub.id,
    );
  }
  const saved = db
    .prepare(`SELECT * FROM cbt_responses WHERE exam_id = ? AND student_id = ? AND question_id = ?`)
    .get(exam.id, studentId, questionId) as Record<string, unknown>;
  return {
    ...mapCbtResponseRow(saved),
    auto_marks_awarded: null,
    manual_marks_awarded: null,
    teacher_remarks: null,
  };
}

// --- Auto-Grader & Final CBT Submission ---

function gradeObjectiveQuestion(input: {
  examId: string;
  studentId: string;
  question: CbtQuestionWithKey;
  section: CbtSection;
  response: CbtResponseRecord | undefined;
}): { autoMarks: number; needsManualReview: boolean } {
  const { examId, studentId, question, section, response } = input;
  const maxMarks = Math.max(0, section.marks_per_question);
  const negMarks = Math.max(0, section.negative_marks);
  const hasMedia = Boolean(response?.audio_file_id || response?.screen_rec_file_id);

  if (!isObjectiveType(question.question_type)) {
    return { autoMarks: 0, needsManualReview: true };
  }

  const rj = response?.response_json || {};
  const key = question.key;
  let score = 0;

  if (question.question_type === 'mcq_single') {
    const selected = rj.option_id || '';
    if (selected) {
      score = selected === key.correct_answer_json.option_id ? maxMarks : -negMarks;
    }
  } else if (question.question_type === 'mcq_multi') {
    const selected = Array.from(new Set((rj.option_ids || []).filter(Boolean)));
    const correct = Array.from(new Set((key.correct_answer_json.option_ids || []).filter(Boolean)));
    if (selected.length > 0 && correct.length > 0) {
      const correctSet = new Set(correct);
      const anyWrong = selected.some((id) => !correctSet.has(id));
      const allCorrect = selected.length === correct.length && !anyWrong;
      if (key.grading_mode === 'exact') {
        score = allCorrect ? maxMarks : -negMarks;
      } else {
        // Partial credit: any wrong choice gets 0 (or negative if configured), else proportional
        if (anyWrong) {
          score = negMarks > 0 ? -negMarks : 0;
        } else {
          score = roundScore(maxMarks * (selected.length / correct.length));
        }
      }
    }
  } else if (question.question_type === 'true_false') {
    if (rj.boolean_val === true || rj.boolean_val === false) {
      score = rj.boolean_val === Boolean(key.correct_answer_json.boolean_val) ? maxMarks : -negMarks;
    }
  } else if (question.question_type === 'match') {
    const pairs = question.options_json as CbtMatchPair[];
    const matchMap = rj.match_map || {};
    const anyChosen = pairs.some((p) => Boolean(matchMap[p.id]));
    if (anyChosen && pairs.length > 0) {
      let correctCount = 0;
      for (const pair of pairs) {
        const chosenRightId = matchMap[pair.id];
        if (!chosenRightId) continue;
        const targetPairId = key.correct_answer_json.match_map?.[pair.id] || pair.id;
        const expectedRightId = makeOpaqueMatchRightId(examId, studentId, question.id, targetPairId);
        if (chosenRightId === expectedRightId) {
          correctCount += 1;
        }
      }
      if (key.grading_mode === 'exact') {
        score = correctCount === pairs.length ? maxMarks : -negMarks;
      } else {
        score = correctCount > 0 ? roundScore(maxMarks * (correctCount / pairs.length)) : -negMarks;
      }
    }
  } else if (question.question_type === 'fill_blank') {
    const rawText = (rj.blank_text || '').trim().replace(/\s+/g, ' ');
    if (rawText.length > 0) {
      const caseSensitive = Boolean(key.correct_answer_json.case_sensitive);
      const studentNorm = caseSensitive ? rawText : rawText.toLowerCase();
      const variants = (key.correct_answer_json.accepted_answers || [])
        .flatMap((v) => String(v).split(/[|,]/g))
        .map((v) => v.trim().replace(/\s+/g, ' '))
        .filter(Boolean)
        .map((v) => (caseSensitive ? v : v.toLowerCase()));
      score = variants.includes(studentNorm) ? maxMarks : -negMarks;
    }
  }

  return {
    autoMarks: roundScore(score),
    needsManualReview: hasMedia,
  };
}

export async function submitAndAutoGradeCbtExam(input: {
  exam: Exam;
  studentId: string;
  isLateSubmission?: boolean;
}): Promise<Submission> {
  const { exam, studentId } = input;
  const isLateSubmission = Boolean(input.isLateSubmission);
  if (exam.exam_mode !== 'cbt') {
    throw new Error('This endpoint is only for CBT mode exams.');
  }

  // Ensure student session/drawn questions exist before grading
  const session = await getOrInitializeStudentCbtSession(exam, studentId);
  const sub = await getOrCreateSubmission(exam.id, studentId);
  if (sub.status === 'submitted') {
    return sub;
  }

  const blueprint = await getCbtBlueprint(exam.id);
  const sectionMap = new Map<string, CbtSection>();
  const questionMap = new Map<string, CbtQuestionWithKey>();
  for (const sec of blueprint) {
    sectionMap.set(sec.id, sec);
    for (const q of sec.questions) questionMap.set(q.id, q);
  }

  const drawnIds = session.questions.map((q) => q.id);
  let rawResponses: CbtResponseRecord[] = [];

  if (isSupabaseConfigured()) {
    const { data, error } = await getSupabaseAdmin()
      .from('cbt_responses')
      .select('*')
      .eq('exam_id', exam.id)
      .eq('student_id', studentId);
    if (error) throw new Error(error.message);
    rawResponses = (data || []).map((r) => mapCbtResponseRow(r as Record<string, unknown>));
  } else {
    const rows = getSqlite()
      .prepare(`SELECT * FROM cbt_responses WHERE exam_id = ? AND student_id = ?`)
      .all(exam.id, studentId) as Array<Record<string, unknown>>;
    rawResponses = rows.map(mapCbtResponseRow);
  }

  const respByQ = new Map(rawResponses.map((r) => [r.question_id, r]));
  const nowIso = new Date().toISOString();
  const questionMarks: Record<string, number> = {};
  let totalMarks = 0;
  let needsReviewCount = 0;

  const upsertGrades: Array<{
    questionId: string;
    existing: CbtResponseRecord | undefined;
    autoMarks: number;
    needsReview: boolean;
  }> = [];

  for (const qId of drawnIds) {
    const q = questionMap.get(qId);
    if (!q) continue;
    const sec = sectionMap.get(q.section_id);
    if (!sec) continue;
    const resp = respByQ.get(qId);
    const { autoMarks, needsManualReview } = gradeObjectiveQuestion({
      examId: exam.id,
      studentId,
      question: q,
      section: sec,
      response: resp,
    });
    if (needsManualReview) needsReviewCount += 1;
    const effective = resp?.manual_marks_awarded !== null && resp?.manual_marks_awarded !== undefined
      ? resp.manual_marks_awarded
      : autoMarks;
    questionMarks[qId] = effective;
    totalMarks = roundScore(totalMarks + effective);
    upsertGrades.push({ questionId: qId, existing: resp, autoMarks, needsReview: needsManualReview });
  }

  const isFullyAutoChecked = needsReviewCount === 0;
  const nextLogs = [
    ...sub.proctor_logs,
    { type: 'submitted' as const, timestamp: nowIso, detail: `CBT submitted${isLateSubmission ? ' (Late Override)' : ''}` },
  ];

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (upsertGrades.length > 0) {
      await sb.from('cbt_responses').upsert(
        upsertGrades.map((g) => ({
          exam_id: exam.id,
          student_id: studentId,
          question_id: g.questionId,
          response_json: g.existing?.response_json || {},
          answer_html: g.existing?.answer_html ?? null,
          audio_file_id: g.existing?.audio_file_id ?? null,
          audio_file_url: g.existing?.audio_file_url ?? null,
          audio_file_name: g.existing?.audio_file_name ?? null,
          audio_duration_sec: g.existing?.audio_duration_sec ?? null,
          screen_rec_file_id: g.existing?.screen_rec_file_id ?? null,
          screen_rec_file_url: g.existing?.screen_rec_file_url ?? null,
          screen_rec_file_name: g.existing?.screen_rec_file_name ?? null,
          screen_rec_duration_sec: g.existing?.screen_rec_duration_sec ?? null,
          marked_for_review: g.existing?.marked_for_review ?? false,
          auto_marks_awarded: g.autoMarks,
          needs_manual_review: g.needsReview,
          updated_at: nowIso,
        })),
        { onConflict: 'exam_id,student_id,question_id' },
      );
    }

    const { data: updSub, error: updErr } = await sb
      .from('submissions')
      .update({
        status: 'submitted',
        submitted_at: nowIso,
        question_marks: questionMarks,
        total_marks: totalMarks,
        is_checked: isFullyAutoChecked,
        is_late_submission: isLateSubmission,
        proctor_logs: nextLogs,
      })
      .eq('id', sub.id)
      .select('*')
      .single();
    if (updErr || !updSub) throw new Error(updErr?.message || 'Failed to submit CBT exam');

    if (isLateSubmission) {
      await sb
        .from('exam_student_assignments')
        .update({ late_submission_allowed: false, is_late_submission: true, updated_at: nowIso })
        .eq('exam_id', exam.id)
        .eq('student_id', studentId);
    }

    return {
      ...mapSupabaseSubmission(updSub as Record<string, unknown>),
      needs_review_count: needsReviewCount,
    };
  }

  const db = getSqlite();
  const tx = db.transaction(() => {
    const upResp = db.prepare(`
      INSERT INTO cbt_responses (
        id, exam_id, student_id, question_id, response_json, auto_marks_awarded, needs_manual_review, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(exam_id, student_id, question_id) DO UPDATE SET
        auto_marks_awarded = excluded.auto_marks_awarded,
        needs_manual_review = excluded.needs_manual_review,
        updated_at = excluded.updated_at
    `);
    for (const g of upsertGrades) {
      upResp.run(
        g.existing?.id || crypto.randomUUID(),
        exam.id,
        studentId,
        g.questionId,
        JSON.stringify(g.existing?.response_json || {}),
        g.autoMarks,
        g.needsReview ? 1 : 0,
        nowIso,
      );
    }

    db.prepare(`
      UPDATE submissions
      SET status = 'submitted', submitted_at = ?, question_marks = ?, total_marks = ?, is_checked = ?,
          is_late_submission = ?, proctor_logs = ?
      WHERE id = ?
    `).run(
      nowIso,
      JSON.stringify(questionMarks),
      totalMarks,
      isFullyAutoChecked ? 1 : 0,
      isLateSubmission ? 1 : 0,
      JSON.stringify(nextLogs),
      sub.id,
    );

    if (isLateSubmission) {
      db.prepare(
        `UPDATE exam_student_assignments SET late_submission_allowed = 0, is_late_submission = 1, updated_at = ? WHERE exam_id = ? AND student_id = ?`,
      ).run(nowIso, exam.id, studentId);
    }
  });
  tx();

  return {
    ...sub,
    status: 'submitted',
    submitted_at: nowIso,
    question_marks: questionMarks,
    total_marks: totalMarks,
    is_checked: isFullyAutoChecked,
    needs_review_count: needsReviewCount,
    is_late_submission: isLateSubmission,
    proctor_logs: nextLogs,
  };
}

// --- Teacher Hybrid Review & Final Grading ---

export async function getCbtReviewForStudent(exam: Exam, studentId: string): Promise<CbtReviewPayload> {
  if (exam.exam_mode !== 'cbt') {
    throw new Error('Exam is not in CBT mode');
  }

  const blueprint = await getCbtBlueprint(exam.id);
  const sectionMap = new Map<string, CbtSection>();
  const questionMap = new Map<string, CbtQuestionWithKey>();
  const orderedAllIds: string[] = [];
  for (const sec of blueprint) {
    sectionMap.set(sec.id, sec);
    for (const q of sec.questions) {
      questionMap.set(q.id, q);
      orderedAllIds.push(q.id);
    }
  }

  let drawnIds: string[] = [];
  let responses: CbtResponseRecord[] = [];
  let studentProfile: { id: string; full_name: string; candidate_or_staff_id: string | null; class_name: string | null } = {
    id: studentId,
    full_name: 'Student',
    candidate_or_staff_id: null,
    class_name: null,
  };

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    const [esaRes, respRes, profRes] = await Promise.all([
      sb
        .from('exam_student_assignments')
        .select('cbt_drawn_question_ids')
        .eq('exam_id', exam.id)
        .eq('student_id', studentId)
        .maybeSingle(),
      sb.from('cbt_responses').select('*').eq('exam_id', exam.id).eq('student_id', studentId),
      sb.from('profiles').select('id, full_name, candidate_or_staff_id, class_name').eq('id', studentId).maybeSingle(),
    ]);
    drawnIds = Array.isArray(esaRes.data?.cbt_drawn_question_ids)
      ? (esaRes.data!.cbt_drawn_question_ids as string[]).map(String)
      : [];
    responses = (respRes.data || []).map((r) => mapCbtResponseRow(r as Record<string, unknown>));
    if (profRes.data) {
      studentProfile = {
        id: String(profRes.data.id),
        full_name: String(profRes.data.full_name),
        candidate_or_staff_id: profRes.data.candidate_or_staff_id ? String(profRes.data.candidate_or_staff_id) : null,
        class_name: profRes.data.class_name ? String(profRes.data.class_name) : null,
      };
    }
  } else {
    const db = getSqlite();
    const esa = db
      .prepare(`SELECT cbt_drawn_question_ids FROM exam_student_assignments WHERE exam_id = ? AND student_id = ?`)
      .get(exam.id, studentId) as { cbt_drawn_question_ids?: string | null } | undefined;
    drawnIds = esa?.cbt_drawn_question_ids ? parseJsonSafe<string[]>(esa.cbt_drawn_question_ids, []) : [];
    responses = (
      db.prepare(`SELECT * FROM cbt_responses WHERE exam_id = ? AND student_id = ?`).all(exam.id, studentId) as Array<
        Record<string, unknown>
      >
    ).map(mapCbtResponseRow);
    const prof = db
      .prepare(`SELECT id, full_name, candidate_or_staff_id, class_name FROM profiles WHERE id = ?`)
      .get(studentId) as { id: string; full_name: string; candidate_or_staff_id: string | null; class_name: string | null } | undefined;
    if (prof) studentProfile = prof;
  }

  // If student never entered the room yet, show full pool preview or initialize drawn IDs gracefully
  const effectiveIds = drawnIds.filter((id) => questionMap.has(id));
  const finalIds = effectiveIds.length > 0 ? effectiveIds : orderedAllIds;
  const respByQ = new Map(responses.map((r) => [r.question_id, r]));

  const items: CbtReviewQuestionEntry[] = [];
  let totalPossible = 0;
  let totalAwarded = 0;
  let needsReviewCount = 0;

  for (const qId of finalIds) {
    const q = questionMap.get(qId);
    if (!q) continue;
    const sec = sectionMap.get(q.section_id);
    if (!sec) continue;
    let resp = respByQ.get(qId) || null;
    // Populate match right_order helper if teacher opens review for match question
    if (q.question_type === 'match' && resp && (!resp.response_json.right_order || resp.response_json.right_order.length === 0)) {
      const pairs = q.options_json as CbtMatchPair[];
      resp = {
        ...resp,
        response_json: {
          ...resp.response_json,
          right_order: pairs.map((p) => ({
            id: makeOpaqueMatchRightId(exam.id, studentId, q.id, p.id),
            html: p.right_html,
          })),
        },
      };
    }

    const effectiveMarks =
      resp?.manual_marks_awarded !== null && resp?.manual_marks_awarded !== undefined
        ? resp.manual_marks_awarded
        : resp?.auto_marks_awarded ?? 0;

    if (effectiveIds.length > 0) {
      totalPossible = roundScore(totalPossible + Math.max(0, sec.marks_per_question));
    }
    totalAwarded = roundScore(totalAwarded + effectiveMarks);
    if (resp?.needs_manual_review) needsReviewCount += 1;

    items.push({
      question: q,
      section: sec,
      response: resp,
      effective_marks: effectiveMarks,
    });
  }

  if (effectiveIds.length === 0) {
    totalPossible = roundScore(
      blueprint.reduce((acc, s) => acc + Math.max(0, s.questions_to_pick * s.marks_per_question), 0),
    );
  }

  const submission = await getOrCreateSubmission(exam.id, studentId);
  return {
    exam,
    submission,
    student: studentProfile,
    items,
    total_possible_marks: totalPossible,
    total_awarded_marks: totalAwarded,
    needs_review_count: needsReviewCount,
  };
}

export async function saveCbtReviewGrades(input: {
  exam: Exam;
  studentId: string;
  evaluatorName: string;
  grades: Array<{
    question_id: string;
    manual_marks_awarded: number | null;
    teacher_remarks?: string | null;
  }>;
  checkedSheetFileId?: string | null;
}): Promise<Submission> {
  const { exam, studentId, evaluatorName } = input;
  const sub = await getOrCreateSubmission(exam.id, studentId);
  const nowIso = new Date().toISOString();

  const reviewBefore = await getCbtReviewForStudent(exam, studentId);
  const gradeByQ = new Map(input.grades.map((g) => [g.question_id, g]));

  const questionMarks: Record<string, number> = {};
  const questionRemarks: Record<string, string> = {};
  let totalMarks = 0;

  const responseUpdates: Array<{
    questionId: string;
    existing: CbtResponseRecord | null;
    manualMarks: number | null;
    teacherRemarks: string | null;
    needsReview: boolean;
  }> = [];

  for (const item of reviewBefore.items) {
    const qId = item.question.id;
    const upd = gradeByQ.get(qId);
    const manualMarks =
      upd !== undefined
        ? upd.manual_marks_awarded !== null && Number.isFinite(Number(upd.manual_marks_awarded))
          ? roundScore(Number(upd.manual_marks_awarded))
          : null
        : item.response?.manual_marks_awarded ?? null;
    const teacherRemarks =
      upd !== undefined
        ? upd.teacher_remarks?.trim() || null
        : item.response?.teacher_remarks ?? null;

    const autoMarks = item.response?.auto_marks_awarded ?? 0;
    const effective = manualMarks !== null ? manualMarks : autoMarks;
    questionMarks[qId] = effective;
    if (teacherRemarks) questionRemarks[qId] = teacherRemarks;
    totalMarks = roundScore(totalMarks + effective);

    responseUpdates.push({
      questionId: qId,
      existing: item.response,
      manualMarks,
      teacherRemarks,
      needsReview: upd !== undefined ? false : Boolean(item.response?.needs_manual_review),
    });
  }

  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    if (responseUpdates.length > 0) {
      await sb.from('cbt_responses').upsert(
        responseUpdates.map((u) => ({
          exam_id: exam.id,
          student_id: studentId,
          question_id: u.questionId,
          response_json: u.existing?.response_json || {},
          answer_html: u.existing?.answer_html ?? null,
          audio_file_id: u.existing?.audio_file_id ?? null,
          audio_file_url: u.existing?.audio_file_url ?? null,
          audio_file_name: u.existing?.audio_file_name ?? null,
          audio_duration_sec: u.existing?.audio_duration_sec ?? null,
          screen_rec_file_id: u.existing?.screen_rec_file_id ?? null,
          screen_rec_file_url: u.existing?.screen_rec_file_url ?? null,
          screen_rec_file_name: u.existing?.screen_rec_file_name ?? null,
          screen_rec_duration_sec: u.existing?.screen_rec_duration_sec ?? null,
          marked_for_review: u.existing?.marked_for_review ?? false,
          auto_marks_awarded: u.existing?.auto_marks_awarded ?? 0,
          manual_marks_awarded: u.manualMarks,
          teacher_remarks: u.teacherRemarks,
          needs_manual_review: u.needsReview,
          updated_at: nowIso,
        })),
        { onConflict: 'exam_id,student_id,question_id' },
      );
    }

    const updatePayload: Record<string, unknown> = {
      question_marks: questionMarks,
      question_remarks: questionRemarks,
      total_marks: totalMarks,
      is_checked: true,
      ...(input.checkedSheetFileId ? { checked_sheet_file_id: input.checkedSheetFileId } : {}),
    };

    let res = await sb.from('submissions').update(updatePayload).eq('id', sub.id).select('*').single();
    if (res.error && isMissingColumnError(res.error.message)) {
      res = await sb
        .from('submissions')
        .update({
          question_marks: { ...questionMarks, __remarks: questionRemarks, __evaluator: evaluatorName, __checked_at: nowIso },
          total_marks: totalMarks,
          is_checked: true,
          ...(input.checkedSheetFileId ? { checked_sheet_file_id: input.checkedSheetFileId } : {}),
        })
        .eq('id', sub.id)
        .select('*')
        .single();
    }
    if (res.error || !res.data) throw new Error(res.error?.message || 'Failed to save CBT review grades');
    return {
      ...mapSupabaseSubmission(res.data as Record<string, unknown>),
      evaluator_name: evaluatorName,
      checked_at: nowIso,
      needs_review_count: responseUpdates.filter((u) => u.needsReview).length,
    };
  }

  const db = getSqlite();
  const tx = db.transaction(() => {
    const up = db.prepare(`
      INSERT INTO cbt_responses (
        id, exam_id, student_id, question_id, response_json, manual_marks_awarded, teacher_remarks, needs_manual_review, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(exam_id, student_id, question_id) DO UPDATE SET
        manual_marks_awarded = excluded.manual_marks_awarded,
        teacher_remarks = excluded.teacher_remarks,
        needs_manual_review = excluded.needs_manual_review,
        updated_at = excluded.updated_at
    `);
    for (const u of responseUpdates) {
      up.run(
        u.existing?.id || crypto.randomUUID(),
        exam.id,
        studentId,
        u.questionId,
        JSON.stringify(u.existing?.response_json || {}),
        u.manualMarks,
        u.teacherRemarks,
        u.needsReview ? 1 : 0,
        nowIso,
      );
    }

    db.prepare(`
      UPDATE submissions
      SET question_marks = ?, question_remarks = ?, evaluator_name = ?, checked_at = ?,
          total_marks = ?, is_checked = 1,
          checked_sheet_file_id = COALESCE(?, checked_sheet_file_id)
      WHERE id = ?
    `).run(
      JSON.stringify(questionMarks),
      JSON.stringify(questionRemarks),
      evaluatorName,
      nowIso,
      totalMarks,
      input.checkedSheetFileId ?? null,
      sub.id,
    );
  });
  tx();

  return {
    ...sub,
    question_marks: questionMarks,
    question_remarks: questionRemarks,
    evaluator_name: evaluatorName,
    checked_at: nowIso,
    total_marks: totalMarks,
    is_checked: true,
    checked_sheet_file_id: input.checkedSheetFileId || sub.checked_sheet_file_id,
    needs_review_count: responseUpdates.filter((u) => u.needsReview).length,
  };
}

export async function attachCbtEvaluatedPdf(input: {
  examId: string;
  studentId: string;
  checkedSheetFileId: string;
}): Promise<void> {
  if (isSupabaseConfigured()) {
    const sb = getSupabaseAdmin();
    await sb
      .from('submissions')
      .update({ checked_sheet_file_id: input.checkedSheetFileId, is_checked: true })
      .eq('exam_id', input.examId)
      .eq('student_id', input.studentId);
    return;
  }
  const sub = await getOrCreateSubmission(input.examId, input.studentId);
  getSqlite()
    .prepare(`UPDATE submissions SET checked_sheet_file_id = ?, is_checked = 1 WHERE id = ?`)
    .run(input.checkedSheetFileId, sub.id);
}
