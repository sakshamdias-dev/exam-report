import React, { useEffect, useState } from 'react';
import {
  Building2,
  Users,
  BarChart3,
  Plus,
  Edit3,
  Upload,
  Menu,
  X,
  LogOut,
  Search,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  RotateCcw,
  Palette,
  Image as ImageIcon,
  Trash2,
  FileSpreadsheet,
  AlertTriangle,
  ArrowRightLeft,
  BookOpen,
  GraduationCap,
  Layers,
} from 'lucide-react';
import {
  apiFetch,
  deleteRegistryClass,
  deleteRegistrySubject,
  fetchInstitutionRegistry,
  fileToBase64,
  loadActiveRouteState,
  saveActiveRouteState,
  saveRegistryClass,
  saveRegistrySubject,
  setRegistryMapping,
} from '../lib/api.ts';
import {
  computeAccessiblePalette,
  DEFAULT_BRANDING,
  normalizeHexColor,
} from '../lib/branding.ts';
import { BatchPromotionWizardModal } from './BatchPromotionWizardModal.tsx';
import { BrandLogo } from './BrandLogo.tsx';
import { BulkCsvImportModal } from './BulkCsvImportModal.tsx';
import { DeleteExamModal } from './DeleteExamModal.tsx';
import type {
  AcademicStatus,
  AdminStats,
  Exam,
  Institution,
  InstitutionClass,
  InstitutionRegistryPayload,
  InstitutionSubject,
  InstitutionWithCounts,
  TeacherClassAssignment,
  UserProfile,
  UserRole,
} from '../types.ts';

interface AdminDashboardProps {
  currentUser: UserProfile;
  backendMode: 'supabase' | 'local';
  driveMode: 'apps_script' | 'local';
  onLogout: () => void;
}

