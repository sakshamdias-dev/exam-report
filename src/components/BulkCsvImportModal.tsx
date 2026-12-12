import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, fetchInstitutionRegistry } from '../lib/api.ts';
import type {
  BulkImportResultItem,
  BulkImportUserRowInput,
  InstitutionRegistryPayload,
  InstitutionWithCounts,
  TeacherClassAssignment,
  UserProfile,
  UserRole,
} from '../types.ts';

interface BulkCsvImportModalProps {
  isOpen: boolean;
  currentUserRole?: UserRole;
  institutions: InstitutionWithCounts[];
  defaultInstitutionId: string;
  existingUsers: UserProfile[];
  onClose: () => void;
  onImported: () => Promise<void> | void;
}

interface ParsedCsvRowPreview {
  row_number: number;
  raw: Record<string, string>;
  valid: boolean;
  errors: string[];
  payload?: BulkImportUserRowInput;
}

function parseCsvText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const clean = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadCsvFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const BulkCsvImportModal: React.FC<BulkCsvImportModalProps> = ({
  isOpen,
  currentUserRole,
  institutions,
  defaultInstitutionId,
  existingUsers,
  onClose,
  onImported,
}) => {
  const isInstAdmin = currentUserRole === 'institution_admin';
  const [institutionId, setInstitutionId] = useState(defaultInstitutionId || institutions[0]?.id || '');
  const [defaultPassword, setDefaultPassword] = useState('Exam@1234');
  const [fileName, setFileName] = useState('');
  const [parsedRows, setParsedRows] = useState<ParsedCsvRowPreview[]>([]);
  const [previewTab, setPreviewTab] = useState<'valid' | 'errors'>('valid');
  const [registry, setRegistry] = useState<InstitutionRegistryPayload | null>(null);
  const [strictRegistryCheck, setStrictRegistryCheck] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ percent: number; label: string } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResults, setImportResults] = useState<{
    createdCount: number;
    failedCount: number;
    results: BulkImportResultItem[];
  } | null>(null);

  React.useEffect(() => {
    if (isOpen) {
      setInstitutionId(defaultInstitutionId || institutions[0]?.id || '');
      setImportError(null);
      setImportResults(null);
      setImportProgress(null);
    }
  }, [isOpen, defaultInstitutionId, institutions]);

  React.useEffect(() => {
    if (!isOpen || !institutionId) {
      setRegistry(null);
      return;
    }
    let active = true;
    fetchInstitutionRegistry(institutionId)
      .then((res) => {
        if (active) setRegistry(res);
      })
      .catch(() => {
        if (active) setRegistry(null);
      });
    return () => {
      active = false;
    };
  }, [isOpen, institutionId]);

  const existingEmails = useMemo(
    () => new Set(existingUsers.map((u) => u.email.trim().toLowerCase())),
    [existingUsers],
  );

  const activeRegistryClasses = useMemo(
    () =>
      new Set(
        (registry?.classes || [])
          .filter((c) => c.is_active !== false)
          .map((c) => c.class_name.trim().toLowerCase())
          .filter(Boolean),
      ),
    [registry],
  );

  const activeRegistrySubjects = useMemo(
    () =>
      new Set(
        (registry?.subjects || [])
          .filter((s) => s.is_active !== false)
          .map((s) => s.subject_name.trim().toLowerCase())
          .filter(Boolean),
      ),
    [registry],
  );

  const hasActiveRegistry = activeRegistryClasses.size > 0 || activeRegistrySubjects.size > 0;

  const evaluatedRows = useMemo(() => {
    return parsedRows.map((row) => {
      const regWarnings: string[] = [];
      if (hasActiveRegistry && row.payload) {
        if (activeRegistryClasses.size > 0) {
          if (row.payload.class_name && !activeRegistryClasses.has(row.payload.class_name.trim().toLowerCase())) {
            regWarnings.push(`Class "${row.payload.class_name}" not in registry`);
          }
          for (const a of row.payload.class_assignments || []) {
            if (a.class_id && !activeRegistryClasses.has(a.class_id.trim().toLowerCase())) {
              regWarnings.push(`Class "${a.class_id}" not in registry`);
            }
          }
        }
        if (activeRegistrySubjects.size > 0) {
          for (const sub of row.payload.subjects || []) {
            if (sub && !activeRegistrySubjects.has(sub.trim().toLowerCase())) {
              regWarnings.push(`Subject "${sub}" not in registry`);
            }
          }
          for (const a of row.payload.class_assignments || []) {
            if (a.subject_id && !activeRegistrySubjects.has(a.subject_id.trim().toLowerCase())) {
              regWarnings.push(`Subject "${a.subject_id}" not in registry`);
            }
          }
        }
      }
      const uniqueWarnings = Array.from(new Set(regWarnings));
      const nextErrors =
        strictRegistryCheck && uniqueWarnings.length > 0
          ? [...row.errors, ...uniqueWarnings]
          : row.errors;
      const valid = nextErrors.length === 0 && Boolean(row.payload);
      return {
        ...row,
        valid,
        errors: nextErrors,
        registryWarnings: uniqueWarnings,
      };
    });
  }, [parsedRows, hasActiveRegistry, activeRegistryClasses, activeRegistrySubjects, strictRegistryCheck]);

  const validRows = useMemo(() => evaluatedRows.filter((r) => r.valid && r.payload), [evaluatedRows]);
  const errorRows = useMemo(() => evaluatedRows.filter((r) => !r.valid), [evaluatedRows]);
  const registryWarningCount = useMemo(
    () => evaluatedRows.filter((r) => r.registryWarnings.length > 0).length,
    [evaluatedRows],
  );

  if (!isOpen) return null;

  function handleDownloadTemplate() {
    const csv = [
      'role,full_name,email,candidate_or_staff_id,class_name,batch_year,subjects_or_assignments,password',
      'student,Aarav Sharma,aarav.sharma@institution.edu,CAND-2026-01,Grade 12 - A,2026,Physics;Mathematics,Pass@1234',
      'teacher,Dr. Meera Nair,meera.nair@institution.edu,FAC-201,Grade 12 - A,2026,Grade 12 - A:Physics;Grade 11 - B:Mathematics,Pass@1234',
    ].join('\n');
    downloadCsvFile('users_import_template.csv', csv);
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setImportError(null);
    setImportResults(null);
    try {
      const text = await file.text();
      const matrix = parseCsvText(text);
      if (matrix.length < 2) {
        setParsedRows([]);
        setImportError('CSV file must include a header row and at least one data row.');
        return;
      }

      const headers = matrix[0].map((h) => h.toLowerCase().replace(/\s+/g, '_'));
      const seenEmails = new Set<string>();
      const previews: ParsedCsvRowPreview[] = [];

      for (let i = 1; i < matrix.length; i += 1) {
        const cols = matrix[i];
        const raw: Record<string, string> = {};
        headers.forEach((h, idx) => {
          raw[h] = (cols[idx] ?? '').trim();
        });

        const rowErrors: string[] = [];
        const roleRaw = (raw.role || '').toLowerCase();
        if (roleRaw !== 'student' && roleRaw !== 'teacher') {
          rowErrors.push('role must be "student" or "teacher"');
        }
        const role = roleRaw === 'teacher' ? 'teacher' : 'student';

        const fullName = raw.full_name || raw.name || '';
        if (!fullName) rowErrors.push('full_name is required');

        const email = (raw.email || '').toLowerCase();
        if (!email || !EMAIL_REGEX.test(email)) {
          rowErrors.push('Valid email is required');
        } else if (existingEmails.has(email)) {
          rowErrors.push('Email already exists in system');
        } else if (seenEmails.has(email)) {
          rowErrors.push('Duplicate email inside CSV');
        } else {
          seenEmails.add(email);
        }

        const candStaffId = raw.candidate_or_staff_id || raw.id || raw.roll_number || '';
        if (!candStaffId) rowErrors.push('candidate_or_staff_id is required');

        const className = raw.class_name || raw.class || '';
        const batchRaw = raw.batch_year || raw.batch || '';
        const batchYear = batchRaw ? Number(batchRaw) : null;
        if (batchRaw && (!Number.isFinite(batchYear) || (batchYear as number) < 1990 || (batchYear as number) > 2100)) {
          rowErrors.push('batch_year must be a valid 4-digit year');
        }

        const pwd = raw.password || '';
        if (pwd && pwd.length < 6) {
          rowErrors.push('Row password must be at least 6 characters');
        }

        const subAssignStr = raw.subjects_or_assignments || raw.subjects || raw.assignments || '';
        const tokens = subAssignStr
          .split(';')
          .map((t) => t.trim())
          .filter(Boolean);

        let classAssignments: TeacherClassAssignment[] | undefined;
        let subjects: string[] = [];

        if (role === 'teacher') {
          const assignments: TeacherClassAssignment[] = [];
          for (const tok of tokens) {
            const colonIdx = tok.indexOf(':');
            if (colonIdx > 0) {
              const cls = tok.slice(0, colonIdx).trim();
              const sub = tok.slice(colonIdx + 1).trim();
              if (cls) {
                assignments.push({
                  class_id: cls,
                  subject_id: sub,
                  batch_year: batchYear,
                });
              }
            } else if (className) {
              assignments.push({
                class_id: className,
                subject_id: tok,
                batch_year: batchYear,
              });
            }
          }
          if (assignments.length === 0 && className) {
            assignments.push({ class_id: className, subject_id: '', batch_year: batchYear });
          }
          if (assignments.length === 0) {
            rowErrors.push('Teacher requires class_name or Class:Subject entries');
          }
          classAssignments = assignments;
          subjects = Array.from(new Set(assignments.map((a) => a.subject_id).filter(Boolean)));
        } else {
          subjects = Array.from(
            new Set(
              tokens
                .flatMap((t) => t.split(','))
                .map((t) => t.trim())
                .filter(Boolean),
            ),
          );
        }

        const valid = rowErrors.length === 0;
        previews.push({
          row_number: i + 1,
          raw,
          valid,
          errors: rowErrors,
          payload: valid
            ? {
                row_number: i + 1,
                role,
                full_name: fullName,
                email,
                candidate_or_staff_id: candStaffId,
                class_name: className || classAssignments?.[0]?.class_id || null,
                batch_year: batchYear,
                subjects,
                class_assignments: classAssignments,
                password: pwd || undefined,
              }
            : undefined,
        });
      }

      setParsedRows(previews);
      setPreviewTab(previews.some((p) => !p.valid) && !previews.some((p) => p.valid) ? 'errors' : 'valid');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Unable to parse CSV file');
    } finally {
      e.target.value = '';
    }
  }

  function handleDownloadErrorCsv() {
    const failedClient = errorRows.map((r) => ({
      row_number: r.row_number,
      role: r.raw.role || '',
      full_name: r.raw.full_name || '',
      email: r.raw.email || '',
      candidate_or_staff_id: r.raw.candidate_or_staff_id || '',
      error: r.errors.join('; '),
    }));

    const failedServer = (importResults?.results || [])
      .filter((res) => res.status === 'failed')
      .map((res) => ({
        row_number: res.row_number,
        role: '',
        full_name: res.full_name,
        email: res.email,
        candidate_or_staff_id: '',
        error: res.error || 'Server creation failed',
      }));

    const combined = [...failedClient, ...failedServer];
    if (combined.length === 0) return;

    const lines = [
      'row_number,role,full_name,email,candidate_or_staff_id,error',
      ...combined.map((item) =>
        [
          item.row_number,
          item.role,
          item.full_name,
          item.email,
          item.candidate_or_staff_id,
          item.error,
        ]
          .map(escapeCsvCell)
          .join(','),
      ),
    ];
    downloadCsvFile('import_errors.csv', lines.join('\n'));
  }

  async function handleRunImport() {
    if (!institutionId) {
      setImportError('Select a target institution first.');
      return;
    }
    if (validRows.length === 0) {
      setImportError('No valid rows ready to import.');
      return;
    }
    if (defaultPassword.trim().length < 6) {
      setImportError('Default fallback password must be at least 6 characters.');
      return;
    }

    setImporting(true);
    setImportError(null);
    setImportResults(null);
    try {
      const payloads = validRows.map((r) => r.payload!).slice(0, 500);
      const CHUNK_SIZE = 50;
      let totalCreated = 0;
      let totalFailed = 0;
      const allResults: BulkImportResultItem[] = [];

      for (let start = 0; start < payloads.length; start += CHUNK_SIZE) {
        const chunk = payloads.slice(start, start + CHUNK_SIZE);
        const doneBefore = start;
        setImportProgress({
          percent: Math.max(8, Math.round((doneBefore / payloads.length) * 100)),
          label: `Importing users ${start + 1}–${Math.min(start + chunk.length, payloads.length)} of ${payloads.length}...`,
        });
        const summary = await apiFetch<{
          createdCount: number;
          failedCount: number;
          results: BulkImportResultItem[];
        }>('/api/admin/users/bulk', {
          method: 'POST',
          body: JSON.stringify({
            institution_id: institutionId,
            rows: chunk,
            default_password: defaultPassword.trim(),
          }),
        });
        totalCreated += summary.createdCount;
        totalFailed += summary.failedCount;
        allResults.push(...(summary.results || []));
      }

      setImportProgress({ percent: 100, label: `Imported ${totalCreated} of ${payloads.length} users` });
      setImportResults({
        createdCount: totalCreated,
        failedCount: totalFailed,
        results: allResults,
      });
      if (totalCreated > 0) {
        await onImported();
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Bulk CSV import failed');
    } finally {
      setImporting(false);
    }
  }

  const totalErrorCount =
    errorRows.length + (importResults ? importResults.failedCount : 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center sm:p-4"
    >
      <div className="bg-white w-full h-full sm:h-[90vh] sm:max-w-4xl sm:rounded-2xl border border-slate-200 flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileSpreadsheet className="w-5 h-5 text-[#0D6EFD] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display font-bold text-lg text-[#0A3D62] truncate">
                Bulk CSV User Import
              </h2>
              <p className="text-xs text-slate-500">
                Upload students and teachers in bulk with semicolon-separated subjects or Class:Subject mappings.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {importError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{importError}</span>
            </div>
          )}

          {/* Configuration & File Drop Controls */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Target Institution {isInstAdmin ? '(Locked to Yours)' : ''}
              </label>
              <select
                disabled={isInstAdmin}
                value={institutionId}
                onChange={(e) => setInstitutionId(e.target.value)}
                className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm disabled:bg-slate-100 disabled:text-slate-600"
              >
                {institutions.map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {inst.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Default Password (when blank in CSV)
              </label>
              <input
                type="text"
                minLength={6}
                value={defaultPassword}
                onChange={(e) => setDefaultPassword(e.target.value)}
                className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-mono"
              />
            </div>

            <div className="flex flex-col justify-end gap-2">
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="min-h-[42px] px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Template CSV</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border border-dashed border-slate-300 rounded-xl p-4 bg-white">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#0A3D62]">
                {fileName ? `Loaded: ${fileName}` : 'Select CSV File (up to 500 rows per batch)'}
              </p>
              <p className="text-xs text-slate-500 mt-0.5">
                Columns: role, full_name, email, candidate_or_staff_id, class_name, batch_year, subjects_or_assignments, password
              </p>
            </div>
            <label className="min-h-[42px] px-4 rounded-lg bg-[#0D6EFD] hover:bg-[#0B5ED7] text-white text-xs font-semibold flex items-center gap-2 cursor-pointer shrink-0">
              <Upload className="w-4 h-4" />
              <span>{fileName ? 'Replace CSV File' : 'Upload CSV File'}</span>
              <input type="file" accept=".csv,text/csv" onChange={handleFileSelect} className="hidden" />
            </label>
          </div>

          {importProgress && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700 tabular-nums">
                <span>{importProgress.label}</span>
                <span>{importProgress.percent}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                <div
                  className="h-full bg-[#0D6EFD] transition-all duration-200"
                  style={{ width: `${importProgress.percent}%` }}
                />
              </div>
            </div>
          )}

          {/* Registry Validation Banner */}
          {hasActiveRegistry && evaluatedRows.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-700">
                Active Institution Registry ({activeRegistryClasses.size} classes, {activeRegistrySubjects.size} subjects)
                {registryWarningCount > 0 ? (
                  <span className="ml-1.5 font-semibold text-amber-700 tabular-nums">
                    · {registryWarningCount} row{registryWarningCount === 1 ? '' : 's'} with unregistered class/subject
                  </span>
                ) : (
                  <span className="ml-1.5 font-semibold text-emerald-700">
                    · All rows match registry
                  </span>
                )}
              </span>
              {registryWarningCount > 0 && (
                <label className="inline-flex items-center gap-1.5 font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={strictRegistryCheck}
                    onChange={(e) => setStrictRegistryCheck(e.target.checked)}
                    className="w-3.5 h-3.5 accent-[#0D6EFD]"
                  />
                  <span>Block unregistered entries</span>
                </label>
              )}
            </div>
          )}

          {/* Import Result Banner */}
          {importResults && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-sm text-emerald-900">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
                <span className="tabular-nums">
                  Import Complete: <strong>{importResults.createdCount}</strong> created,{' '}
                  <strong>{importResults.failedCount}</strong> failed on server.
                </span>
              </div>
              {totalErrorCount > 0 && (
                <button
                  type="button"
                  onClick={handleDownloadErrorCsv}
                  className="min-h-[36px] px-3 rounded-lg bg-white border border-red-200 text-red-700 hover:bg-red-50 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download import_errors.csv</span>
                </button>
              )}
            </div>
          )}

          {/* Preview Tabs */}
          {evaluatedRows.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
                  <button
                    type="button"
                    onClick={() => setPreviewTab('valid')}
                    className={`px-3 py-1.5 rounded-md font-semibold tabular-nums ${
                      previewTab === 'valid'
                        ? 'bg-white text-emerald-700 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Valid Rows ({validRows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTab('errors')}
                    className={`px-3 py-1.5 rounded-md font-semibold tabular-nums ${
                      previewTab === 'errors'
                        ? 'bg-white text-red-700 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Validation Errors ({errorRows.length})
                  </button>
                </div>

                {errorRows.length > 0 && !importResults && (
                  <button
                    type="button"
                    onClick={handleDownloadErrorCsv}
                    className="min-h-[36px] px-3 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export Error Rows CSV</span>
                  </button>
                )}
              </div>

              <div className="border border-slate-200 rounded-xl overflow-hidden max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600 sticky top-0">
                    <tr>
                      <th className="py-2.5 px-3">Row</th>
                      <th className="py-2.5 px-3">Role</th>
                      <th className="py-2.5 px-3">Name &amp; ID</th>
                      <th className="py-2.5 px-3">Email</th>
                      <th className="py-2.5 px-3">
                        {previewTab === 'valid' ? 'Class / Assignments' : 'Validation Issues'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 bg-white">
                    {(previewTab === 'valid' ? validRows : errorRows).length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-slate-500">
                          {previewTab === 'valid'
                            ? 'No valid rows found in CSV.'
                            : 'No validation errors found.'}
                        </td>
                      </tr>
                    ) : (
                      (previewTab === 'valid' ? validRows : errorRows).map((r) => (
                        <tr key={r.row_number} className={r.valid ? '' : 'bg-red-50/40'}>
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-500">#{r.row_number}</td>
                          <td className="py-2 px-3 capitalize font-semibold text-[#0A3D62]">
                            {r.raw.role || '—'}
                          </td>
                          <td className="py-2 px-3">
                            <p className="font-medium text-slate-900">{r.raw.full_name || '—'}</p>
                            <p className="font-mono text-[11px] text-slate-500">
                              {r.raw.candidate_or_staff_id || '—'}
                            </p>
                          </td>
                          <td className="py-2 px-3 text-slate-600">{r.raw.email || '—'}</td>
                          <td className="py-2 px-3">
                            {r.valid && r.payload ? (
                              <div className="space-y-1">
                                <span className="text-slate-700 block">
                                  {r.payload.role === 'teacher' && r.payload.class_assignments?.length
                                    ? r.payload.class_assignments
                                        .map((a) => `${a.class_id}${a.subject_id ? `:${a.subject_id}` : ''}`)
                                        .join('; ')
                                    : [r.payload.class_name, ...(r.payload.subjects || [])]
                                        .filter(Boolean)
                                        .join(' · ') || '—'}
                                </span>
                                {r.registryWarnings.length > 0 && (
                                  <span className="text-[11px] text-amber-700 font-medium block">
                                    ⚠ {r.registryWarnings.join('; ')}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-red-700 font-medium">{r.errors.join('; ')}</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-slate-500 tabular-nums">
            {validRows.length > 0
              ? `${Math.min(validRows.length, 500)} valid row${validRows.length === 1 ? '' : 's'} ready to import`
              : 'Upload a CSV to preview rows'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700"
            >
              Close
            </button>
            <button
              type="button"
              disabled={importing || validRows.length === 0}
              onClick={() => void handleRunImport()}
              className="min-h-[42px] px-5 rounded-lg bg-[#0D6EFD] hover:bg-[#0B5ED7] text-white text-sm font-semibold disabled:opacity-50"
            >
              {importing
                ? 'Importing Users...'
                : `Import ${Math.min(validRows.length, 500)} Valid Row${validRows.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
