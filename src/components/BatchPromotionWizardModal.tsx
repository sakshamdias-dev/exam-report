import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  GraduationCap,
  History,
  Users,
  X,
} from 'lucide-react';
import {
  executeBatchPromotion,
  fetchBatchPromotionLogs,
  previewBatchPromotion,
} from '../lib/api.ts';
import type { BatchPromotionLog, InstitutionClass, UserProfile } from '../types.ts';

interface BatchPromotionWizardModalProps {
  institutionId: string;
  institutionName?: string;
  registryClasses: InstitutionClass[];
  existingClasses: string[];
  onClose: () => void;
  onCompleted: () => void;
}

export const BatchPromotionWizardModal: React.FC<BatchPromotionWizardModalProps> = ({
  institutionId,
  institutionName,
  registryClasses,
  existingClasses,
  onClose,
  onCompleted,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [showLogs, setShowLogs] = useState(false);
  const [logs, setLogs] = useState<BatchPromotionLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const classOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of registryClasses) {
      if (c.is_active !== false && c.class_name.trim()) set.add(c.class_name.trim());
    }
    for (const raw of existingClasses) {
      if (raw.trim()) set.add(raw.trim());
    }
    return Array.from(set);
  }, [registryClasses, existingClasses]);

  const [sourceClass, setSourceClass] = useState(classOptions[0] || '');
  const [sourceBatchYear, setSourceBatchYear] = useState('');
  const [cohortStudents, setCohortStudents] = useState<UserProfile[]>([]);
  const [loadingCohort, setLoadingCohort] = useState(false);
  const [heldBackIds, setHeldBackIds] = useState<Set<string>>(new Set());

  const [graduateToAlumni, setGraduateToAlumni] = useState(false);
  const [targetClassMode, setTargetClassMode] = useState<'select' | 'custom'>(
    classOptions.length > 0 ? 'select' : 'custom',
  );
  const [targetClassSelect, setTargetClassSelect] = useState(classOptions[1] || classOptions[0] || '');
  const [targetClassCustom, setTargetClassCustom] = useState('');
  const [targetBatchYear, setTargetBatchYear] = useState(String(new Date().getFullYear() + 1));
  const [notes, setNotes] = useState('');

  const [executing, setExecuting] = useState(false);
  const [progress, setProgress] = useState<{ percent: number; label: string } | null>(null);
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!sourceClass && classOptions.length > 0) {
      setSourceClass(classOptions[0]);
    }
  }, [classOptions, sourceClass]);

  function loadAuditLogs() {
    setLoadingLogs(true);
    fetchBatchPromotionLogs(institutionId)
      .then(setLogs)
      .catch(() => {})
      .finally(() => setLoadingLogs(false));
  }

  async function handleLoadCohort() {
    if (!sourceClass.trim()) {
      setError('Select or enter a source class first.');
      return;
    }
    setLoadingCohort(true);
    setError(null);
    try {
      const yr = sourceBatchYear.trim() ? Number(sourceBatchYear) : null;
      const res = await previewBatchPromotion({
        institution_id: institutionId,
        source_class: sourceClass.trim(),
        batch_year: Number.isFinite(yr as number) ? yr : null,
      });
      setCohortStudents(res.students);
      setHeldBackIds(new Set());
      setStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load students in cohort');
    } finally {
      setLoadingCohort(false);
    }
  }

  const effectiveTargetClass = graduateToAlumni
    ? null
    : targetClassMode === 'custom'
      ? targetClassCustom.trim()
      : targetClassSelect.trim();

  const promotedCount = cohortStudents.filter((s) => !heldBackIds.has(s.id)).length;
  const heldBackCount = heldBackIds.size;

  async function handleExecute() {
    if (executing) return;
    if (!graduateToAlumni && !effectiveTargetClass) {
      setError('Specify a destination class or toggle Graduate to Alumni.');
      return;
    }
    setExecuting(true);
    setError(null);
    setProgress({ percent: 30, label: graduateToAlumni ? 'Archiving graduating cohort to Alumni...' : 'Promoting active students cleanly...' });

    try {
      const srcYr = sourceBatchYear.trim() ? Number(sourceBatchYear) : null;
      const tgtYr = targetBatchYear.trim() ? Number(targetBatchYear) : null;
      const res = await executeBatchPromotion({
        institution_id: institutionId,
        source_class_name: sourceClass.trim(),
        source_batch_year: Number.isFinite(srcYr as number) ? srcYr : null,
        target_class_name: graduateToAlumni ? null : effectiveTargetClass,
        target_batch_year: graduateToAlumni ? null : Number.isFinite(tgtYr as number) ? tgtYr : null,
        graduate_to_alumni: graduateToAlumni,
        hold_back_student_ids: Array.from(heldBackIds),
        notes: notes.trim() || undefined,
      });
      setProgress({ percent: 100, label: 'Batch promotion recorded' });
      setResultMsg(
        graduateToAlumni
          ? `Archived ${res.promotedCount} student${res.promotedCount === 1 ? '' : 's'} as Alumni (${res.heldBackCount} retained in ${sourceClass}).`
          : `Promoted ${res.promotedCount} student${res.promotedCount === 1 ? '' : 's'} to ${effectiveTargetClass} (${res.heldBackCount} held back).`,
      );
      onCompleted();
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : 'Batch promotion failed');
    } finally {
      setExecuting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[115] bg-slate-950/65 flex items-center justify-center p-4 ec-backdrop-fade"
    >
      <div className="bg-white w-full max-w-3xl max-h-[90vh] rounded-xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden ec-modal-pop">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-white">
          <div className="min-w-0">
            <h2 className="font-display font-bold text-lg text-[var(--ec-secondary-text)] truncate">
              Academic Batch Promotion &amp; Alumni Archive
            </h2>
            <p className="text-xs text-slate-500 truncate">
              {institutionName || 'Institution'} · Step {step} of 3
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                const next = !showLogs;
                setShowLogs(next);
                if (next) loadAuditLogs();
              }}
              className="min-h-[36px] px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 flex items-center gap-1.5"
            >
              <History className="w-3.5 h-3.5" />
              <span>{showLogs ? 'Back to Wizard' : 'Audit Logs'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>
          )}

          {showLogs ? (
            <div className="space-y-3">
              <h3 className="font-display font-bold text-sm text-[var(--ec-secondary-text)]">
                Recent Batch Promotions
              </h3>
              {loadingLogs ? (
                <div className="h-32 rounded-lg ec-shimmer" />
              ) : logs.length === 0 ? (
                <p className="text-xs text-slate-500 py-8 text-center">No promotion events recorded yet.</p>
              ) : (
                <div className="space-y-2">
                  {logs.map((log) => (
                    <div key={log.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-slate-800">
                        <span>
                          {log.source_class_name}
                          {log.source_batch_year ? ` (${log.source_batch_year})` : ''} →{' '}
                          {log.graduate_to_alumni
                            ? 'Alumni Archive'
                            : `${log.target_class_name || '-'}${log.target_batch_year ? ` (${log.target_batch_year})` : ''}`}
                        </span>
                        <span className="text-slate-500 font-normal tabular-nums">
                          {new Date(log.created_at).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-slate-600 tabular-nums">
                        {log.graduate_to_alumni ? 'Graduated' : 'Promoted'}: <strong>{log.promoted_count}</strong> ·
                        Held Back: <strong>{log.held_back_count}</strong>
                        {log.notes ? ` · Note: ${log.notes}` : ''}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : resultMsg ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center space-y-3">
              <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
              <h3 className="font-display font-bold text-base text-emerald-950">Promotion Complete</h3>
              <p className="text-sm text-emerald-800">{resultMsg}</p>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] px-5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold"
              >
                Done
              </button>
            </div>
          ) : step === 1 ? (
            <div className="space-y-4">
              <p className="text-xs text-slate-600">
                Select the current active student cohort to promote to the next academic class or archive as Alumni.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Source Class</label>
                  {classOptions.length > 0 ? (
                    <select
                      value={sourceClass}
                      onChange={(e) => setSourceClass(e.target.value)}
                      className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm bg-white"
                    >
                      {classOptions.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={sourceClass}
                      onChange={(e) => setSourceClass(e.target.value)}
                      placeholder="e.g. Grade 10"
                      className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Source Batch Year (Optional Filter)
                  </label>
                  <input
                    type="number"
                    value={sourceBatchYear}
                    onChange={(e) => setSourceBatchYear(e.target.value)}
                    placeholder="All batch years"
                    className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                  />
                </div>
              </div>
            </div>
          ) : step === 2 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-slate-600 tabular-nums">
                  Loaded <strong>{cohortStudents.length}</strong> active student
                  {cohortStudents.length === 1 ? '' : 's'} in <strong>{sourceClass}</strong>. Uncheck any student to hold them back.
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setHeldBackIds(new Set())}
                    className="text-[var(--ec-primary-text)] font-semibold hover:underline"
                  >
                    Select All
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => setHeldBackIds(new Set(cohortStudents.map((s) => s.id)))}
                    className="text-slate-600 hover:underline"
                  >
                    Hold Back All
                  </button>
                </div>
              </div>

              <div className="max-h-52 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                {cohortStudents.length === 0 ? (
                  <p className="p-6 text-center text-xs text-slate-500">
                    No active students matched {sourceClass}
                    {sourceBatchYear ? ` (${sourceBatchYear})` : ''}.
                  </p>
                ) : (
                  cohortStudents.map((st) => {
                    const checked = !heldBackIds.has(st.id);
                    return (
                      <label
                        key={st.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setHeldBackIds((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.delete(st.id);
                                else next.add(st.id);
                                return next;
                              });
                            }}
                            className="w-4 h-4 accent-[var(--ec-primary)]"
                          />
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 truncate">{st.full_name}</p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {st.candidate_or_staff_id || st.email}
                              {st.batch_year ? ` · Batch ${st.batch_year}` : ''}
                            </p>
                          </div>
                        </div>
                        <span className={`font-semibold shrink-0 ${checked ? 'text-emerald-700' : 'text-amber-700'}`}>
                          {checked ? (graduateToAlumni ? 'Graduate' : 'Promote') : 'Hold Back'}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>

              <div className="border-t border-slate-200 pt-4 space-y-3">
                <label className="flex items-center gap-2.5 text-sm font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={graduateToAlumni}
                    onChange={(e) => setGraduateToAlumni(e.target.checked)}
                    className="w-4 h-4 accent-[var(--ec-primary)]"
                  />
                  <GraduationCap className="w-4 h-4 text-[var(--ec-accent-text)]" />
                  <span>Graduate Cohort to Alumni (Read-Only Past Exam Archive)</span>
                </label>

                {!graduateToAlumni && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-xs font-semibold text-slate-700">Destination Class</label>
                        {classOptions.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setTargetClassMode((m) => (m === 'select' ? 'custom' : 'select'))
                            }
                            className="text-[11px] font-semibold text-[var(--ec-primary-text)] hover:underline"
                          >
                            {targetClassMode === 'select' ? '+ Create New Class' : 'Choose Existing'}
                          </button>
                        )}
                      </div>
                      {targetClassMode === 'select' && classOptions.length > 0 ? (
                        <select
                          value={targetClassSelect}
                          onChange={(e) => setTargetClassSelect(e.target.value)}
                          className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm bg-white"
                        >
                          {classOptions.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={targetClassCustom}
                          onChange={(e) => setTargetClassCustom(e.target.value)}
                          placeholder="e.g. Grade 11 (auto-registers in registry)"
                          className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
                        />
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Target Batch Year (Optional)
                      </label>
                      <input
                        type="number"
                        value={targetBatchYear}
                        onChange={(e) => setTargetBatchYear(e.target.value)}
                        placeholder="e.g. 2027"
                        className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-500">Source Cohort:</span>
                  <span className="font-semibold text-slate-900">
                    {sourceClass}
                    {sourceBatchYear ? ` (${sourceBatchYear})` : ''}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Action:</span>
                  <span className="font-semibold text-slate-900">
                    {graduateToAlumni
                      ? 'Graduate to Alumni (Read-Only Archive)'
                      : `Promote to ${effectiveTargetClass}${targetBatchYear ? ` (${targetBatchYear})` : ''}`}
                  </span>
                </div>
                <div className="flex justify-between tabular-nums">
                  <span className="text-slate-500">{graduateToAlumni ? 'Graduating' : 'Promoting'}:</span>
                  <span className="font-bold text-emerald-700">{promotedCount} students</span>
                </div>
                <div className="flex justify-between tabular-nums">
                  <span className="text-slate-500">Held Back in {sourceClass}:</span>
                  <span className="font-bold text-amber-700">{heldBackCount} students</span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Promotion Notes (Optional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g. Annual Term-End Progression 2026"
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>

              {progress && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium text-slate-700 tabular-nums">
                    <span>{progress.label}</span>
                    <span>{progress.percent}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className="h-full bg-[var(--ec-primary)] transition-all duration-300"
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {!showLogs && !resultMsg && (
          <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
            <div>
              {step > 1 && (
                <button
                  type="button"
                  disabled={executing}
                  onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                  className="min-h-[40px] px-4 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  Back
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={executing}
                onClick={onClose}
                className="min-h-[40px] px-4 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                Cancel
              </button>
              {step === 1 && (
                <button
                  type="button"
                  disabled={loadingCohort || !sourceClass.trim()}
                  onClick={() => void handleLoadCohort()}
                  className="min-h-[40px] px-4 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Users className="w-4 h-4" />
                  <span>{loadingCohort ? 'Loading Cohort...' : 'Load Active Students'}</span>
                </button>
              )}
              {step === 2 && (
                <button
                  type="button"
                  disabled={cohortStudents.length === 0 || (!graduateToAlumni && !effectiveTargetClass)}
                  onClick={() => {
                    setError(null);
                    setStep(3);
                  }}
                  className="min-h-[40px] px-4 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <span>Review Summary</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
              {step === 3 && (
                <button
                  type="button"
                  disabled={executing}
                  onClick={() => void handleExecute()}
                  className="min-h-[40px] px-5 rounded-lg bg-[var(--ec-primary)] hover:bg-[var(--ec-primary-hover)] text-[var(--ec-on-primary)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{executing ? 'Processing...' : 'Execute Promotion'}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