type AdminTab = 'overview' | 'institutions' | 'registry' | 'users';

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  currentUser,
  onLogout,
}) => {
  const isInstAdmin = currentUser.role === 'institution_admin';
  const scopedInstId = isInstAdmin ? currentUser.institution_id || '' : '';

  const [activeTab, setActiveTabState] = useState<AdminTab>(() => {
    const saved = loadActiveRouteState(currentUser.id).adminTab;
    if (saved === 'institutions' && isInstAdmin) return 'overview';
    return saved === 'institutions' || saved === 'registry' || saved === 'users' || saved === 'overview'
      ? saved
      : 'overview';
  });
  const setActiveTab = (tab: AdminTab) => {
    setActiveTabState(tab);
    saveActiveRouteState(currentUser.id, { adminTab: tab });
  };
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [institutions, setInstitutions] = useState<InstitutionWithCounts[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Overview exam filters & pagination
  const [examFilter, setExamFilter] = useState<'all' | 'ongoing' | 'upcoming' | 'completed'>('all');
  const [examSearch, setExamSearch] = useState('');
  const [examPage, setExamPage] = useState(0);
  const EXAMS_PER_PAGE = 8;

  // Institution modal & delete safeguard state
  const [instModalOpen, setInstModalOpen] = useState(false);
  const [editingInstId, setEditingInstId] = useState<string | null>(null);
  const [instName, setInstName] = useState('');
  const [instShortName, setInstShortName] = useState('');
  const [instTagline, setInstTagline] = useState('');
  const [instAddress, setInstAddress] = useState('');
  const [instEmail, setInstEmail] = useState('');
  const [instPhone, setInstPhone] = useState('');
  const [instLogoFileId, setInstLogoFileId] = useState<string | null>(null);
  const [instLogoUrl, setInstLogoUrl] = useState<string | null>(null);
  const [instFaviconFileId, setInstFaviconFileId] = useState<string | null>(null);
  const [instFaviconUrl, setInstFaviconUrl] = useState<string | null>(null);
  const [instPrimaryColor, setInstPrimaryColor] = useState<string>(DEFAULT_BRANDING.primaryColor);
  const [instAccentColor, setInstAccentColor] = useState<string>(DEFAULT_BRANDING.accentColor);
  const [instSecondaryColor, setInstSecondaryColor] = useState<string>(DEFAULT_BRANDING.secondaryColor);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingFavicon, setUploadingFavicon] = useState(false);
  const [savingInst, setSavingInst] = useState(false);
  const [deleteInstTarget, setDeleteInstTarget] = useState<InstitutionWithCounts | null>(null);
  const [deleteInstConfirmText, setDeleteInstConfirmText] = useState('');
  const [deletingInst, setDeletingInst] = useState(false);

  // User modal state
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [userRole, setUserRole] = useState<'institution_admin' | 'teacher' | 'student'>('student');
  const [userFullName, setUserFullName] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [userPassword, setUserPassword] = useState('');
  const [userStaffOrCandId, setUserStaffOrCandId] = useState('');
  const [userInstId, setUserInstId] = useState(scopedInstId);
  const [userClassName, setUserClassName] = useState('');
  const [userCustomClassMode, setUserCustomClassMode] = useState(false);
  const [userSubjects, setUserSubjects] = useState('');
  const [userAcademicStatus, setUserAcademicStatus] = useState<AcademicStatus>('active');
  const [userBatchYear, setUserBatchYear] = useState(String(new Date().getFullYear()));
  const [userClassAssignments, setUserClassAssignments] = useState<TeacherClassAssignment[]>([
    { class_id: '', subject_id: '', batch_year: new Date().getFullYear() },
  ]);
  const [savingUser, setSavingUser] = useState(false);
  const [modalRegistry, setModalRegistry] = useState<InstitutionRegistryPayload | null>(null);

  // User directory filters, selection & bulk modals
  const [userInstFilter, setUserInstFilter] = useState<string>(scopedInstId || 'all');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [userClassFilter, setUserClassFilter] = useState<string>('all');
  const [userBatchFilter, setUserBatchFilter] = useState<string>('all');
  const [academicStatusFilter, setAcademicStatusFilter] = useState<'all' | AcademicStatus>('all');
  const [userSearch, setUserSearch] = useState('');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [bulkReassignOpen, setBulkReassignOpen] = useState(false);
  const [bulkClassName, setBulkClassName] = useState('');
  const [bulkBatchYear, setBulkBatchYear] = useState('');
  const [runningBulkAction, setRunningBulkAction] = useState(false);
  const [deleteUsersTarget, setDeleteUsersTarget] = useState<UserProfile[] | null>(null);

  // Exam Deletion & Batch Promotion modals
  const [deleteExamTarget, setDeleteExamTarget] = useState<Exam | null>(null);
  const [promotionModalOpen, setPromotionModalOpen] = useState(false);

  // Structured Class & Subject Registry tab state
  const [registryInstId, setRegistryInstId] = useState<string>(scopedInstId);
  const [registryData, setRegistryData] = useState<InstitutionRegistryPayload>({
    classes: [],
    subjects: [],
    mappings: [],
  });
  const [loadingRegistry, setLoadingRegistry] = useState(false);
  const [newClassName, setNewClassName] = useState('');
  const [newClassOrder, setNewClassOrder] = useState('1');
  const [savingClass, setSavingClass] = useState(false);
  const [editingClassItem, setEditingClassItem] = useState<InstitutionClass | null>(null);
  const [newSubjectName, setNewSubjectName] = useState('');
  const [newSubjectCode, setNewSubjectCode] = useState('');
  const [savingSubject, setSavingSubject] = useState(false);
  const [editingSubjectItem, setEditingSubjectItem] = useState<InstitutionSubject | null>(null);
  const [selectedRegistryClassId, setSelectedRegistryClassId] = useState<string>('');
  const [togglingMappingKey, setTogglingMappingKey] = useState<string | null>(null);

  async function loadAllData() {
    setLoading(true);
    setError(null);
    try {
      const [s, instList, examList, userList] = await Promise.all([
        apiFetch<AdminStats>('/api/admin/stats'),
        apiFetch<InstitutionWithCounts[]>('/api/institutions?include_counts=true'),
        apiFetch<Exam[]>('/api/exams?limit=200'),
        apiFetch<UserProfile[]>('/api/users?limit=500'),
      ]);
      setStats(s);
      setInstitutions(instList);
      setExams(examList);
      setUsers(userList);
      if (isInstAdmin && scopedInstId) {
        setUserInstId(scopedInstId);
        setUserInstFilter(scopedInstId);
        setRegistryInstId(scopedInstId);
      } else if (instList.length > 0) {
        if (!userInstId) setUserInstId(instList[0].id);
        if (!registryInstId) setRegistryInstId(instList[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard data');
    } finally {
      setLoading(false);
    }
  }

  async function loadRegistryForTab(targetInstId: string) {
    if (!targetInstId) {
      setRegistryData({ classes: [], subjects: [], mappings: [] });
      return;
    }
    setLoadingRegistry(true);
    try {
      const res = await fetchInstitutionRegistry(targetInstId);
      setRegistryData(res);
      setSelectedRegistryClassId((prev) => {
        if (prev && res.classes.some((c) => c.id === prev)) return prev;
        return res.classes[0]?.id || '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load class & subject registry');
    } finally {
      setLoadingRegistry(false);
    }
  }

  useEffect(() => {
    loadAllData();
  }, []);

  useEffect(() => {
    const targetInst = isInstAdmin ? scopedInstId : registryInstId;
    if (targetInst) {
      void loadRegistryForTab(targetInst);
    }
  }, [registryInstId, isInstAdmin, scopedInstId]);

  useEffect(() => {
    const targetInst = isInstAdmin ? scopedInstId : userInstId;
    if (!userModalOpen || !targetInst) {
      setModalRegistry(null);
      return;
    }
    let active = true;
    fetchInstitutionRegistry(targetInst)
      .then((res) => {
        if (active) setModalRegistry(res);
      })
      .catch(() => {
        if (active) setModalRegistry(null);
      });
    return () => {
      active = false;
    };
  }, [userModalOpen, userInstId, isInstAdmin, scopedInstId]);

  function getExamTimingStatus(ex: Exam): 'ongoing' | 'upcoming' | 'completed' {
    const now = Date.now();
    const start = Date.parse(ex.start_time);
    const close = Date.parse(ex.end_time) + (ex.submission_window_mins || 5) * 60_000;
    if (now < start) return 'upcoming';
    if (now <= close) return 'ongoing';
    return 'completed';
  }

  const filteredExams = exams.filter((ex) => {
    const status = getExamTimingStatus(ex);
    if (examFilter !== 'all' && status !== examFilter) return false;
    if (examSearch.trim()) {
      const q = examSearch.toLowerCase();
      return (
        ex.exam_name.toLowerCase().includes(q) ||
        ex.exam_code.toLowerCase().includes(q) ||
        (ex.institution_name || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const pagedExams = filteredExams.slice(examPage * EXAMS_PER_PAGE, (examPage + 1) * EXAMS_PER_PAGE);
  const totalExamPages = Math.max(1, Math.ceil(filteredExams.length / EXAMS_PER_PAGE));

  const instScopedUsers =
    userInstFilter === 'all'
      ? users
      : users.filter((u) => u.institution_id === userInstFilter);

  const availableUserClasses = Array.from(
    new Set(
      instScopedUsers.flatMap((u) => {
        const list: string[] = [];
        if (u.class_name?.trim()) list.push(u.class_name.trim());
        for (const a of u.class_assignments || []) {
          if (a.class_id?.trim()) list.push(a.class_id.trim());
        }
        return list;
      }),
    ),
  ).sort((a, b) => a.localeCompare(b));

  const availableUserBatches = Array.from(
    new Set(
      instScopedUsers
        .flatMap((u) => [
          u.batch_year,
          ...(u.class_assignments || []).map((a) => a.batch_year),
        ])
        .filter((y): y is number => typeof y === 'number' && Number.isFinite(y))
        .map((y) => String(y)),
    ),
  ).sort((a, b) => b.localeCompare(a));

  const filteredUsers = instScopedUsers.filter((u) => {
    if (roleFilter !== 'all' && u.role !== roleFilter) return false;
    if (academicStatusFilter !== 'all') {
      const st: AcademicStatus = u.academic_status || 'active';
      if (st !== academicStatusFilter) return false;
    }
    if (userClassFilter !== 'all') {
      const target = userClassFilter.toLowerCase();
      const matchesLegacy = (u.class_name || '').trim().toLowerCase() === target;
      const matchesMapping = (u.class_assignments || []).some(
        (a) => a.class_id.trim().toLowerCase() === target,
      );
      if (!matchesLegacy && !matchesMapping) return false;
    }
    if (userBatchFilter !== 'all') {
      const bMatchesLegacy = String(u.batch_year ?? '') === userBatchFilter;
      const bMatchesMap = (u.class_assignments || []).some(
        (a) => String(a.batch_year ?? '') === userBatchFilter,
      );
      if (!bMatchesLegacy && !bMatchesMap) return false;
    }
    if (userSearch.trim()) {
      const q = userSearch.toLowerCase();
      const mappingStr = (u.class_assignments || [])
        .map((a) => `${a.class_id} ${a.subject_id} ${a.batch_year ?? ''}`)
        .join(' ')
        .toLowerCase();
      return (
        u.full_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.candidate_or_staff_id || '').toLowerCase().includes(q) ||
        (u.class_name || '').toLowerCase().includes(q) ||
        (u.subjects || []).join(' ').toLowerCase().includes(q) ||
        mappingStr.includes(q)
      );
    }
    return true;
  });

  const selectableVisibleUsers = filteredUsers.filter(
    (u) => u.role !== 'admin' && !(isInstAdmin && u.role === 'institution_admin'),
  );
  const selectedVisibleCount = selectableVisibleUsers.filter((u) =>
    selectedUserIds.includes(u.id),
  ).length;
  const allVisibleSelected =
    selectableVisibleUsers.length > 0 && selectedVisibleCount === selectableVisibleUsers.length;
  const selectedInstitutionObj =
    !isInstAdmin && userInstFilter !== 'all'
      ? institutions.find((i) => i.id === userInstFilter) || null
      : null;

  function openNewInstitutionModal() {
    setEditingInstId(null);
    setInstName('');
    setInstShortName('');
    setInstTagline('');
    setInstAddress('');
    setInstEmail('');
    setInstPhone('');
    setInstLogoFileId(null);
    setInstLogoUrl(null);
    setInstFaviconFileId(null);
    setInstFaviconUrl(null);
    setInstPrimaryColor(DEFAULT_BRANDING.primaryColor);
    setInstAccentColor(DEFAULT_BRANDING.accentColor);
    setInstSecondaryColor(DEFAULT_BRANDING.secondaryColor);
    setInstModalOpen(true);
  }

  function openEditInstitutionModal(inst: Institution) {
    setEditingInstId(inst.id);
    setInstName(inst.name);
    setInstShortName(inst.details?.shortName || '');
    setInstTagline(inst.tagline || '');
    setInstAddress(inst.details?.address || '');
    setInstEmail(inst.details?.contactEmail || '');
    setInstPhone(inst.details?.contactPhone || '');
    setInstLogoFileId(inst.logo_file_id);
    setInstLogoUrl(
      inst.logo_url ||
        (inst.logo_file_id ? `/api/branding/asset/${encodeURIComponent(inst.logo_file_id)}` : null),
    );
    setInstFaviconFileId(inst.details?.faviconFileId || null);
    setInstFaviconUrl(
      inst.favicon_url ||
        (inst.details?.faviconFileId
          ? `/api/branding/asset/${encodeURIComponent(inst.details.faviconFileId)}`
          : null),
    );
    setInstPrimaryColor(normalizeHexColor(inst.primary_color, DEFAULT_BRANDING.primaryColor));
    setInstAccentColor(normalizeHexColor(inst.accent_color, DEFAULT_BRANDING.accentColor));
    setInstSecondaryColor(normalizeHexColor(inst.secondary_color, DEFAULT_BRANDING.secondaryColor));
    setInstModalOpen(true);
  }

  function handleResetBrandingColors() {
    setInstPrimaryColor(DEFAULT_BRANDING.primaryColor);
    setInstAccentColor(DEFAULT_BRANDING.accentColor);
    setInstSecondaryColor(DEFAULT_BRANDING.secondaryColor);
  }

  async function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingLogo(true);
    try {
      const base64Data = await fileToBase64(file);
      const uploaded = await apiFetch<{ fileId: string; directUrl?: string }>('/api/files/upload', {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || 'image/png',
          base64Data,
          folderPath: 'institutions/logos',
        }),
      });
      setInstLogoFileId(uploaded.fileId);
      setInstLogoUrl(uploaded.directUrl || `/api/branding/asset/${encodeURIComponent(uploaded.fileId)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Logo upload failed');
    } finally {
      setUploadingLogo(false);
      e.target.value = '';
    }
  }

  async function handleFaviconUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingFavicon(true);
    try {
      const base64Data = await fileToBase64(file);
      const uploaded = await apiFetch<{ fileId: string; directUrl?: string }>('/api/files/upload', {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || 'image/png',
          base64Data,
          folderPath: 'institutions/favicons',
        }),
      });
      setInstFaviconFileId(uploaded.fileId);
      setInstFaviconUrl(uploaded.directUrl || `/api/branding/asset/${encodeURIComponent(uploaded.fileId)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Favicon upload failed');
    } finally {
      setUploadingFavicon(false);
      e.target.value = '';
    }
  }

  async function handleSaveInstitution(e: React.FormEvent) {
    e.preventDefault();
    setSavingInst(true);
    setError(null);
    try {
      await apiFetch<Institution>('/api/institutions', {
        method: 'POST',
        body: JSON.stringify({
          id: editingInstId || undefined,
          name: instName,
          logo_file_id: instLogoFileId,
          logo_url: instLogoUrl,
          favicon_url: instFaviconUrl,
          primary_color: normalizeHexColor(instPrimaryColor, DEFAULT_BRANDING.primaryColor),
          secondary_color: normalizeHexColor(instSecondaryColor, DEFAULT_BRANDING.secondaryColor),
          accent_color: normalizeHexColor(instAccentColor, DEFAULT_BRANDING.accentColor),
          tagline: instTagline,
          details: {
            address: instAddress,
            contactEmail: instEmail,
            contactPhone: instPhone,
            shortName: instShortName,
            faviconFileId: instFaviconFileId,
          },
        }),
      });
      setInstModalOpen(false);
      await loadAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save institution');
    } finally {
      setSavingInst(false);
    }
  }

  function openNewUserModal() {
    const currentYear = new Date().getFullYear();
    setEditingUserId(null);
    setUserRole('student');
    setUserFullName('');
    setUserEmail('');
    setUserPassword('');
    setUserStaffOrCandId('');
    setUserInstId(isInstAdmin ? scopedInstId : institutions[0]?.id || '');
    setUserClassName('');
    setUserCustomClassMode(false);
    setUserSubjects('');
    setUserAcademicStatus('active');
    setUserBatchYear(String(currentYear));
    setUserClassAssignments([{ class_id: '', subject_id: '', batch_year: currentYear }]);
    setUserModalOpen(true);
  }

  function openEditUserModal(u: UserProfile) {
    const currentYear = u.batch_year ?? new Date().getFullYear();
    setEditingUserId(u.id);
    setUserRole(
      u.role === 'institution_admin' && !isInstAdmin
        ? 'institution_admin'
        : u.role === 'teacher'
          ? 'teacher'
          : 'student',
    );
    setUserFullName(u.full_name);
    setUserEmail(u.email);
    setUserPassword('');
    setUserStaffOrCandId(u.candidate_or_staff_id || '');
    setUserInstId(isInstAdmin ? scopedInstId : u.institution_id || institutions[0]?.id || '');
    setUserClassName(u.class_name || '');
    setUserCustomClassMode(false);
    setUserSubjects((u.subjects || []).join(', '));
    setUserAcademicStatus(u.academic_status || 'active');
    setUserBatchYear(String(currentYear));

    if (u.class_assignments && u.class_assignments.length > 0) {
      setUserClassAssignments(
        u.class_assignments.map((a) => ({
          class_id: a.class_id,
          subject_id: a.subject_id || '',
          batch_year: a.batch_year ?? currentYear,
        })),
      );
    } else if (u.class_name || (u.subjects && u.subjects.length > 0)) {
      const subjects = u.subjects && u.subjects.length > 0 ? u.subjects : [''];
      setUserClassAssignments(
        subjects.map((sub) => ({
          class_id: u.class_name || '',
          subject_id: sub,
          batch_year: currentYear,
        })),
      );
    } else {
      setUserClassAssignments([{ class_id: '', subject_id: '', batch_year: currentYear }]);
    }

    setUserModalOpen(true);
  }

  async function handleSaveUser(e: React.FormEvent) {
    e.preventDefault();
    setSavingUser(true);
    setError(null);
    try {
      const targetInstId = isInstAdmin ? scopedInstId : userInstId;
      const cleanAssignments =
        userRole === 'teacher'
          ? userClassAssignments
              .map((row) => ({
                class_id: row.class_id.trim(),
                subject_id: row.subject_id.trim(),
                batch_year:
                  row.batch_year && Number.isFinite(Number(row.batch_year))
                    ? Number(row.batch_year)
                    : null,
              }))
              .filter((row) => row.class_id.length > 0)
          : [];

      if (userRole === 'teacher' && cleanAssignments.length === 0) {
        setError('Please assign at least one Class & Subject row to the teacher account.');
        setSavingUser(false);
        return;
      }

      const subjectArr =
        userRole === 'teacher'
          ? Array.from(new Set(cleanAssignments.map((r) => r.subject_id).filter(Boolean)))
          : userRole === 'student'
            ? userSubjects
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : [];

      const primaryClass =
        userRole === 'teacher'
          ? cleanAssignments[0]?.class_id || null
          : userRole === 'student'
            ? userClassName.trim() || null
            : null;

      const primaryBatch =
        userRole === 'teacher'
          ? cleanAssignments[0]?.batch_year ?? null
          : userRole === 'student' && userBatchYear
            ? Number(userBatchYear)
            : null;

      const matchedClassObj = primaryClass
        ? modalRegistry?.classes.find(
            (c) => c.class_name.trim().toLowerCase() === primaryClass.trim().toLowerCase(),
          )
        : undefined;

      if (editingUserId) {
        await apiFetch<UserProfile>(`/api/users/${encodeURIComponent(editingUserId)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            role: userRole,
            full_name: userFullName,
            email: userEmail,
            candidate_or_staff_id: userStaffOrCandId,
            institution_id: targetInstId || null,
            class_id: matchedClassObj?.id || null,
            class_name: primaryClass,
            subjects: subjectArr,
            batch_year: primaryBatch,
            academic_status: userRole === 'student' ? userAcademicStatus : 'active',
            ...(userRole === 'teacher' ? { class_assignments: cleanAssignments } : { class_assignments: [] }),
            ...(userPassword.trim() ? { password: userPassword } : {}),
          }),
        });
        setNotice(`Updated account for ${userFullName}.`);
      } else {
        await apiFetch<UserProfile>('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            role: userRole,
            full_name: userFullName,
            email: userEmail,
            password: userPassword,
            institution_id: targetInstId,
            candidate_or_staff_id: userStaffOrCandId,
            class_id: matchedClassObj?.id || null,
            class_name: primaryClass,
            subjects: subjectArr,
            batch_year: primaryBatch,
            academic_status: userRole === 'student' ? userAcademicStatus : 'active',
            ...(userRole === 'teacher' ? { class_assignments: cleanAssignments } : {}),
          }),
        });
        setNotice(`Created ${userRole.replace('_', ' ')} account for ${userFullName}.`);
      }
      setUserModalOpen(false);
      await loadAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save user');
    } finally {
      setSavingUser(false);
    }
  }

  async function handleConfirmDeleteInstitution() {
    if (!deleteInstTarget) return;
    if (deleteInstConfirmText.trim() !== deleteInstTarget.name.trim()) return;
    setDeletingInst(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; deletedUsers: number; deletedExams: number }>(
        `/api/institutions/${encodeURIComponent(deleteInstTarget.id)}`,
        { method: 'DELETE' },
      );
      if (userInstFilter === deleteInstTarget.id) {
        setUserInstFilter('all');
      }
      setDeleteInstTarget(null);
      setDeleteInstConfirmText('');
      setNotice(
        `Deleted "${deleteInstTarget.name}" (${res.deletedUsers} users, ${res.deletedExams} exams removed).`,
      );
      await loadAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete institution');
    } finally {
      setDeletingInst(false);
    }
  }

  async function handleConfirmBulkDeleteUsers() {
    if (!deleteUsersTarget || deleteUsersTarget.length === 0) return;
    setRunningBulkAction(true);
    setError(null);
    try {
      const ids = deleteUsersTarget.map((u) => u.id);
      const res = await apiFetch<{ ok: boolean; deletedCount: number }>('/api/users/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ user_ids: ids }),
      });
      setSelectedUserIds((prev) => prev.filter((id) => !ids.includes(id)));
      setDeleteUsersTarget(null);
      setNotice(`Removed ${res.deletedCount} user account${res.deletedCount === 1 ? '' : 's'}.`);
      await loadAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete user accounts');
    } finally {
      setRunningBulkAction(false);
    }
  }

  async function handleConfirmBulkReassign(e: React.FormEvent) {
    e.preventDefault();
    if (selectedUserIds.length === 0) return;
    setRunningBulkAction(true);
    setError(null);
    try {
      const payload: {
        user_ids: string[];
        class_name?: string | null;
        batch_year?: number | null;
      } = { user_ids: selectedUserIds };
      if (bulkClassName.trim()) payload.class_name = bulkClassName.trim();
      if (bulkBatchYear.trim()) payload.batch_year = Number(bulkBatchYear);

      const res = await apiFetch<{ ok: boolean; updatedCount: number }>('/api/users/bulk-reassign', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setBulkReassignOpen(false);
      setBulkClassName('');
      setBulkBatchYear('');
      setSelectedUserIds([]);
      setNotice(`Updated class/batch for ${res.updatedCount} user${res.updatedCount === 1 ? '' : 's'}.`);
      await loadAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk reassignment failed');
    } finally {
      setRunningBulkAction(false);
    }
  }

  async function handleSaveRegistryClassSubmit(e: React.FormEvent) {
    e.preventDefault();
    const targetInst = isInstAdmin ? scopedInstId : registryInstId;
    if (!targetInst || !newClassName.trim()) return;
    setSavingClass(true);
    setError(null);
    try {
      await saveRegistryClass({
        id: editingClassItem?.id,
        institution_id: targetInst,
        class_name: newClassName.trim(),
        sort_order: Number(newClassOrder || 0),
        is_active: editingClassItem ? editingClassItem.is_active !== false : true,
      });
      setNewClassName('');
      setEditingClassItem(null);
      await loadRegistryForTab(targetInst);
      setNotice(editingClassItem ? 'Updated class in registry.' : 'Added class to registry.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save class');
    } finally {
      setSavingClass(false);
    }
  }

  async function handleToggleClassActive(cls: InstitutionClass) {
    const targetInst = isInstAdmin ? scopedInstId : registryInstId;
    if (!targetInst) return;
    try {
      await saveRegistryClass({
        id: cls.id,
        institution_id: targetInst,
        class_name: cls.class_name,
        sort_order: cls.sort_order,
        is_active: cls.is_active === false,
      });
      await loadRegistryForTab(targetInst);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update class status');
    }
  }

  async function handleDeleteRegistryClassItem(cls: InstitutionClass) {
    const targetInst = isInstAdmin ? scopedInstId : registryInstId;
    if (!targetInst) return;
    try {
      await deleteRegistryClass(cls.id, targetInst);
      await loadRegistryForTab(targetInst);
      setNotice(`Removed class "${cls.class_name}" from registry.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete class');
    }
  }

  async function handleSaveRegistrySubjectSubmit(e: React.FormEvent) {
    e.preventDefault();
    const targetInst = isInstAdmin ? scopedInstId : registryInstId;
    if (!targetInst || !newSubjectName.trim()) return;
    setSavingSubject(true);
    setError(null);
    try {
      await saveRegistrySubject({
        id: editingSubjectItem?.id,
        institution_id: targetInst,
        subject_name: newSubjectName.trim(),
        subject_code: newSubjectCode.trim() || null,
        is_active: editingSubjectItem ? editingSubjectItem.is_active !== false : true,
      });
      setNewSubjectName('');
      setNewSubjectCode('');
      setEditingSubjectItem(null);
      await loadRegistryForTab(targetInst);
      setNotice(editingSubjectItem ? 'Updated subject in registry.' : 'Added subject to registry.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save subject');
    } finally {
      setSavingSubject(false);
    }
  }

  async function handleToggleSubjectActive(sub: InstitutionSubject) {
    const targetInst = isInstAdmin ? scopedInstId : registryInstId;
    if (!targetInst) return;
    try {
      await saveRegistrySubject({
        id: sub.id,
        institution_id: targetInst,
        subject_name: sub.subject_name,
        subject_code: sub.subject_code ?? null,
        is_active: sub.is_active === false,
      });
      await loadRegistryForTab(targetInst);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update subject status');
    }
  }

  async function handleDeleteRegistrySubjectItem(sub: InstitutionSubject) {
    const targetInst = isInstAdmin ? scopedInstId : registryInstId;
    if (!targetInst) return;
    try {
      await deleteRegistrySubject(sub.id, targetInst);
      await loadRegistryForTab(targetInst);
      setNotice(`Removed subject "${sub.subject_name}" from registry.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete subject');
    }
  }

  async function handleToggleClassSubjectMapping(classId: string, subjectId: string, currentlyLinked: boolean) {
    const targetInst = isInstAdmin ? scopedInstId : registryInstId;
    if (!targetInst) return;
    const key = `${classId}_${subjectId}`;
    setTogglingMappingKey(key);
    try {
      await setRegistryMapping({
        institution_id: targetInst,
        class_id: classId,
        subject_id: subjectId,
        linked: !currentlyLinked,
      });
      await loadRegistryForTab(targetInst);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update mapping');
    } finally {
      setTogglingMappingKey(null);
    }
  }

  const navItems: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview & Exams', icon: <BarChart3 className="w-4 h-4" /> },
    ...(!isInstAdmin
      ? [{ id: 'institutions' as const, label: 'Institutions', icon: <Building2 className="w-4 h-4" /> }]
      : []),
    { id: 'registry', label: 'Classes & Subjects', icon: <Layers className="w-4 h-4" /> },
    { id: 'users', label: 'User Management', icon: <Users className="w-4 h-4" /> },
  ];

  const previewPalette = computeAccessiblePalette({
    primaryColor: instPrimaryColor,
    secondaryColor: instSecondaryColor,
    accentColor: instAccentColor,
  });

  const activeInstBrand = isInstAdmin
    ? currentUser.institution ||
      (institutions[0]
        ? {
            name: institutions[0].name,
            logo_url: institutions[0].logo_url || undefined,
            logo_file_id: institutions[0].logo_file_id || undefined,
            primary_color: institutions[0].primary_color || undefined,
            secondary_color: institutions[0].secondary_color || undefined,
            accent_color: institutions[0].accent_color || undefined,
          }
        : null)
    : null;
  const activeInstDisplayName =
    currentUser.institution?.short_name?.trim() ||
    activeInstBrand?.name?.trim() ||
    currentUser.institution_name ||
    'Examination Centre';

  const activeUserInstForBatch = isInstAdmin
    ? scopedInstId
    : userInstFilter !== 'all'
      ? userInstFilter
      : institutions[0]?.id || '';

  return (
    <div className={`${isInstAdmin ? '' : 'ec-default-theme '}min-h-screen bg-[#F8F9FA] flex flex-col`}>
      {/* Top Bar */}
      <header
        className={`sticky top-0 z-30 ec-glass-header border-b px-4 lg:px-6 h-16 flex items-center justify-between gap-4 ${
          isInstAdmin
            ? 'bg-[var(--ec-header-bg)]/95 text-[var(--ec-header-text)] border-[var(--ec-header-border)]'
            : 'bg-white/90 border-slate-200'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open menu"
            className="lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-slate-300/80 bg-white/95 text-slate-700 hover:bg-slate-50 ec-btn-tactile"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            {isInstAdmin ? (
              <BrandLogo branding={activeInstBrand} />
            ) : (
              <div
                style={{ backgroundImage: 'var(--brand-gradient-primary)' }}
                className="w-8 h-8 rounded-lg text-white flex items-center justify-center shadow-xs"
              >
                <ShieldCheck className="w-4 h-4" />
              </div>
            )}
            <span
              className={`font-display font-bold text-base sm:text-lg ${
                isInstAdmin ? 'text-[var(--ec-header-text)]' : 'text-[#0A3D62]'
              }`}
            >
              {isInstAdmin ? activeInstDisplayName : 'Examination Centre'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <span
            className={`hidden sm:inline text-sm truncate max-w-[240px] ${
              isInstAdmin ? 'text-[var(--ec-header-muted)]' : 'text-slate-600'
            }`}
          >
            {currentUser.full_name} · {isInstAdmin ? 'Institution Admin' : 'Admin'}
          </span>
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300/80 bg-white/95 hover:bg-white text-sm font-medium text-slate-800 flex items-center gap-2 whitespace-nowrap shrink-0 ec-btn-tactile"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <div className="flex-1 flex">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:flex-col w-64 bg-white border-r border-slate-200 p-4 gap-1 shrink-0">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors whitespace-nowrap ${
                  active
                    ? isInstAdmin
                      ? 'bg-[var(--ec-tab-active-bg)] text-[var(--ec-tab-active-text)]'
                      : 'bg-[#0A3D62] text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </aside>

        {/* Mobile Offcanvas Drawer */}
        {drawerOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div className="fixed inset-0 bg-slate-900/40 ec-backdrop-fade" onClick={() => setDrawerOpen(false)} />
            <div className="relative w-72 max-w-[85vw] bg-white h-full border-r border-slate-200 p-4 flex flex-col gap-2 z-10 ec-drawer-slide">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                <span className="font-display font-bold text-[#0A3D62]">Admin Menu</span>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Close menu"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setDrawerOpen(false);
                  }}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 ${
                    activeTab === item.id
                      ? 'bg-[#0A3D62] text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Main Content */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1280px] mx-auto w-full space-y-6">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center justify-between gap-2">
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)} className="text-xs font-semibold underline">
                Dismiss
              </button>
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center justify-between gap-2">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)} className="text-xs font-semibold underline">
                Dismiss
              </button>
            </div>
          )}

          {activeTab === 'overview' && (
            <div className="space-y-6 ec-fade-slide-in">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold text-[#0A3D62] tracking-tight">
                    {isInstAdmin ? `${activeInstDisplayName} Overview` : 'Platform Overview'}
                  </h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    {isInstAdmin
                      ? 'Institution personnel, class governance, and scheduled examinations.'
                      : 'Institutional counts, active personnel, and master examination schedule.'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {isInstAdmin ? (
                    institutions[0] && (
                      <button
                        type="button"
                        onClick={() => openEditInstitutionModal(institutions[0])}
                        className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm font-medium text-slate-800 flex items-center gap-2 whitespace-nowrap ec-btn-tactile"
                      >
                        <Palette className="w-4 h-4 text-[var(--ec-primary-text)]" />
                        <span>Institution Branding</span>
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      onClick={openNewInstitutionModal}
                      className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm font-medium text-slate-800 whitespace-nowrap ec-btn-tactile"
                    >
                      New Institution
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={openNewUserModal}
                    className="min-h-[44px] px-4 py-2 rounded-lg ec-btn-gradient-primary ec-btn-tactile text-sm font-semibold whitespace-nowrap"
                  >
                    Provision User
                  </button>
                </div>
              </div>

              {/* KPI Strip */}
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                {[
                  { label: 'Institutions', value: stats?.totalInstitutions ?? 0 },
                  { label: 'Active Teachers', value: stats?.activeTeachers ?? 0 },
                  { label: 'Active Students', value: stats?.activeStudents ?? 0 },
                  { label: 'Total Exams', value: stats?.totalExams ?? 0 },
                  { label: 'Ongoing Exams', value: stats?.ongoingExams ?? 0, accent: true },
                  { label: 'Completed Exams', value: stats?.completedExams ?? 0 },
                ].map((kpi) => (
                  <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl p-4 ec-card-interactive">
                    <div className="flex items-center justify-between gap-1.5">
                      <p className="text-xs font-medium text-slate-500">{kpi.label}</p>
                      {kpi.accent && (kpi.value > 0) && (
                        <span className="w-2 h-2 rounded-full bg-[#FD7E14] ec-live-pulse shrink-0" />
                      )}
                    </div>
                    <p
                      className={`mt-1.5 text-2xl font-bold tabular-nums ${
                        kpi.accent ? 'text-[#FD7E14]' : 'text-[#0A3D62]'
                      }`}
                    >
                      {loading ? '—' : kpi.value}
                    </p>
                  </div>
                ))}
              </div>

              {/* Master Exams Table / Cards */}
              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                    {(['all', 'ongoing', 'upcoming', 'completed'] as const).map((status) => (
                      <button
                        key={status}
                        type="button"
                        onClick={() => {
                          setExamFilter(status);
                          setExamPage(0);
                        }}
                        className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize whitespace-nowrap transition-colors ${
                          examFilter === status
                            ? 'bg-white text-[#0A3D62] shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {status}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full md:w-72">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={examSearch}
                      onChange={(e) => {
                        setExamSearch(e.target.value);
                        setExamPage(0);
                      }}
                      placeholder="Search exam or code..."
                      className="w-full min-h-[40px] pl-9 pr-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-[#0D6EFD] focus:outline-none"
                    />
                  </div>
                </div>

                {loading ? (
                  <div className="p-6 space-y-3">
                    <div className="h-10 rounded ec-shimmer" />
                    <div className="h-10 rounded ec-shimmer" />
                  </div>
                ) : pagedExams.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    No examinations match the selected filter.
                  </div>
                ) : (
                  <>
                    {/* Desktop Table */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                          <tr>
                            <th className="py-3 px-4">Code</th>
                            <th className="py-3 px-4">Exam Name</th>
                            <th className="py-3 px-4">Date &amp; Window</th>
                            <th className="py-3 px-4">Status</th>
                            <th className="py-3 px-4 text-right">Candidates</th>
                            <th className="py-3 px-4 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {pagedExams.map((ex) => {
                            const status = getExamTimingStatus(ex);
                            return (
                              <tr key={ex.id} className="hover:bg-slate-50/70">
                                <td className="py-3 px-4 font-mono text-xs text-slate-700">{ex.exam_code}</td>
                                <td className="py-3 px-4 font-medium text-slate-900">
                                  <div>{ex.exam_name}</div>
                                  {ex.institution_name && (
                                    <div className="text-xs text-slate-500">{ex.institution_name}</div>
                                  )}
                                </td>
                                <td className="py-3 px-4 text-slate-600 tabular-nums text-xs">
                                  {ex.exam_date} · {new Date(ex.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} –{' '}
                                  {new Date(ex.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </td>
                                <td className="py-3 px-4 text-xs font-medium">
                                  <span
                                    className={
                                      status === 'ongoing'
                                        ? 'text-[#FD7E14]'
                                        : status === 'upcoming'
                                          ? 'text-[#0D6EFD]'
                                          : 'text-emerald-700'
                                    }
                                  >
                                    {status === 'ongoing' ? 'Ongoing' : status === 'upcoming' ? 'Upcoming' : 'Completed'}
                                  </span>
                                </td>
                                <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                                  {ex.assigned_student_ids.length}
                                </td>
                                <td className="py-3 px-4 text-right">
                                  <button
                                    type="button"
                                    aria-label={`Delete ${ex.exam_name}`}
                                    onClick={() => setDeleteExamTarget(ex)}
                                    className="inline-flex items-center justify-center p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Stacked Cards */}
                    <div className="md:hidden divide-y divide-slate-200">
                      {pagedExams.map((ex) => {
                        const status = getExamTimingStatus(ex);
                        return (
                          <div key={ex.id} className="p-4 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-xs text-slate-600">{ex.exam_code}</span>
                              <span
                                className={`text-xs font-semibold ${
                                  status === 'ongoing'
                                    ? 'text-[#FD7E14]'
                                    : status === 'upcoming'
                                      ? 'text-[#0D6EFD]'
                                      : 'text-emerald-700'
                                }`}
                              >
                                {status === 'ongoing' ? 'Ongoing' : status === 'upcoming' ? 'Upcoming' : 'Completed'}
                              </span>
                            </div>
                            <p className="font-semibold text-slate-900">{ex.exam_name}</p>
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs text-slate-500 tabular-nums">
                                {ex.exam_date} · {ex.assigned_student_ids.length} candidates
                              </p>
                              <button
                                type="button"
                                onClick={() => setDeleteExamTarget(ex)}
                                className="px-2.5 py-1 rounded-md border border-red-200 text-red-600 text-xs font-medium inline-flex items-center gap-1"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Delete</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                      <span className="tabular-nums">
                        Page {examPage + 1} of {totalExamPages} ({filteredExams.length} exams)
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={examPage === 0}
                          onClick={() => setExamPage((p) => Math.max(0, p - 1))}
                          className="min-h-[36px] px-2.5 rounded border border-slate-200 disabled:opacity-40 flex items-center gap-1"
                        >
                          <ChevronLeft className="w-4 h-4" />
                          <span>Prev</span>
                        </button>
                        <button
                          type="button"
                          disabled={examPage + 1 >= totalExamPages}
                          onClick={() => setExamPage((p) => p + 1)}
                          className="min-h-[36px] px-2.5 rounded border border-slate-200 disabled:opacity-40 flex items-center gap-1"
                        >
                          <span>Next</span>
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </section>
            </div>
          )}

          {activeTab === 'institutions' && !isInstAdmin && (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold text-[#0A3D62] tracking-tight">Institutions</h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Configure educational institutions, logos, and contact directories.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openNewInstitutionModal}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0D6EFD] hover:bg-[#0B5ED7] text-white text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Institution</span>
                </button>
              </div>

              {institutions.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
                  <Building2 className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                  <p className="font-semibold text-slate-800">No institutions created yet</p>
                  <p className="text-sm text-slate-500 mt-1 mb-4">
                    Create your first institution before provisioning Teacher and Student accounts.
                  </p>
                  <button
                    type="button"
                    onClick={openNewInstitutionModal}
                    className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0D6EFD] text-white text-sm font-semibold"
                  >
                    Create First Institution
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {institutions.map((inst) => (
                    <div key={inst.id} className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
                      <div className="space-y-3">
                        <div className="flex items-start gap-3.5">
                          <BrandLogo
                            branding={{
                              name: inst.name,
                              logo_file_id: inst.logo_file_id,
                              logo_url: inst.logo_url ?? null,
                            }}
                            sizeClass="w-12 h-12"
                            fallbackBg="#F1F5F9"
                            fallbackColor="#0A3D62"
                          />
                          <div className="min-w-0 flex-1">
                            <h2 className="font-semibold text-base text-[#0A3D62] truncate">{inst.name}</h2>
                            <p className="text-xs text-slate-500 mt-0.5 truncate">
                              {[inst.details?.shortName, inst.details?.address].filter(Boolean).join(' · ') || 'No address added'}
                            </p>
                            {inst.tagline && (
                              <p className="text-xs text-slate-600 mt-1 line-clamp-1">{inst.tagline}</p>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 border border-slate-200/80 p-2.5 text-center">
                          <div>
                            <p className="text-sm font-bold text-[#0A3D62] tabular-nums">
                              {inst.teacher_count ?? 0}
                            </p>
                            <p className="text-[11px] text-slate-500">Teachers</p>
                          </div>
                          <div>
                            <p className="text-sm font-bold text-[#0A3D62] tabular-nums">
                              {inst.student_count ?? 0}
                            </p>
                            <p className="text-[11px] text-slate-500">Students</p>
                          </div>
                          <div>
                            <p className="text-sm font-bold text-[#FD7E14] tabular-nums">
                              {inst.active_exam_count ?? 0}
                            </p>
                            <p className="text-[11px] text-slate-500">Active Exams</p>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-3 text-xs text-slate-600 border-t border-slate-100 pt-3">
                        <div className="space-y-0.5 min-w-0">
                          {inst.details?.contactEmail && <p className="truncate">{inst.details.contactEmail}</p>}
                          {inst.details?.contactPhone && <p className="truncate">{inst.details.contactPhone}</p>}
                          {!inst.details?.contactEmail && !inst.details?.contactPhone && (
                            <p className="text-slate-400">
                              {(inst.total_exam_count ?? 0)} total exam{(inst.total_exam_count ?? 0) === 1 ? '' : 's'}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0" aria-label="Institution palette">
                          <span
                            title={`Primary ${inst.primary_color || DEFAULT_BRANDING.primaryColor}`}
                            className="w-4 h-4 rounded-sm border border-slate-300"
                            style={{ backgroundColor: inst.primary_color || DEFAULT_BRANDING.primaryColor }}
                          />
                          <span
                            title={`Accent ${inst.accent_color || DEFAULT_BRANDING.accentColor}`}
                            className="w-4 h-4 rounded-sm border border-slate-300"
                            style={{ backgroundColor: inst.accent_color || DEFAULT_BRANDING.accentColor }}
                          />
                          <span
                            title={`Surface ${inst.secondary_color || DEFAULT_BRANDING.secondaryColor}`}
                            className="w-4 h-4 rounded-sm border border-slate-300"
                            style={{ backgroundColor: inst.secondary_color || DEFAULT_BRANDING.secondaryColor }}
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setUserInstFilter(inst.id);
                            setUserClassFilter('all');
                            setUserBatchFilter('all');
                            setSelectedUserIds([]);
                            setActiveTab('users');
                          }}
                          className="min-h-[40px] flex-1 px-3 rounded-lg bg-[#0A3D62] hover:opacity-95 text-white text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                        >
                          <Users className="w-3.5 h-3.5" />
                          <span>See Users</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditInstitutionModal(inst)}
                          className="min-h-[40px] px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center justify-center gap-1.5 whitespace-nowrap"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${inst.name}`}
                          onClick={() => {
                            setDeleteInstTarget(inst);
                            setDeleteInstConfirmText('');
                          }}
                          className="min-h-[40px] min-w-[40px] px-2.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB: STRUCTURED CLASSES & SUBJECTS REGISTRY */}
          {activeTab === 'registry' && (
            <div className="space-y-6 ec-fade-slide-in">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold text-[#0A3D62] tracking-tight">
                    Classes &amp; Subjects Registry
                  </h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Standardize canonical classes, subjects, and curriculum mappings for dropdowns, CSV validation, and batch promotion.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!isInstAdmin && institutions.length > 0 && (
                    <select
                      aria-label="Registry Institution"
                      value={registryInstId}
                      onChange={(e) => setRegistryInstId(e.target.value)}
                      className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
                    >
                      {institutions.map((inst) => (
                        <option key={inst.id} value={inst.id}>
                          {inst.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    disabled={!(isInstAdmin ? scopedInstId : registryInstId)}
                    onClick={() => setPromotionModalOpen(true)}
                    className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <GraduationCap className="w-4 h-4 text-[var(--ec-accent-text)]" />
                    <span>Promote Batch</span>
                  </button>
                </div>
              </div>

              {loadingRegistry ? (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="h-64 rounded-xl border border-slate-200 ec-shimmer" />
                  <div className="h-64 rounded-xl border border-slate-200 ec-shimmer" />
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    {/* Classes Registry Card */}
                    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h2 className="font-display font-bold text-base text-[#0A3D62]">
                            Canonical Classes ({registryData.classes.length})
                          </h2>
                          <p className="text-xs text-slate-500">Ordered from entry grade to graduating batch.</p>
                        </div>
                      </div>

                      <form onSubmit={handleSaveRegistryClassSubmit} className="flex flex-wrap sm:flex-nowrap gap-2">
                        <input
                          type="text"
                          required
                          value={newClassName}
                          onChange={(e) => setNewClassName(e.target.value)}
                          placeholder="e.g. Grade 10 - A"
                          className="flex-1 min-w-[160px] min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
                        />
                        <input
                          type="number"
                          value={newClassOrder}
                          onChange={(e) => setNewClassOrder(e.target.value)}
                          title="Sort Order"
                          placeholder="Order"
                          className="w-20 min-h-[40px] rounded-lg border border-slate-300 px-2.5 text-sm font-mono tabular-nums"
                        />
                        <button
                          type="submit"
                          disabled={savingClass}
                          className="min-h-[40px] px-4 rounded-lg bg-[#0D6EFD] hover:bg-[#0B5ED7] text-white text-xs font-semibold shrink-0 disabled:opacity-50"
                        >
                          {editingClassItem ? 'Update' : 'Add Class'}
                        </button>
                        {editingClassItem && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingClassItem(null);
                              setNewClassName('');
                              setNewClassOrder('1');
                            }}
                            className="min-h-[40px] px-3 rounded-lg border border-slate-300 text-xs font-medium"
                          >
                            Cancel
                          </button>
                        )}
                      </form>

                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-72 overflow-y-auto">
                        {registryData.classes.length === 0 ? (
                          <p className="p-6 text-center text-xs text-slate-500">
                            No classes defined yet. Add classes above to enable structured dropdowns.
                          </p>
                        ) : (
                          registryData.classes.map((cls) => (
                            <div
                              key={cls.id}
                              className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="font-mono text-[11px] text-slate-400 tabular-nums w-6">
                                  #{cls.sort_order}
                                </span>
                                <span
                                  className={`font-semibold truncate ${
                                    cls.is_active === false ? 'line-through text-slate-400' : 'text-slate-900'
                                  }`}
                                >
                                  {cls.class_name}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => void handleToggleClassActive(cls)}
                                  className={`px-2 py-1 rounded border text-[11px] font-medium ${
                                    cls.is_active !== false
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                      : 'border-slate-200 bg-slate-100 text-slate-500'
                                  }`}
                                >
                                  {cls.is_active !== false ? 'Active' : 'Archived'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingClassItem(cls);
                                    setNewClassName(cls.class_name);
                                    setNewClassOrder(String(cls.sort_order ?? 1));
                                  }}
                                  className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100"
                                  aria-label={`Edit ${cls.class_name}`}
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteRegistryClassItem(cls)}
                                  className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50"
                                  aria-label={`Delete ${cls.class_name}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </section>

                    {/* Subjects Registry Card */}
                    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                      <div>
                        <h2 className="font-display font-bold text-base text-[#0A3D62]">
                          Canonical Subjects ({registryData.subjects.length})
                        </h2>
                        <p className="text-xs text-slate-500">Manage official subjects and optional course codes.</p>
                      </div>

                      <form onSubmit={handleSaveRegistrySubjectSubmit} className="flex flex-wrap sm:flex-nowrap gap-2">
                        <input
                          type="text"
                          required
                          value={newSubjectName}
                          onChange={(e) => setNewSubjectName(e.target.value)}
                          placeholder="e.g. Physics"
                          className="flex-1 min-w-[150px] min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
                        />
                        <input
                          type="text"
                          value={newSubjectCode}
                          onChange={(e) => setNewSubjectCode(e.target.value)}
                          placeholder="Code (PHY-101)"
                          className="w-32 min-h-[40px] rounded-lg border border-slate-300 px-2.5 text-sm font-mono"
                        />
                        <button
                          type="submit"
                          disabled={savingSubject}
                          className="min-h-[40px] px-4 rounded-lg bg-[#0D6EFD] hover:bg-[#0B5ED7] text-white text-xs font-semibold shrink-0 disabled:opacity-50"
                        >
                          {editingSubjectItem ? 'Update' : 'Add Subject'}
                        </button>
                        {editingSubjectItem && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSubjectItem(null);
                              setNewSubjectName('');
                              setNewSubjectCode('');
                            }}
                            className="min-h-[40px] px-3 rounded-lg border border-slate-300 text-xs font-medium"
                          >
                            Cancel
                          </button>
                        )}
                      </form>

                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-72 overflow-y-auto">
                        {registryData.subjects.length === 0 ? (
                          <p className="p-6 text-center text-xs text-slate-500">
                            No subjects defined yet. Add subjects above to map them to classes.
                          </p>
                        ) : (
                          registryData.subjects.map((sub) => (
                            <div
                              key={sub.id}
                              className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`font-semibold truncate ${
                                    sub.is_active === false ? 'line-through text-slate-400' : 'text-slate-900'
                                  }`}
                                >
                                  {sub.subject_name}
                                </span>
                                {sub.subject_code && (
                                  <span className="font-mono text-[11px] text-slate-500">{sub.subject_code}</span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => void handleToggleSubjectActive(sub)}
                                  className={`px-2 py-1 rounded border text-[11px] font-medium ${
                                    sub.is_active !== false
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                      : 'border-slate-200 bg-slate-100 text-slate-500'
                                  }`}
                                >
                                  {sub.is_active !== false ? 'Active' : 'Archived'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSubjectItem(sub);
                                    setNewSubjectName(sub.subject_name);
                                    setNewSubjectCode(sub.subject_code || '');
                                  }}
                                  className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100"
                                  aria-label={`Edit ${sub.subject_name}`}
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteRegistrySubjectItem(sub)}
                                  className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50"
                                  aria-label={`Delete ${sub.subject_name}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </section>
                  </div>

                  {/* Class <-> Subject Mapping Selector */}
                  {registryData.classes.length > 0 && registryData.subjects.length > 0 && (
                    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <BookOpen className="w-4 h-4 text-[#0D6EFD]" />
                          <div>
                            <h2 className="font-display font-bold text-base text-[#0A3D62]">
                              Class Curriculum Mapping
                            </h2>
                            <p className="text-xs text-slate-500">
                              Select a class and check all subjects taught in that class.
                            </p>
                          </div>
                        </div>

                        <select
                          aria-label="Mapping Class Selector"
                          value={selectedRegistryClassId}
                          onChange={(e) => setSelectedRegistryClassId(e.target.value)}
                          className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-[#0A3D62]"
                        >
                          {registryData.classes.map((cls) => (
                            <option key={cls.id} value={cls.id}>
                              {cls.class_name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
                        {registryData.subjects.map((sub) => {
                          const linked = registryData.mappings.some(
                            (m) => m.class_id === selectedRegistryClassId && m.subject_id === sub.id,
                          );
                          const busy = togglingMappingKey === `${selectedRegistryClassId}_${sub.id}`;
                          return (
                            <label
                              key={sub.id}
                              className={`min-h-[44px] px-3 py-2 rounded-lg border flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors ${
                                linked
                                  ? 'border-[#0D6EFD] bg-blue-50/60 text-[#0A3D62] font-semibold'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  disabled={busy}
                                  checked={linked}
                                  onChange={() =>
                                    void handleToggleClassSubjectMapping(
                                      selectedRegistryClassId,
                                      sub.id,
                                      linked,
                                    )
                                  }
                                  className="w-4 h-4 accent-[#0D6EFD]"
                                />
                                <span className="truncate">{sub.subject_name}</span>
                              </span>
                              {sub.subject_code && (
                                <span className="font-mono text-[10px] text-slate-400 shrink-0">
                                  {sub.subject_code}
                                </span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </>
              )}
            </div>
          )}

          {activeTab === 'users' && (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold text-[#0A3D62] tracking-tight">User Management</h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Provision, edit, bulk-import, promote batches, or delete accounts.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPromotionModalOpen(true)}
                    disabled={!activeUserInstForBatch}
                    className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50"
                  >
                    <GraduationCap className="w-4 h-4 text-[var(--ec-accent-text)]" />
                    <span>Promote Batch</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCsvModalOpen(true)}
                    disabled={institutions.length === 0}
                    className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-[#0D6EFD]" />
                    <span>Bulk CSV Import</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      openNewUserModal();
                      if (!isInstAdmin && userInstFilter !== 'all') setUserInstId(userInstFilter);
                    }}
                    disabled={institutions.length === 0}
                    className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0D6EFD] hover:bg-[#0B5ED7] text-white text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50"
                  >
                    <Plus className="w-4 h-4" />
                    <span>{isInstAdmin ? 'Create Teacher / Student' : 'Provision User'}</span>
                  </button>
                </div>
              </div>

              {selectedInstitutionObj && (
                <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-sky-900">
                  <span>
                    Scoped to Institution: <strong>{selectedInstitutionObj.name}</strong> ({filteredUsers.length} matching users)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setUserInstFilter('all');
                      setSelectedUserIds([]);
                    }}
                    className="font-semibold text-[#0D6EFD] hover:underline"
                  >
                    Show All Institutions
                  </button>
                </div>
              )}

              {institutions.length === 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  Create an Institution first in the Institutions tab before adding Teachers or Students.
                </div>
              )}

              {selectedUserIds.length > 0 && (
                <div className="rounded-xl border border-[#0D6EFD]/30 bg-blue-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs font-semibold text-[#0A3D62] tabular-nums">
                    {selectedUserIds.length} user{selectedUserIds.length === 1 ? '' : 's'} selected
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setBulkClassName('');
                        setBulkBatchYear('');
                        setBulkReassignOpen(true);
                      }}
                      className="min-h-[36px] px-3 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-800 flex items-center gap-1.5"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 text-[#0D6EFD]" />
                      <span>Reassign Class / Batch</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDeleteUsersTarget(
                          users.filter((u) => selectedUserIds.includes(u.id) && u.role !== 'admin'),
                        )
                      }
                      className="min-h-[36px] px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Selected</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedUserIds([])}
                      className="text-xs font-medium text-slate-600 hover:underline px-2"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              )}

              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-col gap-3">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                      {(isInstAdmin
                        ? (['all', 'teacher', 'student'] as const)
                        : (['all', 'teacher', 'student', 'institution_admin', 'admin'] as const)
                      ).map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setRoleFilter(r)}
                          className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                            roleFilter === r ? 'bg-white text-[#0A3D62] shadow-sm' : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {r === 'all'
                            ? 'All Roles'
                            : r === 'institution_admin'
                              ? 'Inst. Admins'
                              : `${r}s`}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {!isInstAdmin && (
                        <select
                          aria-label="Filter by Institution"
                          value={userInstFilter}
                          onChange={(e) => {
                            setUserInstFilter(e.target.value);
                            setUserClassFilter('all');
                            setSelectedUserIds([]);
                          }}
                          className="min-h-[40px] rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white text-slate-700 max-w-[220px]"
                        >
                          <option value="all">All Institutions ({institutions.length})</option>
                          {institutions.map((inst) => (
                            <option key={inst.id} value={inst.id}>
                              {inst.name}
                            </option>
                          ))}
                        </select>
                      )}

                      <select
                        aria-label="Filter by Academic Status"
                        value={academicStatusFilter}
                        onChange={(e) => setAcademicStatusFilter(e.target.value as 'all' | AcademicStatus)}
                        className="min-h-[40px] rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white text-slate-700"
                      >
                        <option value="all">All Statuses</option>
                        <option value="active">Active</option>
                        <option value="alumni">Alumni</option>
                        <option value="suspended">Suspended</option>
                      </select>

                      <select
                        aria-label="Filter by Class"
                        value={userClassFilter}
                        onChange={(e) => setUserClassFilter(e.target.value)}
                        className="min-h-[40px] rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white text-slate-700"
                      >
                        <option value="all">All Classes ({availableUserClasses.length})</option>
                        {availableUserClasses.map((cls) => (
                          <option key={cls} value={cls}>
                            {cls}
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label="Filter by Batch"
                        value={userBatchFilter}
                        onChange={(e) => setUserBatchFilter(e.target.value)}
                        className="min-h-[40px] rounded-lg border border-slate-300 px-3 py-1.5 text-sm bg-white text-slate-700"
                      >
                        <option value="all">All Batches</option>
                        {availableUserBatches.map((b) => (
                          <option key={b} value={b}>
                            Batch {b}
                          </option>
                        ))}
                      </select>

                      <div className="relative w-full sm:w-56">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="search"
                          value={userSearch}
                          onChange={(e) => setUserSearch(e.target.value)}
                          placeholder="Search name, ID, class..."
                          className="w-full min-h-[40px] pl-9 pr-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-[#0D6EFD] focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="py-3 px-4 w-10">
                          <input
                            type="checkbox"
                            aria-label="Select all visible users"
                            checked={allVisibleSelected}
                            disabled={selectableVisibleUsers.length === 0}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedUserIds(selectableVisibleUsers.map((u) => u.id));
                              } else {
                                setSelectedUserIds([]);
                              }
                            }}
                            className="w-4 h-4 accent-[#0D6EFD]"
                          />
                        </th>
                        <th className="py-3 px-4">ID</th>
                        <th className="py-3 px-4">Name &amp; Email</th>
                        <th className="py-3 px-4">Role &amp; Status</th>
                        <th className="py-3 px-4">Class / Subject Assignments</th>
                        <th className="py-3 px-4 text-right">Batch</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredUsers.map((u) => {
                        const mappings = u.class_assignments || [];
                        const isSelected = selectedUserIds.includes(u.id);
                        const canModifyRow =
                          u.role !== 'admin' && !(isInstAdmin && u.role === 'institution_admin');
                        const acStatus = u.academic_status || 'active';
                        return (
                          <tr key={u.id} className={`hover:bg-slate-50/70 align-top ${isSelected ? 'bg-blue-50/40' : ''}`}>
                            <td className="py-3 px-4">
                              {canModifyRow && (
                                <input
                                  type="checkbox"
                                  aria-label={`Select ${u.full_name}`}
                                  checked={isSelected}
                                  onChange={(e) => {
                                    setSelectedUserIds((prev) =>
                                      e.target.checked
                                        ? [...prev, u.id]
                                        : prev.filter((id) => id !== u.id),
                                    );
                                  }}
                                  className="w-4 h-4 accent-[#0D6EFD] mt-0.5"
                                />
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-slate-700">{u.candidate_or_staff_id || '—'}</td>
                            <td className="py-3 px-4">
                              <div className="font-medium text-slate-900">{u.full_name}</div>
                              <div className="text-xs text-slate-500">{u.email}</div>
                            </td>
                            <td className="py-3 px-4 text-xs">
                              <span className="capitalize font-semibold text-[#0A3D62] block">
                                {u.role.replace('_', ' ')}
                              </span>
                              {acStatus !== 'active' && (
                                <span
                                  className={`text-[11px] font-semibold capitalize ${
                                    acStatus === 'alumni' ? 'text-amber-700' : 'text-red-600'
                                  }`}
                                >
                                  {acStatus}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-700">
                              {u.role === 'teacher' && mappings.length > 0 ? (
                                <div className="flex flex-wrap gap-1.5">
                                  {mappings.map((m, idx) => (
                                    <span
                                      key={`${m.class_id}_${m.subject_id}_${idx}`}
                                      className="inline-block px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-700 font-medium"
                                    >
                                      {m.class_id}
                                      {m.subject_id ? ` — ${m.subject_id}` : ''}
                                      {m.batch_year ? ` (${m.batch_year})` : ''}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <span>
                                  {[u.class_name, ...(u.subjects || [])].filter(Boolean).join(' · ') || '—'}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-600">
                              {u.batch_year ?? '—'}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {canModifyRow && (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openEditUserModal(u)}
                                    className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-medium text-slate-700"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Delete ${u.full_name}`}
                                    onClick={() => setDeleteUsersTarget([u])}
                                    className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="md:hidden divide-y divide-slate-200">
                  {filteredUsers.map((u) => {
                    const mappings = u.class_assignments || [];
                    const isSelected = selectedUserIds.includes(u.id);
                    const canModifyRow =
                      u.role !== 'admin' && !(isInstAdmin && u.role === 'institution_admin');
                    const acStatus = u.academic_status || 'active';
                    return (
                      <div key={u.id} className={`p-4 space-y-2 ${isSelected ? 'bg-blue-50/40' : ''}`}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {canModifyRow && (
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={(e) => {
                                  setSelectedUserIds((prev) =>
                                    e.target.checked
                                      ? [...prev, u.id]
                                      : prev.filter((id) => id !== u.id),
                                  );
                                }}
                                className="w-4 h-4 accent-[#0D6EFD]"
                              />
                            )}
                            <span className="font-mono text-xs text-slate-600">{u.candidate_or_staff_id || '—'}</span>
                          </div>
                          <div className="flex items-center gap-2 text-xs font-semibold">
                            {acStatus !== 'active' && (
                              <span
                                className={`capitalize ${
                                  acStatus === 'alumni' ? 'text-amber-700' : 'text-red-600'
                                }`}
                              >
                                {acStatus}
                              </span>
                            )}
                            <span className="capitalize text-[#0D6EFD]">{u.role.replace('_', ' ')}</span>
                          </div>
                        </div>
                        <div>
                          <p className="font-semibold text-slate-900">{u.full_name}</p>
                          <p className="text-xs text-slate-500">{u.email}</p>
                        </div>
                        {u.role === 'teacher' && mappings.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {mappings.map((m, idx) => (
                              <span
                                key={`${m.class_id}_${m.subject_id}_${idx}`}
                                className="inline-block px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-xs text-slate-700"
                              >
                                {m.class_id}
                                {m.subject_id ? ` — ${m.subject_id}` : ''}
                                {m.batch_year ? ` (${m.batch_year})` : ''}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-slate-600">
                            {[u.class_name, ...(u.subjects || []), u.batch_year].filter(Boolean).join(' · ')}
                          </p>
                        )}
                        {canModifyRow && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openEditUserModal(u)}
                              className="min-h-[40px] flex-1 rounded-lg border border-slate-200 text-xs font-medium text-slate-700"
                            >
                              Edit Account
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteUsersTarget([u])}
                              className="min-h-[40px] px-3 rounded-lg border border-red-200 text-red-600 text-xs font-medium"
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          )}
        </main>
      </div>

      {/* Institution Modal with White-Label Branding Controls */}
      {instModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center sm:p-4">
          <div className="bg-white w-full h-full sm:h-auto sm:max-w-2xl sm:rounded-xl border border-slate-200 flex flex-col max-h-screen sm:max-h-[92vh]">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <h2 className="font-display font-bold text-lg text-[#0A3D62]">
                {editingInstId ? 'Edit Institution & Portal Branding' : 'Add Institution & Portal Branding'}
              </h2>
              <button
                type="button"
                onClick={() => setInstModalOpen(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveInstitution} className="p-5 space-y-5 overflow-y-auto">
              {/* Identity */}
              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-slate-500">Institutional Identity</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-sm font-medium text-slate-700 mb-1">Institution Name</label>
                    <input
                      type="text"
                      required
                      value={instName}
                      onChange={(e) => setInstName(e.target.value)}
                      placeholder="St. Xavier's Institute of Science"
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Short Name / Acronym</label>
                    <input
                      type="text"
                      value={instShortName}
                      onChange={(e) => setInstShortName(e.target.value)}
                      placeholder="SXIS"
                      maxLength={24}
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Portal Tagline / Footer Text (optional)
                  </label>
                  <input
                    type="text"
                    value={instTagline}
                    onChange={(e) => setInstTagline(e.target.value)}
                    placeholder="Department of Examinations · Academic Integrity Portal"
                    className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {/* Visual Assets */}
              <div className="space-y-3 border-t border-slate-200 pt-4">
                <h3 className="text-xs font-semibold text-slate-500">Visual Assets (Stored via Google Drive)</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Institution Logo</label>
                    <div className="flex items-center gap-3">
                      <BrandLogo
                        branding={{
                          name: instName || 'Preview',
                          logo_file_id: instLogoFileId,
                          logo_url: instLogoUrl,
                        }}
                        sizeClass="w-11 h-11"
                        fallbackBg="#F1F5F9"
                        fallbackColor="#0A3D62"
                      />
                      <label className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-2 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        <span>{uploadingLogo ? 'Uploading...' : instLogoFileId ? 'Replace Logo' : 'Upload Logo'}</span>
                        <input type="file" accept="image/*" onChange={handleLogoUpload} className="hidden" />
                      </label>
                      {instLogoFileId && (
                        <button
                          type="button"
                          onClick={() => {
                            setInstLogoFileId(null);
                            setInstLogoUrl(null);
                          }}
                          className="text-xs text-slate-500 hover:text-red-600"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Browser Tab Favicon</label>
                    <div className="flex items-center gap-3">
                      {instFaviconUrl ? (
                        <img
                          src={instFaviconUrl}
                          alt="Favicon preview"
                          referrerPolicy="no-referrer"
                          className="w-11 h-11 rounded-lg object-contain bg-white border border-slate-200 p-1.5 shrink-0"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-lg bg-slate-100 text-slate-500 flex items-center justify-center shrink-0">
                          <ImageIcon className="w-4 h-4" />
                        </div>
                      )}
                      <label className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-2 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        <span>{uploadingFavicon ? 'Uploading...' : instFaviconFileId ? 'Replace Icon' : 'Upload Favicon'}</span>
                        <input
                          type="file"
                          accept="image/png,image/svg+xml,image/x-icon,image/jpeg,image/webp"
                          onChange={handleFaviconUpload}
                          className="hidden"
                        />
                      </label>
                      {instFaviconFileId && (
                        <button
                          type="button"
                          onClick={() => {
                            setInstFaviconFileId(null);
                            setInstFaviconUrl(null);
                          }}
                          className="text-xs text-slate-500 hover:text-red-600"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Color Palette & Live Preview */}
              <div className="space-y-3 border-t border-slate-200 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Palette className="w-4 h-4 text-[#0D6EFD]" />
                    <h3 className="text-xs font-semibold text-slate-500">Theme Colors &amp; Accessibility Preview</h3>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetBrandingColors}
                    className="min-h-[34px] px-3 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset to Default (Blue, Orange &amp; White)</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Primary Color</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={previewPalette.primary}
                        onChange={(e) => setInstPrimaryColor(e.target.value.toUpperCase())}
                        className="w-10 h-10 rounded border border-slate-300 cursor-pointer p-0.5 bg-white shrink-0"
                      />
                      <input
                        type="text"
                        value={instPrimaryColor}
                        onChange={(e) => setInstPrimaryColor(e.target.value)}
                        maxLength={7}
                        className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 font-mono text-xs uppercase"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Secondary / Accent Color</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={previewPalette.accent}
                        onChange={(e) => setInstAccentColor(e.target.value.toUpperCase())}
                        className="w-10 h-10 rounded border border-slate-300 cursor-pointer p-0.5 bg-white shrink-0"
                      />
                      <input
                        type="text"
                        value={instAccentColor}
                        onChange={(e) => setInstAccentColor(e.target.value)}
                        maxLength={7}
                        className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 font-mono text-xs uppercase"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Surface / Header Color</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={previewPalette.secondary}
                        onChange={(e) => setInstSecondaryColor(e.target.value.toUpperCase())}
                        className="w-10 h-10 rounded border border-slate-300 cursor-pointer p-0.5 bg-white shrink-0"
                      />
                      <input
                        type="text"
                        value={instSecondaryColor}
                        onChange={(e) => setInstSecondaryColor(e.target.value)}
                        maxLength={7}
                        className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 font-mono text-xs uppercase"
                      />
                    </div>
                  </div>
                </div>

                {/* Live Theme Preview */}
                <div className="rounded-xl border border-slate-200 overflow-hidden bg-[#F8F9FA]">
                  <div
                    className="px-4 py-2.5 flex items-center justify-between gap-3 border-b"
                    style={{
                      backgroundColor: previewPalette.secondary,
                      color: previewPalette.onSecondary,
                      borderColor: previewPalette.headerBorder,
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <BrandLogo
                        branding={{
                          name: instName || 'Preview Institution',
                          logo_file_id: instLogoFileId,
                          logo_url: instLogoUrl,
                        }}
                        sizeClass="w-7 h-7"
                        fallbackBg={previewPalette.primary}
                        fallbackColor={previewPalette.onPrimary}
                      />
                      <span className="font-display font-bold text-sm truncate">
                        {instShortName.trim() || instName.trim() || 'Institution Portal'}
                      </span>
                    </div>
                    <span
                      className="px-2.5 py-1 rounded text-[11px] font-semibold tabular-nums shrink-0"
                      style={{
                        backgroundColor: previewPalette.accent,
                        color: previewPalette.onAccent,
                      }}
                    >
                      Live Exam · 45:00
                    </span>
                  </div>
                  <div className="p-3.5 flex flex-wrap items-center justify-between gap-3 bg-white">
                    <div className="text-xs text-slate-600 space-y-0.5">
                      <p className="font-semibold" style={{ color: previewPalette.primaryTextOnLight }}>
                        WCAG AA Contrast Verified
                      </p>
                      <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                        Primary {previewPalette.primaryContrast}:1 · Accent {previewPalette.accentContrast}:1 · Header {previewPalette.secondaryContrast}:1
                      </p>
                      {instTagline.trim() && (
                        <p className="text-[11px] text-slate-500 truncate max-w-xs">{instTagline.trim()}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      tabIndex={-1}
                      className="px-3.5 py-1.5 rounded-lg text-xs font-semibold shrink-0"
                      style={{
                        backgroundColor: previewPalette.primary,
                        color: previewPalette.onPrimary,
                      }}
                    >
                      Primary Action
                    </button>
                  </div>
                </div>
              </div>

              {/* Contact Info */}
              <div className="space-y-3 border-t border-slate-200 pt-4">
                <h3 className="text-xs font-semibold text-slate-500">Directory &amp; Contact</h3>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Campus Address</label>
                  <input
                    type="text"
                    value={instAddress}
                    onChange={(e) => setInstAddress(e.target.value)}
                    className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Contact Email</label>
                    <input
                      type="email"
                      value={instEmail}
                      onChange={(e) => setInstEmail(e.target.value)}
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Contact Phone</label>
                    <input
                      type="tel"
                      value={instPhone}
                      onChange={(e) => setInstPhone(e.target.value)}
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setInstModalOpen(false)}
                  className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingInst || uploadingLogo || uploadingFavicon}
                  className="min-h-[44px] px-5 py-2 rounded-lg bg-[#0D6EFD] text-white text-sm font-semibold disabled:opacity-60"
                >
                  {savingInst ? 'Saving...' : 'Save Institution'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* User Provisioning Modal */}
      {userModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center sm:p-4">
          <div className="bg-white w-full h-full sm:h-auto sm:max-w-lg sm:rounded-xl border border-slate-200 flex flex-col max-h-screen">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display font-bold text-lg text-[#0A3D62]">
                {editingUserId ? 'Edit User Account' : 'Create Teacher / Student'}
              </h2>
              <button
                type="button"
                onClick={() => setUserModalOpen(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveUser} className="p-5 space-y-4 overflow-y-auto">
              <div className={`grid gap-2 p-1 bg-slate-100 rounded-lg ${isInstAdmin ? 'grid-cols-2' : 'grid-cols-3'}`}>
                {(isInstAdmin
                  ? (['student', 'teacher'] as const)
                  : (['student', 'teacher', 'institution_admin'] as const)
                ).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setUserRole(r)}
                    className={`min-h-[40px] rounded-md text-xs sm:text-sm font-medium capitalize ${
                      userRole === r ? 'bg-white text-[#0A3D62] shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    {r === 'institution_admin' ? 'Inst. Admin' : r}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Institution {isInstAdmin ? '(Locked)' : ''}
                </label>
                <select
                  required
                  disabled={isInstAdmin}
                  value={isInstAdmin ? scopedInstId : userInstId}
                  onChange={(e) => setUserInstId(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white disabled:bg-slate-100 disabled:text-slate-600"
                >
                  {institutions.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={userFullName}
                    onChange={(e) => setUserFullName(e.target.value)}
                    className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    {userRole === 'student' ? 'Candidate ID' : 'Staff / Admin ID'}
                  </label>
                  <input
                    type="text"
                    required
                    value={userStaffOrCandId}
                    onChange={(e) => setUserStaffOrCandId(e.target.value)}
                    placeholder={userRole === 'student' ? 'CAND-2026-01' : 'FAC-201'}
                    className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  required
                  value={userEmail}
                  onChange={(e) => setUserEmail(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  {editingUserId ? 'New Password (leave blank to keep current)' : 'Initial Password'}
                </label>
                <input
                  type="password"
                  required={!editingUserId}
                  minLength={6}
                  value={userPassword}
                  onChange={(e) => setUserPassword(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              {userRole === 'institution_admin' ? (
                <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900">
                  Institution Admins manage branding, classes &amp; subjects, user provisioning, CSV imports, and batch promotions exclusively within the selected institution.
                </div>
              ) : userRole === 'teacher' ? (() => {
                const activeRegClasses = (modalRegistry?.classes || []).filter((c) => c.is_active !== false);
                const activeRegSubjects = (modalRegistry?.subjects || []).filter((s) => s.is_active !== false);
                const hasRegClasses = activeRegClasses.length > 0;
                const hasRegSubjects = activeRegSubjects.length > 0;

                return (
                  <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-[#0A3D62]">Class &amp; Subject Assignments</p>
                        <p className="text-xs text-slate-500">
                          Attach one or more classes, subjects, and batch years to this teacher.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setUserClassAssignments((prev) => [
                            ...prev,
                            {
                              class_id: activeRegClasses[0]?.class_name || '',
                              subject_id: '',
                              batch_year:
                                prev[prev.length - 1]?.batch_year ?? new Date().getFullYear(),
                            },
                          ])
                        }
                        className="min-h-[36px] px-3 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-[#0A3D62] flex items-center gap-1.5 shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Row</span>
                      </button>
                    </div>

                    <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                      {userClassAssignments.map((row, idx) => {
                        const clsObj = activeRegClasses.find(
                          (c) => c.class_name.trim().toLowerCase() === row.class_id.trim().toLowerCase(),
                        );
                        const mappedSubIds = clsObj
                          ? new Set(
                              (modalRegistry?.mappings || [])
                                .filter((m) => m.class_id === clsObj.id)
                                .map((m) => m.subject_id),
                            )
                          : null;
                        const rowSubjects =
                          mappedSubIds && mappedSubIds.size > 0
                            ? activeRegSubjects.filter((s) => mappedSubIds.has(s.id))
                            : activeRegSubjects;

                        return (
                          <div
                            key={idx}
                            className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-white p-2.5 rounded-lg border border-slate-200"
                          >
                            <div className="sm:col-span-5">
                              <label className="block text-[11px] font-medium text-slate-500 mb-0.5">Class / Grade</label>
                              {hasRegClasses ? (
                                <select
                                  required={idx === 0}
                                  value={row.class_id}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setUserClassAssignments((prev) =>
                                      prev.map((item, i) => (i === idx ? { ...item, class_id: val } : item)),
                                    );
                                  }}
                                  className="w-full min-h-[38px] rounded-md border border-slate-300 px-2.5 text-sm bg-white"
                                >
                                  <option value="">Select class...</option>
                                  {activeRegClasses.map((c) => (
                                    <option key={c.id} value={c.class_name}>
                                      {c.class_name}
                                    </option>
                                  ))}
                                  {row.class_id &&
                                    !activeRegClasses.some((c) => c.class_name === row.class_id) && (
                                      <option value={row.class_id}>{row.class_id} (Legacy)</option>
                                    )}
                                </select>
                              ) : (
                                <input
                                  type="text"
                                  required={idx === 0}
                                  value={row.class_id}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setUserClassAssignments((prev) =>
                                      prev.map((item, i) => (i === idx ? { ...item, class_id: val } : item)),
                                    );
                                  }}
                                  placeholder="Grade 10 - A"
                                  className="w-full min-h-[38px] rounded-md border border-slate-300 px-2.5 text-sm"
                                />
                              )}
                            </div>
                            <div className="sm:col-span-4">
                              <label className="block text-[11px] font-medium text-slate-500 mb-0.5">Subject</label>
                              {hasRegSubjects ? (
                                <select
                                  value={row.subject_id}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setUserClassAssignments((prev) =>
                                      prev.map((item, i) => (i === idx ? { ...item, subject_id: val } : item)),
                                    );
                                  }}
                                  className="w-full min-h-[38px] rounded-md border border-slate-300 px-2.5 text-sm bg-white"
                                >
                                  <option value="">Any / All</option>
                                  {rowSubjects.map((s) => (
                                    <option key={s.id} value={s.subject_name}>
                                      {s.subject_name}
                                    </option>
                                  ))}
                                  {row.subject_id &&
                                    !rowSubjects.some((s) => s.subject_name === row.subject_id) && (
                                      <option value={row.subject_id}>{row.subject_id}</option>
                                    )}
                                </select>
                              ) : (
                                <input
                                  type="text"
                                  value={row.subject_id}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setUserClassAssignments((prev) =>
                                      prev.map((item, i) => (i === idx ? { ...item, subject_id: val } : item)),
                                    );
                                  }}
                                  placeholder="Physics"
                                  className="w-full min-h-[38px] rounded-md border border-slate-300 px-2.5 text-sm"
                                />
                              )}
                            </div>
                            <div className="sm:col-span-2">
                              <label className="block text-[11px] font-medium text-slate-500 mb-0.5">Batch</label>
                              <input
                                type="number"
                                value={row.batch_year ?? ''}
                                onChange={(e) => {
                                  const val = e.target.value ? Number(e.target.value) : null;
                                  setUserClassAssignments((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, batch_year: val } : item)),
                                  );
                                }}
                                className="w-full min-h-[38px] rounded-md border border-slate-300 px-2 text-sm tabular-nums"
                              />
                            </div>
                            <div className="sm:col-span-1 flex justify-end pt-3 sm:pt-4">
                              <button
                                type="button"
                                disabled={userClassAssignments.length <= 1}
                                onClick={() =>
                                  setUserClassAssignments((prev) => prev.filter((_, i) => i !== idx))
                                }
                                aria-label="Remove assignment row"
                                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 disabled:opacity-40"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })() : (() => {
                const activeRegClasses = (modalRegistry?.classes || []).filter((c) => c.is_active !== false);
                const activeRegSubjects = (modalRegistry?.subjects || []).filter((s) => s.is_active !== false);
                const selectedClsObj = activeRegClasses.find(
                  (c) => c.class_name.trim().toLowerCase() === userClassName.trim().toLowerCase(),
                );
                const mappedSubIds = selectedClsObj
                  ? new Set(
                      (modalRegistry?.mappings || [])
                        .filter((m) => m.class_id === selectedClsObj.id)
                        .map((m) => m.subject_id),
                    )
                  : null;
                const suggestedSubjects =
                  mappedSubIds && mappedSubIds.size > 0
                    ? activeRegSubjects.filter((s) => mappedSubIds.has(s.id))
                    : activeRegSubjects;
                const currentSubSet = new Set(
                  userSubjects
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                );

                return (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-sm font-medium text-slate-700">Class / Grade</label>
                          {activeRegClasses.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setUserCustomClassMode((m) => !m)}
                              className="text-[11px] font-semibold text-[#0D6EFD] hover:underline"
                            >
                              {userCustomClassMode ? 'Registry' : 'Custom'}
                            </button>
                          )}
                        </div>
                        {activeRegClasses.length > 0 && !userCustomClassMode ? (
                          <select
                            value={userClassName}
                            onChange={(e) => setUserClassName(e.target.value)}
                            className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                          >
                            <option value="">Select class...</option>
                            {activeRegClasses.map((c) => (
                              <option key={c.id} value={c.class_name}>
                                {c.class_name}
                              </option>
                            ))}
                            {userClassName &&
                              !activeRegClasses.some((c) => c.class_name === userClassName) && (
                                <option value={userClassName}>{userClassName}</option>
                              )}
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={userClassName}
                            onChange={(e) => setUserClassName(e.target.value)}
                            placeholder="Grade 12 - A"
                            className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                          />
                        )}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Batch Year</label>
                        <input
                          type="number"
                          value={userBatchYear}
                          onChange={(e) => setUserBatchYear(e.target.value)}
                          className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Academic Status</label>
                        <select
                          value={userAcademicStatus}
                          onChange={(e) => setUserAcademicStatus(e.target.value as AcademicStatus)}
                          className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                        >
                          <option value="active">Active</option>
                          <option value="alumni">Alumni (Archive)</option>
                          <option value="suspended">Suspended</option>
                        </select>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="block text-sm font-medium text-slate-700">
                        Enrolled Subjects / Courses (comma-separated, optional)
                      </label>
                      {suggestedSubjects.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {suggestedSubjects.map((sub) => {
                            const active = currentSubSet.has(sub.subject_name);
                            return (
                              <button
                                key={sub.id}
                                type="button"
                                onClick={() => {
                                  const next = new Set(currentSubSet);
                                  if (active) next.delete(sub.subject_name);
                                  else next.add(sub.subject_name);
                                  setUserSubjects(Array.from(next).join(', '));
                                }}
                                className={`px-2.5 py-1 rounded border text-xs font-medium ${
                                  active
                                    ? 'border-[#0D6EFD] bg-blue-50 text-[#0A3D62]'
                                    : 'border-slate-200 bg-slate-50 text-slate-700'
                                }`}
                              >
                                {active ? '✓ ' : '+ '}
                                {sub.subject_name}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      <input
                        type="text"
                        value={userSubjects}
                        onChange={(e) => setUserSubjects(e.target.value)}
                        placeholder="Physics, Mathematics, Chemistry"
                        className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                  </>
                );
              })()}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setUserModalOpen(false)}
                  className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingUser}
                  className="min-h-[44px] px-5 py-2 rounded-lg bg-[#0D6EFD] text-white text-sm font-semibold disabled:opacity-60"
                >
                  {savingUser ? 'Saving...' : editingUserId ? 'Save Changes' : 'Create Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Safeguarded Cascade Institution Delete Modal */}
      {deleteInstTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-4"
        >
          <div className="bg-white w-full max-w-md rounded-2xl border-2 border-red-600 shadow-2xl overflow-hidden">
            <div className="bg-red-600 text-white px-5 py-4 flex items-center gap-3">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <div>
                <h2 className="font-display font-bold text-base">Delete Institution Permanently</h2>
                <p className="text-xs opacity-90">Cascades across database, auth accounts, and Google Drive</p>
              </div>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-sm text-slate-700 leading-relaxed">
                Deleting <strong>{deleteInstTarget.name}</strong> will permanently erase:
              </p>
              <ul className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-xl p-3.5 space-y-1 tabular-nums">
                <li>• <strong>{deleteInstTarget.teacher_count ?? 0}</strong> Teacher accounts</li>
                <li>• <strong>{deleteInstTarget.student_count ?? 0}</strong> Student accounts</li>
                <li>• <strong>{deleteInstTarget.total_exam_count ?? 0}</strong> Exams, CBT questions, submissions, and proctoring logs</li>
                <li>• All stored Google Drive branding assets &amp; exam folders</li>
              </ul>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Type exact institution name <span className="font-mono text-red-700">{deleteInstTarget.name}</span> to confirm:
                </label>
                <input
                  type="text"
                  value={deleteInstConfirmText}
                  onChange={(e) => setDeleteInstConfirmText(e.target.value)}
                  placeholder={deleteInstTarget.name}
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={deletingInst}
                  onClick={() => {
                    setDeleteInstTarget(null);
                    setDeleteInstConfirmText('');
                  }}
                  className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-sm font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingInst || deleteInstConfirmText.trim() !== deleteInstTarget.name.trim()}
                  onClick={() => void handleConfirmDeleteInstitution()}
                  className="min-h-[42px] px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-semibold disabled:opacity-40"
                >
                  {deletingInst ? 'Deleting Cascade...' : 'Delete Institution'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Class/Batch Reassignment Modal */}
      {bulkReassignOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
        >
          <div className="bg-white w-full max-w-md rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display font-bold text-base text-[#0A3D62]">
                Bulk Reassign Class / Batch ({selectedUserIds.length} Users)
              </h2>
              <button
                type="button"
                onClick={() => setBulkReassignOpen(false)}
                className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-slate-100 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmBulkReassign} className="p-5 space-y-4">
              <p className="text-xs text-slate-500">
                Leave either field blank to keep each selected user&apos;s existing value for that field.
              </p>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">New Class / Grade</label>
                <input
                  type="text"
                  value={bulkClassName}
                  onChange={(e) => setBulkClassName(e.target.value)}
                  placeholder="Grade 12 - B"
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">New Batch Year</label>
                <input
                  type="number"
                  value={bulkBatchYear}
                  onChange={(e) => setBulkBatchYear(e.target.value)}
                  placeholder="2027"
                  className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={runningBulkAction}
                  onClick={() => setBulkReassignOpen(false)}
                  className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={runningBulkAction || (!bulkClassName.trim() && !bulkBatchYear.trim())}
                  className="min-h-[42px] px-5 rounded-lg bg-[#0D6EFD] text-white text-sm font-semibold disabled:opacity-50"
                >
                  {runningBulkAction ? 'Updating...' : 'Apply Reassignment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* User Delete Confirmation Modal */}
      {deleteUsersTarget && deleteUsersTarget.length > 0 && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
        >
          <div className="bg-white w-full max-w-md rounded-2xl border border-red-200 shadow-2xl overflow-hidden">
            <div className="bg-red-600 text-white px-5 py-4 flex items-center gap-2.5">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="font-display font-bold text-base">
                Delete {deleteUsersTarget.length} User Account{deleteUsersTarget.length === 1 ? '' : 's'}?
              </h2>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-sm text-slate-700">
                This permanently removes auth access and exam assignments for:
              </p>
              <div className="max-h-36 overflow-y-auto bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs space-y-1">
                {deleteUsersTarget.map((u) => (
                  <p key={u.id} className="truncate font-medium text-slate-800">
                    • {u.full_name} ({u.email})
                  </p>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={runningBulkAction}
                  onClick={() => setDeleteUsersTarget(null)}
                  className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={runningBulkAction}
                  onClick={() => void handleConfirmBulkDeleteUsers()}
                  className="min-h-[42px] px-5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-semibold disabled:opacity-50"
                >
                  {runningBulkAction ? 'Deleting...' : 'Confirm Delete'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bulk CSV Import Modal */}
      <BulkCsvImportModal
        isOpen={csvModalOpen}
        currentUserRole={currentUser.role}
        institutions={institutions}
        defaultInstitutionId={
          isInstAdmin
            ? scopedInstId
            : userInstFilter !== 'all'
              ? userInstFilter
              : institutions[0]?.id || ''
        }
        existingUsers={users}
        onClose={() => setCsvModalOpen(false)}
        onImported={async () => {
          await loadAllData();
        }}
      />

      {/* Delete Exam Confirmation Modal */}
      {deleteExamTarget && (
        <DeleteExamModal
          exam={deleteExamTarget}
          onClose={() => setDeleteExamTarget(null)}
          onDeleted={({ examId, driveDeletedCount, preservedBankCount }) => {
            setDeleteExamTarget(null);
            setExams((prev) => prev.filter((ex) => ex.id !== examId));
            setNotice(
              `Examination deleted (${driveDeletedCount} Drive file${driveDeletedCount === 1 ? '' : 's'} cleaned${
                preservedBankCount > 0 ? `, ${preservedBankCount} banked CBT question(s) preserved` : ''
              }).`,
            );
            void loadAllData();
          }}
        />
      )}

      {/* Academic Batch Promotion Wizard Modal */}
      {promotionModalOpen && activeUserInstForBatch && (
        <BatchPromotionWizardModal
          institutionId={activeUserInstForBatch}
          institutionName={institutions.find((i) => i.id === activeUserInstForBatch)?.name}
          registryClasses={registryData.classes}
          existingClasses={availableUserClasses}
          onClose={() => setPromotionModalOpen(false)}
          onCompleted={() => {
            void loadAllData();
            void loadRegistryForTab(activeUserInstForBatch);
          }}
        />
      )}
    </div>
  );
};
