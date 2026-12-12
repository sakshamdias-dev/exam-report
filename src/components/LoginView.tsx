import React, { useState } from 'react';
import { ShieldCheck, Lock, UserCheck, AlertCircle, Eye, EyeOff } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api.ts';
import type { AuthSession } from '../types.ts';

interface LoginViewProps {
  needsAdminSetup: boolean;
  sessionNotice: string | null;
  onAuthenticated: (session: AuthSession) => void;
}

export const LoginView: React.FC<LoginViewProps> = ({
  needsAdminSetup,
  sessionNotice,
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<'login' | 'claim'>(needsAdminSetup ? 'claim' : 'login');
  const [identifier, setIdentifier] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const session = await apiFetch<AuthSession>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password }),
      });
      setAuthToken(session.token);
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setLoading(false);
    }
  }

  async function handleClaimAdmin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const session = await apiFetch<AuthSession>('/api/auth/claim-admin', {
        method: 'POST',
        body: JSON.stringify({ fullName, email, password }),
      });
      setAuthToken(session.token);
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create initial Admin');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      style={{ backgroundImage: 'var(--brand-gradient-surface)' }}
      className="ec-default-theme min-h-screen bg-[#F8F9FA] flex flex-col justify-between"
    >
      <header className="w-full bg-white/85 ec-glass-header border-b border-slate-200 px-6 py-4 flex items-center justify-between gap-8">
        <div className="flex items-center gap-3 whitespace-nowrap shrink-0">
          <div
            style={{ backgroundImage: 'var(--brand-gradient-primary)' }}
            className="w-9 h-9 rounded-lg text-white flex items-center justify-center shadow-sm"
          >
            <ShieldCheck className="w-5 h-5" />
          </div>
          <span className="font-display font-bold text-lg tracking-tight text-[#0A3D62]">
            Examination Centre
          </span>
        </div>
        <span className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
          Institutional Assessment Portal
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md bg-white/95 border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-md ec-modal-pop">
          {sessionNotice && (
            <div className="mb-5 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[#FD7E14]" />
              <span>{sessionNotice}</span>
            </div>
          )}

          {mode === 'claim' ? (
            <div>
              <div className="mb-6">
                <p className="text-xs font-semibold text-[#FD7E14] mb-1">First-Run Setup</p>
                <h1 className="text-2xl font-bold text-[#0A3D62] tracking-tight">
                  Claim Administrator Access
                </h1>
                <p className="text-sm text-slate-600 mt-1.5">
                  Create the primary institutional administrator account. Public sign-up is disabled once claimed.
                </p>
              </div>

              {error && (
                <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                  {error}
                </div>
              )}

              <form onSubmit={handleClaimAdmin} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Administrator Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Dr. A. Sharma"
                    className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-[#0D6EFD] focus:outline-none focus:ring-2 focus:ring-[#0D6EFD]/20"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Administrator Email
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@institution.edu"
                    className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-[#0D6EFD] focus:outline-none focus:ring-2 focus:ring-[#0D6EFD]/20"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Password (minimum 8 characters)
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Create a strong password"
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3.5 py-2 pr-11 text-sm focus:border-[#0D6EFD] focus:outline-none focus:ring-2 focus:ring-[#0D6EFD]/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-slate-500 hover:text-slate-800"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[44px] rounded-lg ec-btn-gradient-primary ec-btn-tactile font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <UserCheck className="w-4 h-4" />
                  <span>{loading ? 'Provisioning Admin...' : 'Initialize Admin Account'}</span>
                </button>
              </form>

              <div className="mt-5 pt-4 border-t border-slate-200 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setMode('login');
                  }}
                  className="text-xs font-medium text-[#0D6EFD] hover:underline"
                >
                  Already have credentials? Sign in instead
                </button>
              </div>
            </div>
          ) : (
            <div>
              <div className="mb-6">
                <p className="text-xs font-semibold text-[#0D6EFD] mb-1">Authorized Access Only</p>
                <h1 className="text-2xl font-bold text-[#0A3D62] tracking-tight">
                  Sign in to Examination Centre
                </h1>
                <p className="text-sm text-slate-600 mt-1.5">
                  Use the credentials issued by your institution administrator. Only one active device session is allowed per account.
                </p>
              </div>

              {error && (
                <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                  {error}
                </div>
              )}

              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Email or Candidate / Staff ID
                  </label>
                  <input
                    type="text"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="e.g. student@school.edu or CAND-1042"
                    className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:border-[#0D6EFD] focus:outline-none focus:ring-2 focus:ring-[#0D6EFD]/20"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full min-h-[44px] rounded-lg border border-slate-300 px-3.5 py-2 pr-11 text-sm focus:border-[#0D6EFD] focus:outline-none focus:ring-2 focus:ring-[#0D6EFD]/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-slate-500 hover:text-slate-800"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[44px] rounded-lg ec-btn-gradient-primary ec-btn-tactile font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <Lock className="w-4 h-4" />
                  <span>{loading ? 'Signing in...' : 'Sign In'}</span>
                </button>
              </form>

              {needsAdminSetup && (
                <div className="mt-5 pt-4 border-t border-slate-200 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setMode('claim');
                    }}
                    className="text-xs font-medium text-[#FD7E14] hover:underline"
                  >
                    First-time setup? Claim Administrator Account
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      <footer className="py-4 px-6 text-center text-xs text-slate-500 border-t border-slate-200 bg-white">
        Examination Centre · Proctored Assessment &amp; Evaluation Platform
      </footer>
    </div>
  );
};
