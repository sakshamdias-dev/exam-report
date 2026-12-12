import { useEffect, useState } from 'react';
import {
  apiFetch,
  clearActiveRouteState,
  clearPersistedAuth,
  loadPersistedAuth,
  savePersistedAuth,
  setAuthToken,
  setSessionInvalidatedHandler,
  SINGLE_DEVICE_LOGOUT_MSG,
  subscribeGlobalProgress,
  type GlobalProgressState,
} from './lib/api.ts';
import {
  applyInstitutionBranding,
  clearInstitutionBranding,
  loadBrandingCache,
  resetInstitutionBrandingToDefault,
  saveBrandingCache,
} from './lib/branding.ts';
import { setRuntimeRtcConfig } from './lib/webrtc.ts';
import { wsClient } from './lib/wsClient.ts';
import { LoginView } from './components/LoginView.tsx';
import { AdminDashboard } from './components/AdminDashboard.tsx';
import { TeacherDashboard } from './components/TeacherDashboard.tsx';
import { StudentDashboard } from './components/StudentDashboard.tsx';
import type { AuthSession, InstitutionBranding } from './types.ts';

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [checkingBootstrap, setCheckingBootstrap] = useState(true);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [globalProgress, setGlobalProgress] = useState<GlobalProgressState>({
    active: false,
    percent: null,
  });

  useEffect(() => {
    return subscribeGlobalProgress(setGlobalProgress);
  }, []);

  useEffect(() => {
    const clearClientAuthAndShowLogin = (reason: string | null) => {
      wsClient.disconnect(false);
      setAuthToken(null);
      setRuntimeRtcConfig(null);
      clearPersistedAuth();
      clearActiveRouteState();
      clearInstitutionBranding();
      setSession(null);
      if (reason) {
        setSessionNotice(reason);
      }
    };

    setSessionInvalidatedHandler((reason) => {
      clearClientAuthAndShowLogin(reason || SINGLE_DEVICE_LOGOUT_MSG);
    });

    const restoreAndCheck = async () => {
      try {
        const persisted = loadPersistedAuth();
        if (persisted?.token) {
          setAuthToken(persisted.token);
          // Optimistically apply cached branding immediately while /api/auth/me verifies single-device token
          if (persisted.user.role === 'admin') {
            resetInstitutionBrandingToDefault();
          } else if (persisted.user.institution) {
            applyInstitutionBranding(persisted.user.institution);
          }

          try {
            const verified = await apiFetch<Partial<AuthSession> & { user: AuthSession['user'] }>(
              '/api/auth/me',
            );
            const mergedSession: AuthSession = {
              ...persisted,
              ...verified,
              token: persisted.token,
              sessionToken: verified.sessionToken || persisted.sessionToken,
              user: verified.user,
            };
            savePersistedAuth(mergedSession);
            if (mergedSession.user.role === 'admin') {
              resetInstitutionBrandingToDefault();
            } else if (mergedSession.user.institution) {
              saveBrandingCache(mergedSession.user.institution);
              applyInstitutionBranding(mergedSession.user.institution);
            } else {
              resetInstitutionBrandingToDefault();
            }
            setSession(mergedSession);
            setNeedsAdminSetup(false);
            return;
          } catch (err) {
            const msg = err instanceof Error ? err.message : '';
            clearPersistedAuth();
            setAuthToken(null);
            clearInstitutionBranding();
            if (msg.toLowerCase().includes('another device') || msg.toLowerCase().includes('superseded')) {
              setSessionNotice(SINGLE_DEVICE_LOGOUT_MSG);
            }
          }
        }

        const status = await apiFetch<{ needsAdminSetup: boolean }>('/api/auth/bootstrap-status').catch(
          () => ({ needsAdminSetup: false }),
        );
        setNeedsAdminSetup(status.needsAdminSetup);
      } finally {
        setCheckingBootstrap(false);
      }
    };

    void restoreAndCheck();

    return () => {
      setSessionInvalidatedHandler(null);
      wsClient.disconnect(false);
    };
  }, []);

  // Apply institution white-label branding for Teachers & Students; keep Admin on default theme
  useEffect(() => {
    if (!session) return;

    if (session.user.role === 'admin') {
      resetInstitutionBrandingToDefault();
      return;
    }

    const instBranding = session.user.institution ?? null;
    if (instBranding) {
      const cached = loadBrandingCache();
      if (
        !cached ||
        cached.id !== instBranding.id ||
        cached.branding_updated_at !== instBranding.branding_updated_at
      ) {
        saveBrandingCache(instBranding);
      }
      applyInstitutionBranding(instBranding);
    } else {
      resetInstitutionBrandingToDefault();
    }
  }, [session?.user.id, session?.user.role, session?.user.institution?.id, session?.user.institution?.branding_updated_at]);

  // Background revalidation of institution branding only when branding_updated_at changes
  useEffect(() => {
    if (!session || session.user.role === 'admin' || !session.user.institution_id) return;

    const revalidateBranding = async () => {
      try {
        const currentTs =
          session.user.institution?.branding_updated_at ||
          loadBrandingCache()?.branding_updated_at ||
          '';
        const query = currentTs ? `?since=${encodeURIComponent(currentTs)}` : '';
        const res = await apiFetch<{
          upToDate: boolean;
          institution?: InstitutionBranding | null;
        }>(`/api/institutions/my-branding${query}`);

        if (!res.upToDate && res.institution) {
          saveBrandingCache(res.institution);
          applyInstitutionBranding(res.institution);
          setSession((prev) => {
            if (!prev) return prev;
            const next: AuthSession = {
              ...prev,
              user: {
                ...prev.user,
                institution_name: res.institution!.name,
                institution: res.institution!,
              },
            };
            savePersistedAuth(next);
            return next;
          });
        }
      } catch {
        // Ignore transient network errors during background revalidation
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void revalidateBranding();
      }
    };

    const interval = window.setInterval(() => {
      void revalidateBranding();
    }, 120_000);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [session?.user.id, session?.user.role, session?.user.institution_id, session?.user.institution?.branding_updated_at]);

  useEffect(() => {
    if (!session) return;
    setRuntimeRtcConfig(session.rtcConfig ?? null);
    wsClient.connect(session);
    const unsub = wsClient.subscribe((evt) => {
      if (evt.type === 'session:invalidated') {
        wsClient.disconnect(false);
        setAuthToken(null);
        setRuntimeRtcConfig(null);
        clearPersistedAuth();
        clearActiveRouteState();
        clearInstitutionBranding();
        setSession(null);
        setSessionNotice(
          typeof evt.reason === 'string' && evt.reason.trim()
            ? evt.reason
            : SINGLE_DEVICE_LOGOUT_MSG,
        );
      }
    });
    return () => {
      unsub();
    };
  }, [session]);

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    wsClient.disconnect(true);
    setAuthToken(null);
    setRuntimeRtcConfig(null);
    clearPersistedAuth();
    clearActiveRouteState();
    clearInstitutionBranding();
    setSession(null);
    setSessionNotice(null);
    const status = await apiFetch<{ needsAdminSetup: boolean }>('/api/auth/bootstrap-status').catch(() => ({
      needsAdminSetup: false,
    }));
    setNeedsAdminSetup(status.needsAdminSetup);
  }

  const topProgressBar = globalProgress.active ? (
    <div
      aria-hidden="true"
      className="fixed top-0 left-0 right-0 z-[220] h-[3px] bg-slate-200/60 overflow-hidden pointer-events-none"
    >
      {globalProgress.percent !== null ? (
        <div
          className="h-full bg-[var(--ec-accent)] transition-all duration-150"
          style={{ width: `${Math.min(100, Math.max(4, globalProgress.percent))}%` }}
        />
      ) : (
        <div className="h-full bg-[var(--ec-primary)] ec-top-progress-indeterminate" />
      )}
    </div>
  ) : null;

  if (checkingBootstrap) {
    return (
      <>
        {topProgressBar}
        <div className="ec-default-theme min-h-screen bg-[#F8F9FA] flex items-center justify-center p-6">
          <div className="bg-white border border-slate-200 rounded-xl px-6 py-4 shadow-sm flex items-center gap-3">
            <span className="w-4 h-4 rounded-full border-2 border-[#0D6EFD] border-t-transparent animate-spin" />
            <span className="text-sm font-medium text-slate-600">Restoring Examination Centre session...</span>
          </div>
        </div>
      </>
    );
  }

  if (!session) {
    return (
      <>
        {topProgressBar}
        <LoginView
          needsAdminSetup={needsAdminSetup}
          sessionNotice={sessionNotice}
          onAuthenticated={(newSession) => {
            setSessionNotice(null);
            setNeedsAdminSetup(false);
            savePersistedAuth(newSession);
            wsClient.announceNewSession(newSession);
            if (newSession.user.role === 'admin') {
              resetInstitutionBrandingToDefault();
            } else if (newSession.user.institution) {
              saveBrandingCache(newSession.user.institution);
              applyInstitutionBranding(newSession.user.institution);
            } else {
              resetInstitutionBrandingToDefault();
            }
            setSession(newSession);
          }}
        />
      </>
    );
  }

  if (session.user.role === 'admin' || session.user.role === 'institution_admin') {
    return (
      <>
        {topProgressBar}
        <AdminDashboard
          currentUser={session.user}
          backendMode={session.backendMode}
          driveMode={session.driveMode}
          onLogout={handleLogout}
        />
      </>
    );
  }

  if (session.user.role === 'teacher') {
    return (
      <>
        {topProgressBar}
        <TeacherDashboard currentUser={session.user} onLogout={handleLogout} />
      </>
    );
  }

  return (
    <>
      {topProgressBar}
      <StudentDashboard currentUser={session.user} onLogout={handleLogout} />
    </>
  );
}
