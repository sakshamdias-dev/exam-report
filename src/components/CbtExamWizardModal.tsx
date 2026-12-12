import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  Image as ImageIcon,
  Laptop,
  Layers,
  Library,
  Loader2,
  Monitor,
  Plus,
  Save,
  Search,
  Send,
  Shield,
  ShieldAlert,
  Sigma,
  Smartphone,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  apiFetch,
  fetchInstitutionRegistry,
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
  CutoffPolicy,
  Exam,
  ExamGroup,
  ExamStatus,
  InstitutionRegistryPayload,
  ScheduleMode,
  StudentGroup,
  UserProfile,
} from '../types.ts';
import {
  createDefaultCbtSection,
  createEmptyCbtQuestion,
  duplicateCbtQuestion,
  mapBlueprintToDraft,
  type CbtQuestionDraft,
  type CbtSectionDraft,
} from './CbtExamBuilder.tsx';
import { MathEquationModal } from './MathEquationModal.tsx';
import { MathHtml } from './MathHtml.tsx';
import { RichOptionEditor } from './RichOptionEditor.tsx';
import { RichTextEditor } from './RichTextEditor.tsx';

interface CbtExamWizardModalProps {
  isOpen: boolean;
  editingExam: Exam | null;
  currentUser: UserProfile;
  teachers: UserProfile[];
  students: UserProfile[];
  studentGroups: StudentGroup[];
  onClose: () => void;
  onSaved: (savedExam: Exam, status: ExamStatus) => Promise<void> | void;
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

function toLocalDatetimeInput(iso?: string | null, fallbackOffsetHours = 0): string {
  const d = iso ? new Date(iso) : new Date(Date.now() + fallbackOffsetHours * 3600_000);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toLocalDateStr(iso?: string | null): string {
  if (!iso) return new Date().toISOString().slice(0, 10);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toLocalTimeStr(iso?: string | null, fallback = '09:00'): string {
  if (!iso) return fallback;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallback;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface LocalDraftSnapshot {
  savedAt: string;
  examCode: string;
  examName: string;
  examClassName: string;
  examSubjectName: string;
  scheduleMode: ScheduleMode;
  examDate: string;
  startTime: string;
  endTime: string;
  availableFrom: string;
  availableUntil: string;
  durationMinutes: number;
  cutoffPolicy: CutoffPolicy;
  disableCopyPaste: boolean;
  requireEntireScreen: boolean;
  recordProctoring: boolean;
  allowMobileExams?: boolean;
  examinerId: string;
  multiExaminerEnabled: boolean;
  examGroups: ExamGroup[];
  selectedStudentIds: string[];
  sections: CbtSectionDraft[];
}

export const CbtExamWizardModal: React.FC<CbtExamWizardModalProps> = ({
  isOpen,
  editingExam,
  currentUser,
  teachers,
  students,
  studentGroups,
  onClose,
  onSaved,
}) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [serverExamId, setServerExamId] = useState<string | null>(editingExam?.id || null);
  const [loadingBlueprint, setLoadingBlueprint] = useState(false);

  const [registry, setRegistry] = useState<InstitutionRegistryPayload | null>(null);
  const [customSubjectMode, setCustomSubjectMode] = useState(false);

  // Teacher's mapped classes & subjects merged with active Institution Registry
  const teacherClassAssignments = currentUser.class_assignments || [];
  const teacherAssignedClassNames = useMemo(
    () =>
      Array.from(
        new Set(
          [
            ...teacherClassAssignments.map((a) => a.class_id.trim()),
            currentUser.class_name?.trim() || '',
          ].filter(Boolean),
        ),
      ).sort((a, b) => a.localeCompare(b)),
    [teacherClassAssignments, currentUser.class_name],
  );
  const activeRegistryClasses = useMemo(
    () => (registry?.classes || []).filter((c) => c.is_active),
    [registry],
  );
  const activeRegistrySubjects = useMemo(
    () => (registry?.subjects || []).filter((s) => s.is_active),
    [registry],
  );
  const allUniqueClasses = useMemo(
    () =>
      Array.from(
        new Set([
          ...activeRegistryClasses.map((c) => c.class_name),
          ...students.map((s) => s.class_name).filter((v): v is string => Boolean(v)),
        ]),
      ).sort((a, b) => a.localeCompare(b)),
    [activeRegistryClasses, students],
  );
  const classOptions =
    currentUser.role !== 'admin' &&
    currentUser.role !== 'institution_admin' &&
    teacherAssignedClassNames.length > 0
      ? teacherAssignedClassNames
      : allUniqueClasses;

  // Step 1 Metadata & Schedule & Security
  const [examCode, setExamCode] = useState(`CBT-${Math.floor(1000 + Math.random() * 9000)}`);
  const [examName, setExamName] = useState('');
  const [examClassName, setExamClassName] = useState('');
  const [examSubjectName, setExamSubjectName] = useState('');
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>('fixed');
  const [examDate, setExamDate] = useState(new Date().toISOString().slice(0, 10));
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('10:00');
  const [availableFrom, setAvailableFrom] = useState(() => toLocalDatetimeInput(null, 0));
  const [availableUntil, setAvailableUntil] = useState(() => toLocalDatetimeInput(null, 48));
  const [durationMinutes, setDurationMinutes] = useState<number>(60);
  const [cutoffPolicy, setCutoffPolicy] = useState<CutoffPolicy>('hard_cutoff');

  const [disableCopyPaste, setDisableCopyPaste] = useState(true);
  const [requireEntireScreen, setRequireEntireScreen] = useState(true);
  const [recordProctoring, setRecordProctoring] = useState(false);
  const [allowMobileExams, setAllowMobileExams] = useState(true);

  const [examinerId, setExaminerId] = useState(currentUser.id);
  const [multiExaminerEnabled, setMultiExaminerEnabled] = useState(false);
  const [examGroups, setExamGroups] = useState<ExamGroup[]>([]);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [studentClassFilter, setStudentClassFilter] = useState('all');
  const [studentSearch, setStudentSearch] = useState('');

  // Step 2 & 3 Sections & Active Question
  const [sections, setSections] = useState<CbtSectionDraft[]>(() => [createDefaultCbtSection(0)]);
  const [activeSecIdx, setActiveSecIdx] = useState(0);
  const [activeQIdx, setActiveQIdx] = useState(0);

  // Media upload state
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  // Match cell math modal
  const [cellMathTarget, setCellMathTarget] = useState<{
    sectionIdx: number;
    qIdx: number;
    kind: 'match_left' | 'match_right';
    itemId: string;
  } | null>(null);

  // Bank Importer
  const [bankOpen, setBankOpen] = useState(false);
  const [bankItems, setBankItems] = useState<CbtBankQuestionItem[]>([]);
  const [bankLoading, setBankLoading] = useState(false);
  const [bankSource, setBankSource] = useState<'all' | 'bank' | 'past'>('all');
  const [bankSearch, setBankSearch] = useState('');
  const [bankTypeFilter, setBankTypeFilter] = useState('');
  const [bankClassFilter, setBankClassFilter] = useState('');
  const [bankSubjectFilter, setBankSubjectFilter] = useState('');

  // Student Preview Modal
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [previewQIndex, setPreviewQIndex] = useState(0);

  // Save / Draft state
  const [savingStatus, setSavingStatus] = useState<'idle' | 'draft' | 'publish'>('idle');
  const [draftSyncNote, setDraftSyncNote] = useState<string | null>(null);
  const [recoverableDraft, setRecoverableDraft] = useState<LocalDraftSnapshot | null>(null);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const storageKey = `ec_cbt_wizard_draft_${currentUser.id}_${editingExam?.id || 'new'}`;

  // Initialize state when modal opens or editingExam changes
  useEffect(() => {
    if (!isOpen) return;
    setWizardError(null);
    setStep(1);
    setActiveSecIdx(0);
    setActiveQIdx(0);
    setDirty(false);
    setDraftSyncNote(null);
    setCustomSubjectMode(false);

    fetchInstitutionRegistry(currentUser.institution_id)
      .then((reg) => setRegistry(reg))
      .catch(() => {});

    if (editingExam) {
      setServerExamId(editingExam.id);
      setExamCode(editingExam.exam_code);
      setExamName(editingExam.exam_name);
      setExamClassName(editingExam.class_name || '');
      setExamSubjectName(editingExam.subject_name || '');
      setStudentClassFilter(editingExam.class_name || 'all');
      const sMode: ScheduleMode = editingExam.schedule_mode === 'flexible' ? 'flexible' : 'fixed';
      setScheduleMode(sMode);
      setExamDate(toLocalDateStr(editingExam.exam_date || editingExam.start_time));
      setStartTime(toLocalTimeStr(editingExam.start_time, '09:00'));
      setEndTime(toLocalTimeStr(editingExam.end_time, '10:00'));
      setAvailableFrom(toLocalDatetimeInput(editingExam.available_from || editingExam.start_time, 0));
      setAvailableUntil(toLocalDatetimeInput(editingExam.available_until || editingExam.end_time, 48));
      const fallbackDur = Math.max(
        5,
        Math.round(Math.max(60_000, Date.parse(editingExam.end_time) - Date.parse(editingExam.start_time)) / 60_000),
      );
      setDurationMinutes(editingExam.duration_minutes || fallbackDur || 60);
      setCutoffPolicy(editingExam.cutoff_policy === 'full_duration' ? 'full_duration' : 'hard_cutoff');
      setDisableCopyPaste(editingExam.disable_copy_paste !== false);
      setRequireEntireScreen(editingExam.require_entire_screen !== false);
      setRecordProctoring(Boolean(editingExam.record_proctoring));
      setAllowMobileExams(editingExam.allow_mobile_exams !== false);
      setExaminerId(editingExam.examiner_id || currentUser.id);
      setMultiExaminerEnabled(Boolean(editingExam.multi_examiner_enabled));
      setExamGroups(editingExam.groups || []);
      setSelectedStudentIds(editingExam.assigned_student_ids || []);
      setRecoverableDraft(null);

      setLoadingBlueprint(true);
      apiFetch<{ sections: CbtSectionBlueprint[] }>(
        `/api/exams/${encodeURIComponent(editingExam.id)}/cbt-blueprint`,
      )
        .then((res) => {
          if (res.sections && res.sections.length > 0) {
            setSections(mapBlueprintToDraft(res.sections));
          } else {
            setSections([createDefaultCbtSection(0)]);
          }
        })
        .catch((err) => {
          setWizardError(err instanceof Error ? err.message : 'Failed to load CBT blueprint');
          setSections([createDefaultCbtSection(0)]);
        })
        .finally(() => setLoadingBlueprint(false));
    } else {
      setServerExamId(null);
      setExamCode(`CBT-${Math.floor(1000 + Math.random() * 9000)}`);
      setExamName('');
      const defaultCls = teacherAssignedClassNames[0] || '';
      setExamClassName(defaultCls);
      setStudentClassFilter(defaultCls || 'all');
      const defaultSubj = defaultCls
        ? teacherClassAssignments.find(
            (a) => a.class_id.trim().toLowerCase() === defaultCls.toLowerCase() && a.subject_id,
          )?.subject_id || ''
        : '';
      setExamSubjectName(defaultSubj);
      setScheduleMode('fixed');
      setExamDate(new Date().toISOString().slice(0, 10));
      setStartTime('09:00');
      setEndTime('10:00');
      setAvailableFrom(toLocalDatetimeInput(null, 0));
      setAvailableUntil(toLocalDatetimeInput(null, 48));
      setDurationMinutes(60);
      setCutoffPolicy('hard_cutoff');
      setDisableCopyPaste(true);
      setRequireEntireScreen(true);
      setRecordProctoring(false);
      setAllowMobileExams(true);
      setExaminerId(currentUser.id);
      setMultiExaminerEnabled(false);
      setExamGroups([]);
      if (defaultCls) {
        const matched = students.filter(
          (s) => (s.class_name || '').trim().toLowerCase() === defaultCls.toLowerCase(),
        );
        setSelectedStudentIds(matched.length > 0 ? matched.map((s) => s.id) : students.map((s) => s.id));
      } else {
        setSelectedStudentIds(students.map((s) => s.id));
      }
      setSections([createDefaultCbtSection(0)]);

      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as LocalDraftSnapshot;
          if (parsed && Array.isArray(parsed.sections) && parsed.sections.length > 0 && parsed.examName) {
            setRecoverableDraft(parsed);
          } else {
            setRecoverableDraft(null);
          }
        } else {
          setRecoverableDraft(null);
        }
      } catch {
        setRecoverableDraft(null);
      }
    }
  }, [isOpen, editingExam?.id]);

  // Debounced localStorage backup
  useEffect(() => {
    if (!isOpen || loadingBlueprint) return;
    if (!dirty) return;
    const timer = window.setTimeout(() => {
      try {
        const snap: LocalDraftSnapshot = {
          savedAt: new Date().toISOString(),
          examCode,
          examName,
          examClassName,
          examSubjectName,
          scheduleMode,
          examDate,
          startTime,
          endTime,
          availableFrom,
          availableUntil,
          durationMinutes,
          cutoffPolicy,
          disableCopyPaste,
          requireEntireScreen,
          recordProctoring,
          allowMobileExams,
          examinerId,
          multiExaminerEnabled,
          examGroups,
          selectedStudentIds,
          sections,
        };
        localStorage.setItem(storageKey, JSON.stringify(snap));
        setDraftSyncNote(`Local backup saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
      } catch {
        // ignore storage quota
      }
    }, 1800);
    return () => clearTimeout(timer);
  }, [
    isOpen,
    loadingBlueprint,
    dirty,
    examCode,
    examName,
    examClassName,
    examSubjectName,
    scheduleMode,
    examDate,
    startTime,
    endTime,
    availableFrom,
    availableUntil,
    durationMinutes,
    cutoffPolicy,
    disableCopyPaste,
    requireEntireScreen,
    recordProctoring,
    allowMobileExams,
    examinerId,
    multiExaminerEnabled,
    examGroups,
    selectedStudentIds,
    sections,
  ]);

  function markDirty() {
    if (!dirty) setDirty(true);
  }

  function applyLocalRecovery(snap: LocalDraftSnapshot) {
    setExamCode(snap.examCode);
    setExamName(snap.examName);
    setExamClassName(snap.examClassName);
    setExamSubjectName(snap.examSubjectName);
    setScheduleMode(snap.scheduleMode);
    setExamDate(snap.examDate);
    setStartTime(snap.startTime);
    setEndTime(snap.endTime);
    setAvailableFrom(snap.availableFrom);
    setAvailableUntil(snap.availableUntil);
    setDurationMinutes(snap.durationMinutes);
    setCutoffPolicy(snap.cutoffPolicy);
    setDisableCopyPaste(snap.disableCopyPaste);
    setRequireEntireScreen(snap.requireEntireScreen);
    setRecordProctoring(snap.recordProctoring);
    setAllowMobileExams(snap.allowMobileExams !== false);
    setExaminerId(snap.examinerId);
    setMultiExaminerEnabled(snap.multiExaminerEnabled);
    setExamGroups(snap.examGroups || []);
    setSelectedStudentIds(snap.selectedStudentIds || []);
    setSections(snap.sections);
    setRecoverableDraft(null);
    setDraftSyncNote('Recovered unsaved local CBT draft.');
  }

  function applyClassSelection(cls: string) {
    markDirty();
    setExamClassName(cls);
    if (cls.trim()) {
      setStudentClassFilter(cls.trim());
      const matching = students
        .filter((s) => (s.class_name || '').trim().toLowerCase() === cls.trim().toLowerCase())
        .map((s) => s.id);
      setSelectedStudentIds(matching);
      const mappedSubject =
        teacherClassAssignments.find(
          (a) => a.class_id.trim().toLowerCase() === cls.trim().toLowerCase() && a.subject_id,
        )?.subject_id || '';
      if (mappedSubject) setExamSubjectName(mappedSubject);
    } else {
      setStudentClassFilter('all');
      setSelectedStudentIds(students.map((s) => s.id));
    }
  }

  function updateSection(sIdx: number, updater: (sec: CbtSectionDraft) => CbtSectionDraft) {
    markDirty();
    setSections((prev) => prev.map((s, idx) => (idx === sIdx ? updater(s) : s)));
  }

  function updateQuestion(sIdx: number, qIdx: number, updater: (q: CbtQuestionDraft) => CbtQuestionDraft) {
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
    if (file.size > 15 * 1024 * 1024) {
      setWizardError('Media attachment exceeds 15 MB limit.');
      return;
    }
    setWizardError(null);
    setUploadingMedia(true);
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
      setWizardError(err instanceof Error ? err.message : 'Media upload failed');
    } finally {
      setUploadingMedia(false);
      setUploadProgress(0);
    }
  }

  const subjectOptionsForSelectedClass = useMemo(() => {
    const names = new Set<string>();
    const clsLower = examClassName.trim().toLowerCase();
    const matchedRegClass = activeRegistryClasses.find(
      (c) => c.class_name.trim().toLowerCase() === clsLower,
    );
    if (matchedRegClass && registry?.mappings) {
      const mappedSubjectIds = new Set(
        registry.mappings
          .filter((m) => m.class_id === matchedRegClass.id)
          .map((m) => m.subject_id),
      );
      activeRegistrySubjects
        .filter((s) => mappedSubjectIds.size === 0 || mappedSubjectIds.has(s.id))
        .forEach((s) => names.add(s.subject_name));
    } else {
      activeRegistrySubjects.forEach((s) => names.add(s.subject_name));
    }
    teacherClassAssignments
      .filter((a) => !clsLower || a.class_id.trim().toLowerCase() === clsLower)
      .forEach((a) => {
        if (a.subject_id?.trim()) names.add(a.subject_id.trim());
      });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [examClassName, activeRegistryClasses, activeRegistrySubjects, registry, teacherClassAssignments]);

  async function loadBankQuestions() {
    setBankLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('source', bankSource);
      if (bankSearch.trim()) params.set('search', bankSearch.trim());
      if (bankTypeFilter) params.set('question_type', bankTypeFilter);
      if (bankClassFilter.trim()) params.set('class_name', bankClassFilter.trim());
      if (bankSubjectFilter.trim()) params.set('subject_name', bankSubjectFilter.trim());
      if (serverExamId) params.set('exclude_exam_id', serverExamId);
      const list = await apiFetch<CbtBankQuestionItem[]>(`/api/cbt/bank?${params.toString()}`);
      setBankItems(list);
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : 'Failed to load question bank');
    } finally {
      setBankLoading(false);
    }
  }

  useEffect(() => {
    if (bankOpen) void loadBankQuestions();
  }, [bankOpen, bankSource, bankTypeFilter, bankClassFilter, bankSubjectFilter]);

  function cloneBankItemIntoActiveSection(item: CbtBankQuestionItem) {
    const baseDraft: CbtQuestionDraft = {
      id: item.id,
      question_type: item.question_type,
      prompt_html: item.prompt_html,
      options_json: (Array.isArray(item.options_json)
        ? item.options_json.map((o) => ({ ...o }))
        : []) as CbtQuestionDraft['options_json'],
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
    const cloned = duplicateCbtQuestion(baseDraft);
    const targetSec = Math.min(activeSecIdx, Math.max(0, sections.length - 1));
    const nextIdx = sections[targetSec]?.questions.length || 0;
    updateSection(targetSec, (sec) => ({ ...sec, questions: [...sec.questions, cloned] }));
    setActiveSecIdx(targetSec);
    setActiveQIdx(nextIdx);
    setBankOpen(false);
  }

  const safeSecIdx = Math.min(activeSecIdx, Math.max(0, sections.length - 1));
  const activeSection = sections[safeSecIdx];
  const safeQIdx = Math.min(activeQIdx, Math.max(0, (activeSection?.questions.length || 1) - 1));
  const activeQuestion = activeSection?.questions[safeQIdx];

  const totalPoolQuestions = sections.reduce((acc, s) => acc + s.questions.length, 0);
  const totalPickedQuestions = sections.reduce(
    (acc, s) => acc + Math.min(s.questions_to_pick, s.questions.length),
    0,
  );
  const totalExamMarks =
    Math.round(
      sections.reduce((acc, s) => acc + Math.max(0, s.questions_to_pick * s.marks_per_question), 0) * 100,
    ) / 100;

  const validationIssues = useMemo(() => {
    const issues: string[] = [];
    if (!examCode.trim()) issues.push('Exam ID is required.');
    if (!examName.trim()) issues.push('Exam Name is required.');
    if (scheduleMode === 'fixed') {
      const sMs = Date.parse(`${examDate}T${startTime}:00`);
      const eMs = Date.parse(`${examDate}T${endTime}:00`);
      if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) {
        issues.push('Fixed schedule End Time must be after Start Time.');
      }
    } else {
      const fMs = Date.parse(availableFrom);
      const uMs = Date.parse(availableUntil);
      if (!Number.isFinite(fMs) || !Number.isFinite(uMs) || uMs <= fMs) {
        issues.push('Flexible window "Available Until" must be later than "Available From".');
      }
      if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
        issues.push('Allowed Test Duration (minutes) must be greater than 0.');
      }
    }
    if (selectedStudentIds.length === 0) issues.push('Assign at least one student to the exam.');
    if (multiExaminerEnabled) {
      if (examGroups.length === 0) issues.push('Configure at least one examiner group or disable Multi-Examiner.');
      const emptyEx = examGroups.find((g) => g.examiner_ids.length === 0);
      if (emptyEx) issues.push(`Examiner group "${emptyEx.group_name}" has no assigned examiner.`);
      const groupedSet = new Set(examGroups.flatMap((g) => g.student_ids));
      const unassigned = selectedStudentIds.filter((sid) => !groupedSet.has(sid)).length;
      if (unassigned > 0) issues.push(`${unassigned} selected student(s) are not assigned to an examiner group.`);
    }
    for (const sec of sections) {
      if (sec.questions.length < sec.questions_to_pick) {
        issues.push(`"${sec.section_title}" pool has ${sec.questions.length} Qs but requires ${sec.questions_to_pick}.`);
      }
      sec.questions.forEach((q, qi) => {
        const plain = q.prompt_html.replace(/<[^>]+>/g, '').trim();
        if (!plain && !q.prompt_html.includes('data-tex')) {
          issues.push(`"${sec.section_title}" Q${qi + 1} is missing prompt text.`);
        }
        if (q.question_type === 'mcq_single' || q.question_type === 'mcq_multi') {
          const validOpts = (q.options_json as CbtOptionItem[]).filter(
            (o) => (o.html && o.html.replace(/<[^>]+>/g, '').trim()) || o.image_file_id || o.image_url,
          );
          if (validOpts.length < 2) {
            issues.push(`"${sec.section_title}" Q${qi + 1} needs at least 2 filled or image options.`);
          }
          if (
            q.question_type === 'mcq_multi' &&
            (!q.key.correct_answer_json.option_ids || q.key.correct_answer_json.option_ids.length === 0)
          ) {
            issues.push(`"${sec.section_title}" Q${qi + 1} needs at least 1 checked correct option.`);
          }
        }
        if (q.question_type === 'fill_blank') {
          const variants = (q.key.correct_answer_json.accepted_answers || []).map((v) => v.trim()).filter(Boolean);
          if (variants.length === 0) {
            issues.push(`"${sec.section_title}" Q${qi + 1} needs at least one accepted fill-blank answer.`);
          }
        }
      });
    }
    return issues;
  }, [
    examCode,
    examName,
    scheduleMode,
    examDate,
    startTime,
    endTime,
    availableFrom,
    availableUntil,
    durationMinutes,
    selectedStudentIds,
    multiExaminerEnabled,
    examGroups,
    sections,
  ]);

  // Student Preview Questions
  const previewQuestions = useMemo(() => {
    const out: Array<{ sec: CbtSectionDraft; q: CbtQuestionDraft; shuffledOpts: CbtOptionItem[] }> = [];
    for (const sec of sections) {
      const picked = sec.questions.slice(0, Math.min(sec.questions_to_pick, sec.questions.length));
      for (const q of picked) {
        let opts: CbtOptionItem[] = [];
        if (q.question_type === 'mcq_single' || q.question_type === 'mcq_multi') {
          const list = [...(q.options_json as CbtOptionItem[])];
          opts = q.shuffle_options ? [...list].reverse() : list;
        }
        out.push({ sec, q, shuffledOpts: opts });
      }
    }
    return out;
  }, [sections]);

  async function persistExam(targetStatus: ExamStatus) {
    setWizardError(null);
    if (targetStatus === 'published' && validationIssues.length > 0) {
      setWizardError(validationIssues[0]);
      setStep(4);
      return;
    }
    if (!examCode.trim() || !examName.trim()) {
      setWizardError('Exam ID and Exam Name are required even for drafts.');
      setStep(1);
      return;
    }

    setSavingStatus(targetStatus === 'draft' ? 'draft' : 'publish');
    try {
      const startIso =
        scheduleMode === 'flexible'
          ? new Date(availableFrom || Date.now()).toISOString()
          : new Date(`${examDate}T${startTime}:00`).toISOString();
      const endIso =
        scheduleMode === 'flexible'
          ? new Date(availableUntil || Date.now() + 48 * 3600_000).toISOString()
          : new Date(`${examDate}T${endTime}:00`).toISOString();
      const computedDurationMins =
        scheduleMode === 'flexible'
          ? Math.max(5, Number(durationMinutes || 60))
          : Math.max(5, Math.round((Date.parse(endIso) - Date.parse(startIso)) / 60_000));

      const savedExam = await apiFetch<Exam>('/api/exams', {
        method: 'POST',
        body: JSON.stringify({
          id: serverExamId || undefined,
          exam_code: examCode.trim(),
          exam_name: examName.trim(),
          exam_mode: 'cbt',
          status: targetStatus,
          schedule_mode: scheduleMode,
          available_from: scheduleMode === 'flexible' ? startIso : null,
          available_until: scheduleMode === 'flexible' ? endIso : null,
          duration_minutes: computedDurationMins,
          cutoff_policy: cutoffPolicy,
          disable_copy_paste: disableCopyPaste,
          require_entire_screen: requireEntireScreen,
          record_proctoring: recordProctoring,
          allow_mobile_exams: allowMobileExams,
          class_name: examClassName.trim() || null,
          subject_name: examSubjectName.trim() || null,
          exam_date: scheduleMode === 'flexible' ? startIso.slice(0, 10) : examDate,
          start_time: startIso,
          end_time: endIso,
          submission_window_mins: 1,
          examiner_id: examinerId,
          multi_examiner_enabled: multiExaminerEnabled,
          groups: multiExaminerEnabled ? examGroups : [],
          assigned_student_ids: selectedStudentIds,
        }),
      });

      setServerExamId(savedExam.id);

      // Persist CBT blueprint (for drafts, validate minimally if any question has prompt; otherwise skip blueprint error on empty draft)
      const hasAnyPrompt = sections.some((s) =>
        s.questions.some((q) => q.prompt_html.replace(/<[^>]+>/g, '').trim() || q.prompt_html.includes('data-tex')),
      );
      if (targetStatus === 'published' || hasAnyPrompt) {
        const bpRes = await apiFetch<{ exam: Exam; sections: CbtSectionBlueprint[] }>(
          `/api/exams/${encodeURIComponent(savedExam.id)}/cbt-blueprint`,
          {
            method: 'PUT',
            body: JSON.stringify({
              sections: sections.map((sec, sIdx) => ({
                id: sec.id,
                section_title: sec.section_title,
                sort_order: sIdx,
                questions_to_pick: sec.questions_to_pick,
                marks_per_question: sec.marks_per_question,
                negative_marks: sec.negative_marks,
                questions: sec.questions.map((q, qIdx) => ({
                  id: q.id,
                  question_type: q.question_type,
                  prompt_html: q.prompt_html,
                  options_json: q.options_json,
                  media_url: q.media_url,
                  media_file_id: q.media_file_id,
                  media_type: q.media_type,
                  shuffle_options: q.shuffle_options,
                  is_in_bank: q.is_in_bank,
                  sort_order: qIdx,
                  key: q.key,
                })),
              })),
            }),
          },
        );
        if (bpRes.sections && bpRes.sections.length > 0) {
          setSections(mapBlueprintToDraft(bpRes.sections));
        }
        try {
          localStorage.removeItem(storageKey);
        } catch {
          // ignore
        }
        setDirty(false);
        setDraftSyncNote(
          targetStatus === 'draft'
            ? `Saved draft to server at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
            : 'Published cleanly',
        );
        await onSaved(bpRes.exam || savedExam, targetStatus);
      } else {
        setDirty(false);
        setDraftSyncNote(
          `Metadata draft saved at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
        );
        await onSaved(savedExam, targetStatus);
      }
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : 'Failed to save CBT examination');
    } finally {
      setSavingStatus('idle');
    }
  }

  if (!isOpen || typeof document === 'undefined') return null;

  const filteredStudents = students.filter((st) => {
    if (
      studentClassFilter !== 'all' &&
      (st.class_name || '').trim().toLowerCase() !== studentClassFilter.trim().toLowerCase()
    ) {
      return false;
    }
    if (studentSearch.trim()) {
      const q = studentSearch.trim().toLowerCase();
      return (
        st.full_name.toLowerCase().includes(q) ||
        (st.candidate_or_staff_id || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const modalContent = (
    <div
      id="cbtExamModal"
      role="dialog"
      aria-modal="true"
      aria-label="Computer-Based Test Exam Builder Wizard"
      className="fixed inset-0 z-[105] bg-slate-900/75 flex flex-col ec-backdrop-fade"
    >
      {/* Fullscreen Container */}
      <div className="bg-[#F8FAFC] w-full h-full flex flex-col overflow-hidden">
        {/* Top Modal Header */}
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[var(--ec-primary-soft)] text-[var(--ec-primary-text)] flex items-center justify-center shrink-0">
              <Laptop className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-display font-bold text-base sm:text-lg text-[var(--ec-secondary-text)] truncate">
                  {editingExam ? `Edit CBT — ${examName || examCode}` : 'Create Computer-Based Test (CBT)'}
                </h2>
                <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                  {examCode || 'NEW'}
                </span>
              </div>
              <p className="text-xs text-slate-500 flex items-center gap-2">
                <span className="tabular-nums">
                  {sections.length} Sections · {totalPickedQuestions}/{totalPoolQuestions} Qs · {totalExamMarks} Marks
                </span>
                {draftSyncNote && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-700 font-medium">{draftSyncNote}</span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setPreviewQIndex(0);
                setPreviewOpen(true);
              }}
              className="min-h-[40px] px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 flex items-center gap-1.5"
            >
              <Eye className="w-4 h-4 text-[var(--ec-primary-text)]" />
              <span>Preview as Student</span>
            </button>

            <button
              type="button"
              disabled={savingStatus !== 'idle'}
              onClick={() => void persistExam('draft')}
              className="min-h-[40px] px-3.5 rounded-lg border border-[var(--ec-primary)] bg-white hover:bg-[var(--ec-primary-soft)] text-[var(--ec-primary-text)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              {savingStatus === 'draft' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>Save as Draft</span>
            </button>

            <button
              type="button"
              disabled={savingStatus !== 'idle'}
              onClick={() => void persistExam('published')}
              className="min-h-[40px] px-4 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              {savingStatus === 'publish' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span>{editingExam?.status === 'published' ? 'Update CBT' : 'Publish CBT'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] min-w-[40px] rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 flex items-center justify-center"
              title="Close Wizard"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* 4-Step Progress Stepper */}
        <div className="bg-white border-b border-slate-200 px-4 sm:px-6 py-2.5 shrink-0 overflow-x-auto">
          <div className="max-w-5xl mx-auto grid grid-cols-4 gap-2 min-w-[600px]">
            {(
              [
                { n: 1, label: 'Metadata, Schedule & Security', icon: Clock },
                { n: 2, label: 'Sections & Pooling', icon: Layers },
                { n: 3, label: 'Questions & Bank', icon: Sigma },
                { n: 4, label: 'Review & Publish', icon: CheckCircle2 },
              ] as const
            ).map((s) => {
              const Icon = s.icon;
              const isActive = step === s.n;
              const isDone = step > s.n;
              return (
                <button
                  key={s.n}
                  type="button"
                  onClick={() => setStep(s.n)}
                  className={`min-h-[42px] px-3 py-2 rounded-lg border text-left flex items-center gap-2.5 transition-all ${
                    isActive
                      ? 'border-[var(--ec-primary)] bg-[var(--ec-primary-soft)] text-[var(--ec-secondary-text)] font-bold'
                      : isDone
                        ? 'border-emerald-200 bg-emerald-50/50 text-emerald-800 font-semibold'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 font-medium'
                  }`}
                >
                  <span
                    className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${
                      isActive
                        ? 'bg-[var(--ec-primary)] text-[var(--ec-on-primary)]'
                        : isDone
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {isDone ? <Check className="w-3.5 h-3.5" /> : s.n}
                  </span>
                  <Icon className="w-4 h-4 shrink-0 hidden md:block" />
                  <span className="text-xs truncate">{s.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Recovery & Error Banners */}
        <div className="px-4 sm:px-6 pt-3 max-w-6xl mx-auto w-full space-y-2 shrink-0">
          {recoverableDraft && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
              <span>
                Unsaved local CBT draft found for <strong>{recoverableDraft.examName}</strong> (saved{' '}
                {new Date(recoverableDraft.savedAt).toLocaleTimeString()}). Restore it?
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => applyLocalRecovery(recoverableDraft)}
                  className="px-3 py-1.5 rounded-md bg-amber-700 text-white font-semibold hover:bg-amber-800"
                >
                  Restore Draft
                </button>
                <button
                  type="button"
                  onClick={() => {
                    localStorage.removeItem(storageKey);
                    setRecoverableDraft(null);
                  }}
                  className="px-2.5 py-1.5 rounded-md border border-amber-300 text-amber-800 hover:bg-amber-100"
                >
                  Discard
                </button>
              </div>
            </div>
          )}

          {wizardError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700 flex items-center justify-between">
              <span className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{wizardError}</span>
              </span>
              <button type="button" onClick={() => setWizardError(null)} className="underline ml-3">
                Dismiss
              </button>
            </div>
          )}
        </div>

        {/* Main Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4">
          {loadingBlueprint ? (
            <div className="max-w-5xl mx-auto space-y-4">
              <div className="h-32 rounded-xl border border-slate-200 ec-shimmer" />
              <div className="h-64 rounded-xl border border-slate-200 ec-shimmer" />
            </div>
          ) : step === 1 ? (
            <div className="max-w-5xl mx-auto space-y-5">
              {/* Metadata Card */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <h3 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                  1. Examination Identity &amp; Class Mapping
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Exam ID</label>
                    <input
                      type="text"
                      value={examCode}
                      onChange={(e) => {
                        markDirty();
                        setExamCode(e.target.value);
                      }}
                      className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 font-mono text-sm"
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Exam Name</label>
                    <input
                      type="text"
                      value={examName}
                      onChange={(e) => {
                        markDirty();
                        setExamName(e.target.value);
                      }}
                      placeholder="e.g. Semester II Physics CBT"
                      className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Class / Batch</label>
                    <select
                      value={examClassName}
                      onChange={(e) => applyClassSelection(e.target.value)}
                      className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm bg-white"
                    >
                      <option value="">All Institution Classes</option>
                      {classOptions.map((cls) => (
                        <option key={cls} value={cls}>
                          {cls}
                        </option>
                      ))}
                      {examClassName && !classOptions.includes(examClassName) && (
                        <option value={examClassName}>{examClassName}</option>
                      )}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Subject / Course</label>
                    {subjectOptionsForSelectedClass.length > 0 && !customSubjectMode ? (
                      <select
                        value={
                          subjectOptionsForSelectedClass.includes(examSubjectName)
                            ? examSubjectName
                            : examSubjectName
                              ? '__custom__'
                              : ''
                        }
                        onChange={(e) => {
                          markDirty();
                          const val = e.target.value;
                          if (val === '__custom__') {
                            setCustomSubjectMode(true);
                          } else {
                            setExamSubjectName(val);
                          }
                        }}
                        className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm bg-white"
                      >
                        <option value="">Select Subject...</option>
                        {subjectOptionsForSelectedClass.map((subj) => (
                          <option key={subj} value={subj}>
                            {subj}
                          </option>
                        ))}
                        {examSubjectName && !subjectOptionsForSelectedClass.includes(examSubjectName) && (
                          <option value={examSubjectName}>{examSubjectName}</option>
                        )}
                        <option value="__custom__">+ Custom Subject...</option>
                      </select>
                    ) : (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={examSubjectName}
                          onChange={(e) => {
                            markDirty();
                            setExamSubjectName(e.target.value);
                          }}
                          placeholder="e.g. Physics"
                          className="flex-1 min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                        />
                        {subjectOptionsForSelectedClass.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setCustomSubjectMode(false)}
                            className="min-h-[42px] px-2.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Registry
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Schedule Card (Fixed vs Flexible Window) */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                      2. Scheduling Mode
                    </h3>
                    <p className="text-xs text-slate-500">
                      Choose a simultaneous Fixed Slot or a Flexible Window where each student gets their own countdown upon starting.
                    </p>
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-300 p-1 bg-slate-50">
                    <button
                      type="button"
                      onClick={() => {
                        markDirty();
                        setScheduleMode('fixed');
                      }}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                        scheduleMode === 'fixed'
                          ? 'bg-[var(--ec-primary)] text-[var(--ec-on-primary)]'
                          : 'text-slate-700 hover:bg-white'
                      }`}
                    >
                      Fixed Time Slot
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        markDirty();
                        setScheduleMode('flexible');
                        setRecordProctoring(true);
                      }}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                        scheduleMode === 'flexible'
                          ? 'bg-[var(--ec-primary)] text-[var(--ec-on-primary)]'
                          : 'text-slate-700 hover:bg-white'
                      }`}
                    >
                      Flexible Window (Anytime)
                    </button>
                  </div>
                </div>

                {scheduleMode === 'fixed' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Exam Date</label>
                      <input
                        type="date"
                        value={examDate}
                        onChange={(e) => {
                          markDirty();
                          setExamDate(e.target.value);
                        }}
                        className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Start Time</label>
                      <input
                        type="time"
                        value={startTime}
                        onChange={(e) => {
                          markDirty();
                          setStartTime(e.target.value);
                        }}
                        className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">End Time</label>
                      <input
                        type="time"
                        value={endTime}
                        onChange={(e) => {
                          markDirty();
                          setEndTime(e.target.value);
                        }}
                        className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Available From</label>
                      <input
                        type="datetime-local"
                        value={availableFrom}
                        onChange={(e) => {
                          markDirty();
                          setAvailableFrom(e.target.value);
                        }}
                        className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Available Until</label>
                      <input
                        type="datetime-local"
                        value={availableUntil}
                        onChange={(e) => {
                          markDirty();
                          setAvailableUntil(e.target.value);
                        }}
                        className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Allowed Duration (mins)
                      </label>
                      <input
                        type="number"
                        min={5}
                        max={480}
                        value={durationMinutes}
                        onChange={(e) => {
                          markDirty();
                          setDurationMinutes(Math.max(5, Number(e.target.value || 60)));
                        }}
                        className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Window Cutoff Policy</label>
                      <select
                        value={cutoffPolicy}
                        onChange={(e) => {
                          markDirty();
                          setCutoffPolicy(e.target.value as CutoffPolicy);
                        }}
                        className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-xs bg-white"
                      >
                        <option value="hard_cutoff">Hard Cutoff at Window Close</option>
                        <option value="full_duration">Allow Full Duration Once Started</option>
                      </select>
                    </div>
                  </div>
                )}
              </div>

              {/* Proctoring & Security Card */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h3 className="font-display font-bold text-base text-[var(--ec-secondary-text)] flex items-center gap-2">
                  <Shield className="w-4 h-4 text-[var(--ec-primary-text)]" />
                  <span>3. Proctoring &amp; Anti-Cheat Controls</span>
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <label className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={disableCopyPaste}
                      onChange={(e) => {
                        markDirty();
                        setDisableCopyPaste(e.target.checked);
                      }}
                      className="mt-0.5 w-4 h-4 accent-[var(--ec-primary)]"
                    />
                    <div>
                      <p className="text-xs font-semibold text-slate-800">Disable Copy / Paste / Context Menu</p>
                      <p className="text-[11px] text-slate-500">Blocks clipboard &amp; drag-drop inside answers.</p>
                    </div>
                  </label>

                  <label className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={requireEntireScreen}
                      onChange={(e) => {
                        markDirty();
                        setRequireEntireScreen(e.target.checked);
                      }}
                      className="mt-0.5 w-4 h-4 accent-[var(--ec-primary)]"
                    />
                    <div>
                      <p className="text-xs font-semibold text-slate-800">Require Entire Screen Share</p>
                      <p className="text-[11px] text-slate-500">Desktop: rejects single-tab shares &amp; locks on stop.</p>
                    </div>
                  </label>

                  <label className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={recordProctoring}
                      onChange={(e) => {
                        markDirty();
                        setRecordProctoring(e.target.checked);
                      }}
                      className="mt-0.5 w-4 h-4 accent-[var(--ec-primary)]"
                    />
                    <div>
                      <p className="text-xs font-semibold text-slate-800">Record Screen + Webcam PiP</p>
                      <p className="text-[11px] text-slate-500">Uploads 4-min WebM chunks to Drive for playback.</p>
                    </div>
                  </label>

                  <label className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowMobileExams}
                      onChange={(e) => {
                        markDirty();
                        setAllowMobileExams(e.target.checked);
                      }}
                      className="mt-0.5 w-4 h-4 accent-[var(--ec-primary)]"
                    />
                    <div>
                      <p className="text-xs font-semibold text-slate-800 flex items-center gap-1">
                        <Smartphone className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                        <span>Allow Mobile Candidates</span>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Fullscreen lock + front camera + mic (blocks split-screen).
                      </p>
                    </div>
                  </label>
                </div>
              </div>

              {/* Candidate & Examiner Assignment Card */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-display font-bold text-base text-[var(--ec-secondary-text)] flex items-center gap-2">
                    <Users className="w-4 h-4 text-[var(--ec-primary-text)]" />
                    <span>4. Candidates ({selectedStudentIds.length} selected) &amp; Examiners</span>
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={studentClassFilter}
                      onChange={(e) => setStudentClassFilter(e.target.value)}
                      className="min-h-[36px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
                    >
                      <option value="all">All Classes</option>
                      {allUniqueClasses.map((cls) => (
                        <option key={cls} value={cls}>
                          {cls}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={studentSearch}
                      onChange={(e) => setStudentSearch(e.target.value)}
                      placeholder="Filter students..."
                      className="min-h-[36px] rounded-lg border border-slate-300 px-2.5 text-xs w-40"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        markDirty();
                        setSelectedStudentIds(filteredStudents.map((s) => s.id));
                      }}
                      className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 text-xs font-medium hover:bg-slate-50"
                    >
                      Select Visible
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        markDirty();
                        setSelectedStudentIds([]);
                      }}
                      className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 text-xs font-medium hover:bg-slate-50"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {studentGroups.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-slate-500">Quick Load Group:</span>
                    {studentGroups.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => {
                          markDirty();
                          setSelectedStudentIds((prev) => Array.from(new Set([...prev, ...g.student_ids])));
                        }}
                        className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-medium"
                      >
                        + {g.group_name} ({g.student_ids.length})
                      </button>
                    ))}
                  </div>
                )}

                <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {filteredStudents.length === 0 ? (
                    <p className="p-4 text-xs text-slate-500 text-center">No students match the current filter.</p>
                  ) : (
                    filteredStudents.map((st) => {
                      const checked = selectedStudentIds.includes(st.id);
                      return (
                        <label
                          key={st.id}
                          className="px-3 py-2 flex items-center justify-between gap-2 text-xs hover:bg-slate-50 cursor-pointer"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                markDirty();
                                setSelectedStudentIds((prev) =>
                                  e.target.checked ? [...prev, st.id] : prev.filter((id) => id !== st.id),
                                );
                              }}
                              className="w-4 h-4 accent-[var(--ec-primary)]"
                            />
                            <span className="font-semibold text-slate-800 truncate">{st.full_name}</span>
                            <span className="font-mono text-slate-500">{st.candidate_or_staff_id}</span>
                          </span>
                          <span className="text-slate-500 shrink-0">{st.class_name || '—'}</span>
                        </label>
                      );
                    })
                  )}
                </div>

                {/* Examiner Routing */}
                <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <label className="text-xs font-semibold text-slate-700">Primary Examiner:</label>
                    <select
                      value={examinerId}
                      onChange={(e) => {
                        markDirty();
                        setExaminerId(e.target.value);
                      }}
                      className="min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs bg-white"
                    >
                      {(teachers.length > 0 ? teachers : [currentUser]).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.full_name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={multiExaminerEnabled}
                      onChange={(e) => {
                        markDirty();
                        setMultiExaminerEnabled(e.target.checked);
                        if (e.target.checked && examGroups.length === 0 && selectedStudentIds.length > 0) {
                          const half = Math.ceil(selectedStudentIds.length / 2);
                          setExamGroups([
                            {
                              id: `grp_${Date.now()}_a`,
                              group_name: 'Group A',
                              examiner_id: examinerId,
                              examiner_ids: [examinerId],
                              student_ids: selectedStudentIds.slice(0, half),
                              results_returned: false,
                            },
                            {
                              id: `grp_${Date.now()}_b`,
                              group_name: 'Group B',
                              examiner_id: teachers[1]?.id || examinerId,
                              examiner_ids: [teachers[1]?.id || examinerId],
                              student_ids: selectedStudentIds.slice(half),
                              results_returned: false,
                            },
                          ]);
                        }
                      }}
                      className="w-4 h-4 accent-[var(--ec-primary)]"
                    />
                    <span>Enable Multi-Examiner Groups</span>
                  </label>
                </div>
              </div>
            </div>
          ) : step === 2 ? (
            <div className="max-w-5xl mx-auto space-y-4">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                    Sections &amp; Question Pooling Rules
                  </h3>
                  <p className="text-xs text-slate-500">
                    Define exam sections, how many questions are drawn per student from each pool, and positive/negative marking.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    markDirty();
                    const ns = createDefaultCbtSection(sections.length);
                    setSections((prev) => [...prev, ns]);
                  }}
                  className="min-h-[40px] px-3.5 rounded-lg bg-[var(--ec-primary)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Section</span>
                </button>
              </div>

              <div className="space-y-3">
                {sections.map((sec, sIdx) => {
                  const poolShort = sec.questions.length < sec.questions_to_pick;
                  return (
                    <div key={sec.id} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                          <span className="font-mono text-xs font-bold text-slate-500">S{sIdx + 1}</span>
                          <input
                            type="text"
                            value={sec.section_title}
                            onChange={(e) =>
                              updateSection(sIdx, (prev) => ({ ...prev, section_title: e.target.value }))
                            }
                            className="flex-1 min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm font-semibold text-[var(--ec-secondary-text)]"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-xs font-semibold tabular-nums ${
                              poolShort ? 'text-red-600' : 'text-emerald-700'
                            }`}
                          >
                            Pool: {sec.questions.length} Qs · Draws {sec.questions_to_pick}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveSecIdx(sIdx);
                              setActiveQIdx(0);
                              setStep(3);
                            }}
                            className="min-h-[36px] px-3 rounded-lg border border-[var(--ec-primary)] text-[var(--ec-primary-text)] text-xs font-semibold hover:bg-[var(--ec-primary-soft)]"
                          >
                            Author Questions
                          </button>
                          {sections.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                markDirty();
                                setSections((prev) => prev.filter((_, idx) => idx !== sIdx));
                              }}
                              className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 text-slate-500 hover:text-red-600 flex items-center justify-center"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
                            Questions to Pick / Student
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
                            className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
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
                            className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">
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
                            className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : step === 3 ? (
            <div className="max-w-[1440px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* Left Split Navigator */}
              <aside className="lg:col-span-4 xl:col-span-3 bg-white border border-slate-200 rounded-xl p-3.5 space-y-3 lg:sticky lg:top-0">
                <div className="flex items-center justify-between gap-2">
                  <select
                    aria-label="Select CBT Section"
                    value={safeSecIdx}
                    onChange={(e) => {
                      setActiveSecIdx(Number(e.target.value));
                      setActiveQIdx(0);
                    }}
                    className="flex-1 min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs font-semibold bg-white"
                  >
                    {sections.map((s, idx) => (
                      <option key={s.id} value={idx}>
                        {s.section_title} ({s.questions.length} Qs)
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const nq = createEmptyCbtQuestion('mcq_single');
                      const nextIdx = activeSection.questions.length;
                      updateSection(safeSecIdx, (sec) => ({
                        ...sec,
                        questions: [...sec.questions, nq],
                      }));
                      setActiveQIdx(nextIdx);
                    }}
                    className="min-h-[38px] px-2.5 rounded-lg bg-[var(--ec-primary)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>New Question</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBankClassFilter(examClassName);
                      setBankSubjectFilter(examSubjectName);
                      setBankOpen(true);
                    }}
                    className="min-h-[38px] px-2.5 rounded-lg border border-[var(--ec-primary)] text-[var(--ec-primary-text)] hover:bg-[var(--ec-primary-soft)] text-xs font-semibold flex items-center justify-center gap-1"
                  >
                    <Library className="w-3.5 h-3.5" />
                    <span>Question Bank</span>
                  </button>
                </div>

                <div className="space-y-1.5 max-h-[54vh] overflow-y-auto pr-1">
                  {activeSection?.questions.map((q, qIdx) => {
                    const isCur = qIdx === safeQIdx;
                    const plain = q.prompt_html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                    const ready = Boolean(plain || q.prompt_html.includes('data-tex'));
                    return (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => setActiveQIdx(qIdx)}
                        className={`w-full text-left p-2.5 rounded-lg border transition-colors flex items-start gap-2.5 ${
                          isCur
                            ? 'border-[var(--ec-primary)] bg-[var(--ec-primary-soft)]/70'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className={`mt-0.5 w-6 h-6 rounded-md text-[11px] font-mono font-bold flex items-center justify-center shrink-0 ${
                            isCur
                              ? 'bg-[var(--ec-primary)] text-[var(--ec-on-primary)]'
                              : ready
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {qIdx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-semibold text-slate-600">
                              {QUESTION_TYPE_LABELS[q.question_type].split('—')[0].trim()}
                            </span>
                            {q.is_in_bank && <Bookmark className="w-3 h-3 text-emerald-600 shrink-0" />}
                          </div>
                          <p className="text-xs text-slate-800 truncate mt-0.5">
                            {plain || 'Untitled question'}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </aside>

              {/* Right Focused Question Authoring Canvas */}
              {activeQuestion && (
                <div className="lg:col-span-8 xl:col-span-9 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="font-mono text-sm font-bold text-[var(--ec-secondary-text)]">
                        {activeSection.section_title} · Q{safeQIdx + 1}
                      </span>
                      <select
                        value={activeQuestion.question_type}
                        onChange={(e) =>
                          changeQuestionType(safeSecIdx, safeQIdx, e.target.value as CbtQuestionType)
                        }
                        className="min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-semibold bg-white"
                      >
                        {(Object.keys(QUESTION_TYPE_LABELS) as CbtQuestionType[]).map((t) => (
                          <option key={t} value={t}>
                            {QUESTION_TYPE_LABELS[t]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {(activeQuestion.question_type === 'mcq_single' ||
                        activeQuestion.question_type === 'mcq_multi' ||
                        activeQuestion.question_type === 'match') && (
                        <label className="text-xs text-slate-700 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={activeQuestion.shuffle_options}
                            onChange={(e) =>
                              updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                                ...prev,
                                shuffle_options: e.target.checked,
                              }))
                            }
                            className="w-3.5 h-3.5 accent-[var(--ec-primary)]"
                          />
                          <span>Shuffle Options</span>
                        </label>
                      )}

                      <label className="text-xs font-medium text-slate-700 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={activeQuestion.is_in_bank}
                          onChange={(e) =>
                            updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                              ...prev,
                              is_in_bank: e.target.checked,
                            }))
                          }
                          className="w-3.5 h-3.5 accent-[var(--ec-primary)]"
                        />
                        <Bookmark className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                        <span>Save to Bank</span>
                      </label>

                      <button
                        type="button"
                        onClick={() => {
                          const dup = duplicateCbtQuestion(activeQuestion);
                          updateSection(safeSecIdx, (prev) => {
                            const nextQs = [...prev.questions];
                            nextQs.splice(safeQIdx + 1, 0, dup);
                            return { ...prev, questions: nextQs };
                          });
                          setActiveQIdx(safeQIdx + 1);
                        }}
                        className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 flex items-center gap-1.5"
                        title="Duplicate this question including media, equations, and remapped answer keys"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>Duplicate</span>
                      </button>

                      <button
                        type="button"
                        disabled={activeSection.questions.length <= 1}
                        onClick={() => {
                          updateSection(safeSecIdx, (prev) => ({
                            ...prev,
                            questions: prev.questions.filter((_, idx) => idx !== safeQIdx),
                          }));
                          setActiveQIdx((idx) => Math.max(0, idx - 1));
                        }}
                        className="min-h-[36px] min-w-[36px] rounded-lg border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-40 flex items-center justify-center"
                        title="Delete Question"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Prompt Rich Text Editor */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Question Prompt (Font Size, Text Color, Highlight, Alignment, Line Spacing, Tables &amp; MathLive Equations)
                    </label>
                    <RichTextEditor
                      value={activeQuestion.prompt_html}
                      onChange={(html) =>
                        updateQuestion(safeSecIdx, safeQIdx, (prev) => ({ ...prev, prompt_html: html }))
                      }
                      placeholder="Write question prompt, paste formatted statements, or click Insert Equation..."
                      minHeightClass="min-h-[140px]"
                    />
                  </div>

                  {/* Media Upload */}
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700">
                        Question Diagram / Video Attachment (Optional)
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="min-h-[34px] px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer">
                          <ImageIcon className="w-3.5 h-3.5 text-[var(--ec-primary-text)]" />
                          <span>Upload Image</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            onChange={(e) => void handleUploadQuestionMedia(e, safeSecIdx, safeQIdx, 'image')}
                            className="hidden"
                          />
                        </label>
                        <label className="min-h-[34px] px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer">
                          <Video className="w-3.5 h-3.5 text-[var(--ec-accent-text)]" />
                          <span>Upload Video</span>
                          <input
                            type="file"
                            accept="video/mp4,video/webm"
                            onChange={(e) => void handleUploadQuestionMedia(e, safeSecIdx, safeQIdx, 'video')}
                            className="hidden"
                          />
                        </label>
                      </div>
                    </div>

                    {uploadingMedia && (
                      <div className="w-full bg-slate-200 h-2 rounded overflow-hidden">
                        <div className="h-full bg-[var(--ec-primary)]" style={{ width: `${uploadProgress}%` }} />
                      </div>
                    )}

                    {(activeQuestion.media_file_id || activeQuestion.media_url) && (
                      <div className="flex items-start justify-between gap-3 pt-1">
                        {activeQuestion.media_type === 'video' ? (
                          <video
                            controls
                            src={
                              activeQuestion.media_file_id
                                ? getAuthorizedFileUrl(activeQuestion.media_file_id)
                                : activeQuestion.media_url || undefined
                            }
                            className="max-h-44 rounded-lg border border-slate-200 bg-black"
                          />
                        ) : (
                          <img
                            src={
                              activeQuestion.media_file_id
                                ? getAuthorizedFileUrl(activeQuestion.media_file_id)
                                : activeQuestion.media_url || undefined
                            }
                            alt="Question attachment"
                            className="max-h-44 rounded-lg border border-slate-200 object-contain bg-white"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                              ...prev,
                              media_url: null,
                              media_file_id: null,
                              media_type: null,
                            }))
                          }
                          className="px-2.5 py-1 rounded border border-red-200 text-xs text-red-600 hover:bg-red-50"
                        >
                          Remove Media
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Type-specific Answer & Options */}
                  {(activeQuestion.question_type === 'mcq_single' ||
                    activeQuestion.question_type === 'mcq_multi') && (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-700">
                          Rich Options — Click check circle to mark correct answer, click any option box to format text/math or attach image
                        </span>
                        {activeQuestion.question_type === 'mcq_multi' && (
                          <select
                            value={activeQuestion.key.grading_mode}
                            onChange={(e) =>
                              updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                                ...prev,
                                key: { ...prev.key, grading_mode: e.target.value as CbtGradingMode },
                              }))
                            }
                            className="min-h-[34px] rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium"
                          >
                            <option value="exact">Exact Match All-or-Nothing</option>
                            <option value="partial">Partial Credit (Proportional)</option>
                          </select>
                        )}
                      </div>

                      {(activeQuestion.options_json as CbtOptionItem[]).map((opt, oIdx) => {
                        const isCorrect =
                          activeQuestion.question_type === 'mcq_single'
                            ? activeQuestion.key.correct_answer_json.option_id === opt.id
                            : (activeQuestion.key.correct_answer_json.option_ids || []).includes(opt.id);

                        return (
                          <RichOptionEditor
                            key={opt.id}
                            option={opt}
                            label={String.fromCharCode(65 + oIdx)}
                            examCode={examCode || 'CBT'}
                            multiSelect={activeQuestion.question_type === 'mcq_multi'}
                            isSelectedCorrect={isCorrect}
                            canRemove={(activeQuestion.options_json as CbtOptionItem[]).length > 2}
                            onToggleCorrect={() => {
                              updateQuestion(safeSecIdx, safeQIdx, (prev) => {
                                if (prev.question_type === 'mcq_single') {
                                  return {
                                    ...prev,
                                    key: { ...prev.key, correct_answer_json: { option_id: opt.id } },
                                  };
                                }
                                const cur = prev.key.correct_answer_json.option_ids || [];
                                const next = cur.includes(opt.id)
                                  ? cur.filter((id) => id !== opt.id)
                                  : [...cur, opt.id];
                                return {
                                  ...prev,
                                  key: { ...prev.key, correct_answer_json: { option_ids: next } },
                                };
                              });
                            }}
                            onChange={(nextOpt) => {
                              updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                                ...prev,
                                options_json: (prev.options_json as CbtOptionItem[]).map((o) =>
                                  o.id === opt.id ? nextOpt : o,
                                ),
                              }));
                            }}
                            onRemove={() => {
                              updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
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
                          updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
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
                        className="min-h-[36px] px-3.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Option</span>
                      </button>
                    </div>
                  )}

                  {activeQuestion.question_type === 'true_false' && (
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-semibold text-slate-700">Correct Answer:</span>
                      {([true, false] as const).map((val) => (
                        <label
                          key={String(val)}
                          className={`min-h-[38px] px-4 rounded-lg border text-xs font-semibold flex items-center gap-2 cursor-pointer ${
                            (activeQuestion.key.correct_answer_json.boolean_val ?? true) === val
                              ? 'border-emerald-400 bg-emerald-50 text-emerald-800'
                              : 'border-slate-300 bg-white text-slate-700'
                          }`}
                        >
                          <input
                            type="radio"
                            name={`wiz_tf_${activeQuestion.id}`}
                            checked={(activeQuestion.key.correct_answer_json.boolean_val ?? true) === val}
                            onChange={() =>
                              updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                                ...prev,
                                key: { ...prev.key, correct_answer_json: { boolean_val: val } },
                              }))
                            }
                            className="w-4 h-4 accent-emerald-600"
                          />
                          <span>{val ? 'True' : 'False'}</span>
                        </label>
                      ))}
                    </div>
                  )}

                  {activeQuestion.question_type === 'match' && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-700">
                          Matching Pairs (Right column is auto-shuffled per student)
                        </span>
                        <select
                          value={activeQuestion.key.grading_mode}
                          onChange={(e) =>
                            updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                              ...prev,
                              key: { ...prev.key, grading_mode: e.target.value as CbtGradingMode },
                            }))
                          }
                          className="min-h-[34px] rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium"
                        >
                          <option value="exact">All Pairs Exact</option>
                          <option value="partial">Partial Credit per Pair</option>
                        </select>
                      </div>
                      {(activeQuestion.options_json as CbtMatchPair[]).map((pair, pIdx) => (
                        <div key={pair.id} className="grid grid-cols-1 sm:grid-cols-11 gap-2 items-center">
                          <div className="sm:col-span-5 flex items-center gap-1">
                            <span className="font-mono text-xs text-slate-500 w-5">{pIdx + 1}.</span>
                            <input
                              type="text"
                              value={pair.left_html}
                              onChange={(e) => {
                                const val = e.target.value;
                                updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                                  ...prev,
                                  options_json: (prev.options_json as CbtMatchPair[]).map((p) =>
                                    p.id === pair.id ? { ...p, left_html: val } : p,
                                  ),
                                }));
                              }}
                              className="flex-1 min-h-[36px] rounded-md border border-slate-300 px-2.5 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setCellMathTarget({
                                  sectionIdx: safeSecIdx,
                                  qIdx: safeQIdx,
                                  kind: 'match_left',
                                  itemId: pair.id,
                                })
                              }
                              className="min-h-[34px] px-2 rounded-md border border-slate-300 text-xs text-[var(--ec-primary-text)]"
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
                                updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                                  ...prev,
                                  options_json: (prev.options_json as CbtMatchPair[]).map((p) =>
                                    p.id === pair.id ? { ...p, right_html: val } : p,
                                  ),
                                }));
                              }}
                              className="flex-1 min-h-[36px] rounded-md border border-slate-300 px-2.5 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setCellMathTarget({
                                  sectionIdx: safeSecIdx,
                                  qIdx: safeQIdx,
                                  kind: 'match_right',
                                  itemId: pair.id,
                                })
                              }
                              className="min-h-[34px] px-2 rounded-md border border-slate-300 text-xs text-[var(--ec-primary-text)]"
                            >
                              <Sigma className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() =>
                          updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                            ...prev,
                            options_json: [
                              ...(prev.options_json as CbtMatchPair[]),
                              {
                                id: `pair_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                left_html: '',
                                right_html: '',
                              },
                            ],
                          }))
                        }
                        className="min-h-[34px] px-3 rounded-md border border-slate-300 text-xs font-medium inline-flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Pair</span>
                      </button>
                    </div>
                  )}

                  {activeQuestion.question_type === 'fill_blank' && (
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-slate-700">
                        Accepted Answer Variants (separate multiple accepted answers with <code className="px-1 bg-slate-100 rounded">|</code>)
                      </label>
                      <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
                        <input
                          type="text"
                          value={(activeQuestion.key.correct_answer_json.accepted_answers || []).join(' | ')}
                          onChange={(e) => {
                            const raw = e.target.value;
                            updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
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
                          placeholder="e.g. 9.8 m/s^2 | 9.8"
                          className="flex-1 min-h-[40px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
                        />
                        <label className="text-xs text-slate-700 flex items-center gap-1.5 cursor-pointer shrink-0">
                          <input
                            type="checkbox"
                            checked={Boolean(activeQuestion.key.correct_answer_json.case_sensitive)}
                            onChange={(e) =>
                              updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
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

                  {(activeQuestion.question_type === 'short_answer' ||
                    activeQuestion.question_type === 'long_answer') && (
                    <div className="space-y-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Model Answer (Included in Evaluated Q&amp;A Report)
                        </label>
                        <RichTextEditor
                          compact
                          value={activeQuestion.key.model_answer_html}
                          onChange={(html) =>
                            updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                              ...prev,
                              key: { ...prev.key, model_answer_html: html },
                            }))
                          }
                          placeholder="Full model answer with formatted text and formulas..."
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Marking Rubric / Examiner Notes (Teacher Only)
                        </label>
                        <RichTextEditor
                          compact
                          value={activeQuestion.key.rubric_html}
                          onChange={(html) =>
                            updateQuestion(safeSecIdx, safeQIdx, (prev) => ({
                              ...prev,
                              key: { ...prev.key, rubric_html: html },
                            }))
                          }
                          placeholder="Step-wise marking breakdown for evaluators..."
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* Step 4 Summary, Validation & Publish */
            <div className="max-w-4xl mx-auto space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                    Exam Validation &amp; Summary Preview
                  </h3>
                  <span
                    className={`text-xs font-semibold ${
                      validationIssues.length === 0 ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {validationIssues.length === 0
                      ? 'Ready to Publish'
                      : `${validationIssues.length} item(s) need attention before publishing`}
                  </span>
                </div>

                {validationIssues.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 space-y-1">
                    {validationIssues.map((issue, idx) => (
                      <p key={idx} className="text-xs text-amber-900 flex items-start gap-2">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
                        <span>{issue}</span>
                      </p>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                    <p className="text-slate-500">Schedule Mode</p>
                    <p className="font-semibold text-slate-900 mt-0.5">
                      {scheduleMode === 'flexible'
                        ? `Flexible (${durationMinutes}m duration)`
                        : `Fixed (${examDate} ${startTime}–${endTime})`}
                    </p>
                  </div>
                  <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                    <p className="text-slate-500">Assigned Students</p>
                    <p className="font-semibold text-slate-900 mt-0.5 tabular-nums">
                      {selectedStudentIds.length} candidates
                    </p>
                  </div>
                  <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                    <p className="text-slate-500">Question Draw / Pool</p>
                    <p className="font-semibold text-slate-900 mt-0.5 tabular-nums">
                      {totalPickedQuestions} of {totalPoolQuestions} Qs
                    </p>
                  </div>
                  <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                    <p className="text-slate-500">Maximum Score</p>
                    <p className="font-semibold text-[var(--ec-primary-text)] mt-0.5 tabular-nums">
                      {totalExamMarks} Marks
                    </p>
                  </div>
                </div>

                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Section</th>
                        <th className="px-3 py-2 font-semibold text-right">Pool</th>
                        <th className="px-3 py-2 font-semibold text-right">Drawn</th>
                        <th className="px-3 py-2 font-semibold text-right">Marks / Q</th>
                        <th className="px-3 py-2 font-semibold text-right">Negative</th>
                        <th className="px-3 py-2 font-semibold text-right">Section Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {sections.map((s) => (
                        <tr key={s.id}>
                          <td className="px-3 py-2 font-medium text-slate-800">{s.section_title}</td>
                          <td className="px-3 py-2 text-right">{s.questions.length}</td>
                          <td className="px-3 py-2 text-right">{s.questions_to_pick}</td>
                          <td className="px-3 py-2 text-right">+{s.marks_per_question}</td>
                          <td className="px-3 py-2 text-right">-{s.negative_marks}</td>
                          <td className="px-3 py-2 text-right font-semibold">
                            {Math.round(s.questions_to_pick * s.marks_per_question * 100) / 100}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <button
                    type="button"
                    disabled={savingStatus !== 'idle'}
                    onClick={() => void persistExam('draft')}
                    className="min-h-[44px] px-5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 flex items-center gap-2"
                  >
                    <Save className="w-4 h-4" />
                    <span>Save as Draft (Keep Hidden from Students)</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingStatus !== 'idle' || validationIssues.length > 0}
                    onClick={() => void persistExam('published')}
                    className="min-h-[44px] px-6 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-sm font-semibold flex items-center gap-2 disabled:opacity-50"
                  >
                    <Send className="w-4 h-4" />
                    <span>{editingExam?.status === 'published' ? 'Update Published CBT' : 'Publish CBT Examination'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Wizard Footer Navigation */}
        <footer className="bg-white border-t border-slate-200 px-4 sm:px-6 py-3 flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            disabled={step === 1}
            onClick={() => setStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3 | 4) : s))}
            className="min-h-[40px] px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-1.5"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Previous Step</span>
          </button>

          <span className="text-xs text-slate-500 tabular-nums">Step {step} of 4</span>

          {step < 4 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s < 4 ? ((s + 1) as 1 | 2 | 3 | 4) : s))}
              className="min-h-[40px] px-4 rounded-lg bg-[var(--ec-secondary)] text-[var(--ec-on-secondary)] text-xs font-semibold flex items-center gap-1.5 hover:opacity-95"
            >
              <span>Next Step</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              disabled={savingStatus !== 'idle' || validationIssues.length > 0}
              onClick={() => void persistExam('published')}
              className="min-h-[40px] px-5 rounded-lg bg-[var(--ec-primary)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              <span>{editingExam?.status === 'published' ? 'Update CBT' : 'Publish CBT'}</span>
            </button>
          )}
        </footer>
      </div>

      {/* Match Cell Equation Modal */}
      <MathEquationModal
        isOpen={Boolean(cellMathTarget)}
        onClose={() => setCellMathTarget(null)}
        onInsert={(tex, display) => {
          if (!cellMathTarget) return;
          const token = `<span data-tex="${tex.replace(/"/g, '&quot;')}" data-display="${
            display ? 'true' : 'false'
          }">${display ? `$$${tex}$$` : `$${tex}$`}</span>`;
          updateQuestion(cellMathTarget.sectionIdx, cellMathTarget.qIdx, (prev) => ({
            ...prev,
            options_json: (prev.options_json as CbtMatchPair[]).map((p) => {
              if (p.id !== cellMathTarget.itemId) return p;
              return cellMathTarget.kind === 'match_left'
                ? { ...p, left_html: `${p.left_html ? `${p.left_html} ` : ''}${token}` }
                : { ...p, right_html: `${p.right_html ? `${p.right_html} ` : ''}${token}` };
            }),
          }));
        }}
      />

      {/* Question Bank Sub-Modal */}
      {bankOpen && (
        <div className="fixed inset-0 z-[120] bg-slate-900/60 flex items-center justify-center sm:p-4">
          <div className="bg-white w-full h-full sm:h-[85vh] sm:max-w-4xl sm:rounded-xl border border-slate-200 flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="font-display font-bold text-base text-[var(--ec-secondary-text)]">
                  Import from Question Bank &amp; Past CBTs
                </h3>
                <p className="text-xs text-slate-500">Target section: {activeSection?.section_title}</p>
              </div>
              <button
                type="button"
                onClick={() => setBankOpen(false)}
                className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-slate-200 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-3.5 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-6 gap-2 bg-white">
              <div className="sm:col-span-2 relative">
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
                aria-label="Filter Bank Source"
                className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
              >
                <option value="all">Bank + Past Exams</option>
                <option value="bank">Saved Bank Only</option>
                <option value="past">Past CBT Exams</option>
              </select>
              <select
                value={bankClassFilter}
                onChange={(e) => setBankClassFilter(e.target.value)}
                aria-label="Filter Bank by Class"
                className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
              >
                <option value="">All Classes</option>
                {allUniqueClasses.map((cls) => (
                  <option key={cls} value={cls}>
                    {cls}
                  </option>
                ))}
              </select>
              <select
                value={bankSubjectFilter}
                onChange={(e) => setBankSubjectFilter(e.target.value)}
                aria-label="Filter Bank by Subject"
                className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
              >
                <option value="">All Subjects</option>
                {Array.from(
                  new Set([
                    ...activeRegistrySubjects.map((s) => s.subject_name),
                    ...(examSubjectName ? [examSubjectName] : []),
                  ]),
                )
                  .sort((a, b) => a.localeCompare(b))
                  .map((subj) => (
                    <option key={subj} value={subj}>
                      {subj}
                    </option>
                  ))}
              </select>
              <select
                value={bankTypeFilter}
                onChange={(e) => setBankTypeFilter(e.target.value)}
                aria-label="Filter Bank by Question Type"
                className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
              >
                <option value="">All Question Types</option>
                {(Object.keys(QUESTION_TYPE_LABELS) as CbtQuestionType[]).map((t) => (
                  <option key={t} value={t}>
                    {QUESTION_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#F8FAFC]">
              {bankLoading ? (
                <div className="h-28 rounded-xl border border-slate-200 ec-shimmer" />
              ) : bankItems.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
                  No matching bank questions found.
                </div>
              ) : (
                bankItems.map((item) => (
                  <div
                    key={item.id}
                    className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[var(--ec-primary-text)]">
                        {QUESTION_TYPE_LABELS[item.question_type]}
                      </p>
                      <div className="text-sm text-slate-900">
                        <MathHtml html={item.prompt_html} />
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => cloneBankItemIntoActiveSection(item)}
                      className="min-h-[38px] px-3.5 rounded-lg bg-[var(--ec-primary)] text-[var(--ec-on-primary)] text-xs font-semibold shrink-0"
                    >
                      Clone Into Section
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Preview as Student Sub-Modal */}
      {previewOpen && (
        <div className="fixed inset-0 z-[125] bg-slate-900/75 flex items-center justify-center sm:p-4">
          <div className="bg-[#F1F5F9] w-full h-full sm:h-[90vh] sm:max-w-5xl sm:rounded-xl border border-slate-300 flex flex-col overflow-hidden">
            <div className="bg-white border-b border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Eye className="w-4 h-4 text-[var(--ec-primary-text)]" />
                <span className="font-display font-bold text-sm text-[var(--ec-secondary-text)]">
                  Student View Simulation — {examName || examCode}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <div className="inline-flex rounded-lg border border-slate-300 p-0.5 bg-slate-50">
                  <button
                    type="button"
                    onClick={() => setPreviewDevice('desktop')}
                    className={`px-2.5 py-1 rounded text-xs font-semibold flex items-center gap-1 ${
                      previewDevice === 'desktop' ? 'bg-[var(--ec-primary)] text-white' : 'text-slate-600'
                    }`}
                  >
                    <Monitor className="w-3.5 h-3.5" />
                    <span>Desktop</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewDevice('mobile')}
                    className={`px-2.5 py-1 rounded text-xs font-semibold flex items-center gap-1 ${
                      previewDevice === 'mobile' ? 'bg-[var(--ec-primary)] text-white' : 'text-slate-600'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    <span>Mobile</span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewOpen(false)}
                  className="min-h-[34px] min-w-[34px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 flex justify-center">
              <div
                className={`w-full bg-white border border-slate-200 rounded-xl p-5 space-y-4 h-fit transition-all ${
                  previewDevice === 'mobile' ? 'max-w-[390px]' : 'max-w-3xl'
                }`}
              >
                {previewQuestions.length === 0 ? (
                  <p className="text-sm text-slate-500 text-center py-8">No questions configured yet.</p>
                ) : (
                  (() => {
                    const entry = previewQuestions[Math.min(previewQIndex, previewQuestions.length - 1)];
                    const pq = entry.q;
                    return (
                      <div className="space-y-4">
                        <div className="flex items-center justify-between text-xs border-b border-slate-200 pb-2.5">
                          <span className="font-semibold text-[var(--ec-primary-text)]">
                            {entry.sec.section_title} · Question {previewQIndex + 1} of {previewQuestions.length}
                          </span>
                          <span className="font-mono font-semibold text-slate-700 tabular-nums">
                            +{entry.sec.marks_per_question} Marks
                          </span>
                        </div>

                        <div className="text-sm text-slate-900">
                          <MathHtml html={pq.prompt_html || '<p><i>Empty prompt</i></p>'} />
                        </div>

                        {(pq.media_file_id || pq.media_url) && (
                          <div>
                            <img
                              src={
                                pq.media_file_id
                                  ? getAuthorizedFileUrl(pq.media_file_id)
                                  : pq.media_url || undefined
                              }
                              alt="Question media"
                              className="max-h-56 rounded-lg border border-slate-200 object-contain"
                            />
                          </div>
                        )}

                        {entry.shuffledOpts.length > 0 && (
                          <div className="space-y-2">
                            {entry.shuffledOpts.map((opt, idx) => {
                              const optImg = opt.image_file_id
                                ? getAuthorizedFileUrl(opt.image_file_id)
                                : opt.image_url || null;
                              return (
                                <div
                                  key={opt.id}
                                  className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 flex items-start gap-2.5"
                                >
                                  <span className="font-mono text-xs font-bold text-slate-500 mt-0.5">
                                    {String.fromCharCode(65 + idx)}.
                                  </span>
                                  <div className="flex-1 min-w-0 space-y-1.5">
                                    {opt.html && <MathHtml html={opt.html} className="text-sm text-slate-900" />}
                                    {optImg && (
                                      <img
                                        src={optImg}
                                        alt={`Option ${idx + 1}`}
                                        className="max-h-24 rounded border border-slate-200 object-contain bg-white"
                                      />
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        <div className="flex items-center justify-between pt-3 border-t border-slate-200">
                          <button
                            type="button"
                            disabled={previewQIndex === 0}
                            onClick={() => setPreviewQIndex((i) => Math.max(0, i - 1))}
                            className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold disabled:opacity-40"
                          >
                            Previous
                          </button>
                          <button
                            type="button"
                            disabled={previewQIndex + 1 >= previewQuestions.length}
                            onClick={() => setPreviewQIndex((i) => Math.min(previewQuestions.length - 1, i + 1))}
                            className="px-3 py-1.5 rounded-lg bg-[var(--ec-primary)] text-white text-xs font-semibold disabled:opacity-40"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    );
                  })()
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return createPortal(modalContent, document.body);
};
