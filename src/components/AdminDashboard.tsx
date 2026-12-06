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
} from 'lucide-react';
import { apiFetch, fileToBase64, loadActiveRouteState, saveActiveRouteState } from '../lib/api.ts';
import {
  computeAccessiblePalette,
  DEFAULT_BRANDING,
  normalizeHexColor,
} from '../lib/branding.ts';
import { BrandLogo } from './BrandLogo.tsx';
import type { AdminStats, Exam, Institution, UserProfile, UserRole } from '../types.ts';

interface AdminDashboardProps {
  currentUser: UserProfile;
  backendMode: 'supabase' | 'local';
  driveMode: 'apps_script' | 'local';
  onLogout: () => void;
}

type AdminTab = 'overview' | 'institutions' | 'users';

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  currentUser,
  onLogout,
}) => {
  const [activeTab, setActiveTabState] = useState<AdminTab>(() => {
    const saved = loadActiveRouteState(currentUser.id).adminTab;
    return saved === 'institutions' || saved === 'users' || saved === 'overview' ? saved : 'overview';
  });
  const setActiveTab = (tab: AdminTab) => {
    setActiveTabState(tab);
    saveActiveRouteState(currentUser.id, { adminTab: tab });
  };
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [institutions, setInstitutions] = useState<Institution[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Overview exam filters & pagination
  const [examFilter, setExamFilter] = useState<'all' | 'ongoing' | 'upcoming' | 'completed'>('all');
  const [examSearch, setExamSearch] = useState('');
  const [examPage, setExamPage] = useState(0);
  const EXAMS_PER_PAGE = 8;

  // Institution modal state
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

  // User modal state
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [userRole, setUserRole] = useState<'teacher' | 'student'>('student');
  const [userFullName, setUserFullName] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [userPassword, setUserPassword] = useState('');
  const [userStaffOrCandId, setUserStaffOrCandId] = useState('');
  const [userInstId, setUserInstId] = useState('');
  const [userClassName, setUserClassName] = useState('');
  const [userSubjects, setUserSubjects] = useState('');
  const [userBatchYear, setUserBatchYear] = useState(String(new Date().getFullYear()));
  const [savingUser, setSavingUser] = useState(false);

  // User directory filters
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [userSearch, setUserSearch] = useState('');

  async function loadAllData() {
    setLoading(true);
    setError(null);
    try {
      const [s, instList, examList, userList] = await Promise.all([
        apiFetch<AdminStats>('/api/admin/stats'),
        apiFetch<Institution[]>('/api/institutions'),
        apiFetch<Exam[]>('/api/exams?limit=200'),
        apiFetch<UserProfile[]>('/api/users?limit=300'),
      ]);
      setStats(s);
      setInstitutions(instList);
      setExams(examList);
      setUsers(userList);
      if (instList.length > 0 && !userInstId) {
        setUserInstId(instList[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard data');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAllData();
  }, []);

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

  const filteredUsers = users.filter((u) => {
    if (roleFilter !== 'all' && u.role !== roleFilter) return false;
    if (userSearch.trim()) {
      const q = userSearch.toLowerCase();
      return (
        u.full_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.candidate_or_staff_id || '').toLowerCase().includes(q) ||
        (u.class_name || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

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
    setEditingUserId(null);
    setUserRole('student');
    setUserFullName('');
    setUserEmail('');
    setUserPassword('');
    setUserStaffOrCandId('');
    setUserInstId(institutions[0]?.id || '');
    setUserClassName('');
    setUserSubjects('');
    setUserBatchYear(String(new Date().getFullYear()));
    setUserModalOpen(true);
  }

  function openEditUserModal(u: UserProfile) {
    setEditingUserId(u.id);
    setUserRole(u.role === 'teacher' ? 'teacher' : 'student');
    setUserFullName(u.full_name);
    setUserEmail(u.email);
    setUserPassword('');
    setUserStaffOrCandId(u.candidate_or_staff_id || '');
    setUserInstId(u.institution_id || institutions[0]?.id || '');
    setUserClassName(u.class_name || '');
    setUserSubjects((u.subjects || []).join(', '));
    setUserBatchYear(u.batch_year ? String(u.batch_year) : String(new Date().getFullYear()));
    setUserModalOpen(true);
  }

  async function handleSaveUser(e: React.FormEvent) {
    e.preventDefault();
    setSavingUser(true);
    setError(null);
    try {
      const subjectArr = userSubjects
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      if (editingUserId) {
        await apiFetch<UserProfile>(`/api/users/${encodeURIComponent(editingUserId)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            full_name: userFullName,
            institution_id: userInstId || null,
            class_name: userClassName || null,
            subjects: subjectArr,
            batch_year: userBatchYear ? Number(userBatchYear) : null,
            ...(userPassword.trim() ? { password: userPassword } : {}),
          }),
        });
      } else {
        await apiFetch<UserProfile>('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            role: userRole,
            full_name: userFullName,
            email: userEmail,
            password: userPassword,
            institution_id: userInstId,
            candidate_or_staff_id: userStaffOrCandId,
            class_name: userClassName || null,
            subjects: subjectArr,
            batch_year: userBatchYear ? Number(userBatchYear) : null,
          }),
        });
      }
      setUserModalOpen(false);
      await loadAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save user');
    } finally {
      setSavingUser(false);
    }
  }

  const navItems: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview & Exams', icon: <BarChart3 className="w-4 h-4" /> },
    { id: 'institutions', label: 'Institutions', icon: <Building2 className="w-4 h-4" /> },
    { id: 'users', label: 'User Management', icon: <Users className="w-4 h-4" /> },
  ];

  const previewPalette = computeAccessiblePalette({
    primaryColor: instPrimaryColor,
    secondaryColor: instSecondaryColor,
    accentColor: instAccentColor,
  });

  return (
    <div className="ec-default-theme min-h-screen bg-[#F8F9FA] flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-white/90 ec-glass-header border-b border-slate-200 px-4 lg:px-6 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open menu"
            className="lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 ec-btn-tactile"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <div
              style={{ backgroundImage: 'var(--brand-gradient-primary)' }}
              className="w-8 h-8 rounded-lg text-white flex items-center justify-center shadow-xs"
            >
              <ShieldCheck className="w-4 h-4" />
            </div>
            <span className="font-display font-bold text-base sm:text-lg text-[#0A3D62]">
              Examination Centre
            </span>
          </div>
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <span className="hidden sm:inline text-sm text-slate-600 truncate max-w-[220px]">
            {currentUser.full_name} · Admin
          </span>
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-sm font-medium text-slate-700 flex items-center gap-2 whitespace-nowrap shrink-0 ec-btn-tactile"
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
                    ? 'bg-[#0A3D62] text-white'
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
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          {activeTab === 'overview' && (
            <div className="space-y-6 ec-fade-slide-in">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold text-[#0A3D62] tracking-tight">
                    Platform Overview
                  </h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Institutional counts, active personnel, and master examination schedule.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={openNewInstitutionModal}
                    className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm font-medium text-slate-800 whitespace-nowrap ec-btn-tactile"
                  >
                    New Institution
                  </button>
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
                            <p className="text-xs text-slate-500 tabular-nums">
                              {ex.exam_date} · {ex.assigned_student_ids.length} candidates
                            </p>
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

          {activeTab === 'institutions' && (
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

                      <div className="flex items-center justify-between gap-3 text-xs text-slate-600 border-t border-slate-100 pt-3">
                        <div className="space-y-0.5 min-w-0">
                          {inst.details?.contactEmail && <p className="truncate">{inst.details.contactEmail}</p>}
                          {inst.details?.contactPhone && <p className="truncate">{inst.details.contactPhone}</p>}
                          {!inst.details?.contactEmail && !inst.details?.contactPhone && (
                            <p className="text-slate-400">White-label theme configured</p>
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

                      <button
                        type="button"
                        onClick={() => openEditInstitutionModal(inst)}
                        className="min-h-[40px] w-full rounded-lg border border-slate-200 hover:bg-slate-50 text-sm font-medium text-slate-700 flex items-center justify-center gap-2"
                      >
                        <Edit3 className="w-4 h-4" />
                        <span>Edit Branding &amp; Details</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'users' && (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold text-[#0A3D62] tracking-tight">User Management</h1>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Provision Teacher and Student accounts with institution, class, and subject assignments.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openNewUserModal}
                  disabled={institutions.length === 0}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0D6EFD] hover:bg-[#0B5ED7] text-white text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  <span>Create Teacher / Student</span>
                </button>
              </div>

              {institutions.length === 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  Create an Institution first in the Institutions tab before adding Teachers or Students.
                </div>
              )}

              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    {(['all', 'teacher', 'student', 'admin'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRoleFilter(r)}
                        className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition-colors ${
                          roleFilter === r ? 'bg-white text-[#0A3D62] shadow-sm' : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {r === 'all' ? 'All Roles' : `${r}s`}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full md:w-72">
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

                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="py-3 px-4">ID</th>
                        <th className="py-3 px-4">Name &amp; Email</th>
                        <th className="py-3 px-4">Role</th>
                        <th className="py-3 px-4">Class / Subjects</th>
                        <th className="py-3 px-4 text-right">Batch</th>
                        <th className="py-3 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredUsers.map((u) => (
                        <tr key={u.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 font-mono text-xs text-slate-700">{u.candidate_or_staff_id || '—'}</td>
                          <td className="py-3 px-4">
                            <div className="font-medium text-slate-900">{u.full_name}</div>
                            <div className="text-xs text-slate-500">{u.email}</div>
                          </td>
                          <td className="py-3 px-4 capitalize text-xs font-semibold text-[#0A3D62]">{u.role}</td>
                          <td className="py-3 px-4 text-xs text-slate-600">
                            {[u.class_name, ...(u.subjects || [])].filter(Boolean).join(' · ') || '—'}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-600">
                            {u.batch_year ?? '—'}
                          </td>
                          <td className="py-3 px-4 text-right">
                            {u.role !== 'admin' && (
                              <button
                                type="button"
                                onClick={() => openEditUserModal(u)}
                                className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-medium text-slate-700"
                              >
                                Edit
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="md:hidden divide-y divide-slate-200">
                  {filteredUsers.map((u) => (
                    <div key={u.id} className="p-4 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-xs text-slate-600">{u.candidate_or_staff_id || '—'}</span>
                        <span className="capitalize text-xs font-semibold text-[#0D6EFD]">{u.role}</span>
                      </div>
                      <div>
                        <p className="font-semibold text-slate-900">{u.full_name}</p>
                        <p className="text-xs text-slate-500">{u.email}</p>
                      </div>
                      <p className="text-xs text-slate-600">
                        {[u.class_name, ...(u.subjects || []), u.batch_year].filter(Boolean).join(' · ')}
                      </p>
                      {u.role !== 'admin' && (
                        <button
                          type="button"
                          onClick={() => openEditUserModal(u)}
                          className="min-h-[40px] w-full rounded-lg border border-slate-200 text-xs font-medium text-slate-700"
                        >
                          Edit Account
                        </button>
                      )}
                    </div>
                  ))}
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
              {!editingUserId && (
                <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-lg">
                  {(['student', 'teacher'] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setUserRole(r)}
                      className={`min-h-[40px] rounded-md text-sm font-medium capitalize ${
                        userRole === r ? 'bg-white text-[#0A3D62] shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Institution</label>
                <select
                  required
                  value={userInstId}
                  onChange={(e) => setUserInstId(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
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
                    {userRole === 'teacher' ? 'Staff ID' : 'Candidate ID'}
                  </label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingUserId)}
                    value={userStaffOrCandId}
                    onChange={(e) => setUserStaffOrCandId(e.target.value)}
                    placeholder={userRole === 'teacher' ? 'FAC-201' : 'CAND-2026-01'}
                    className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  required
                  disabled={Boolean(editingUserId)}
                  value={userEmail}
                  onChange={(e) => setUserEmail(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Class / Grade</label>
                  <input
                    type="text"
                    value={userClassName}
                    onChange={(e) => setUserClassName(e.target.value)}
                    placeholder="Grade 12 - A"
                    className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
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
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Subjects / Courses (comma-separated)
                </label>
                <input
                  type="text"
                  value={userSubjects}
                  onChange={(e) => setUserSubjects(e.target.value)}
                  placeholder="Physics, Mathematics, Chemistry"
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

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
    </div>
  );
};
