import React, { useEffect, useRef, useState } from 'react';
import { ShieldCheck, UserCheck, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { ShippingAddress, UserProfile } from '../types/app';

interface AuthModalProps {
  isOpen: boolean;
  initialTab?: 'auth' | 'kyc';
  onClose: () => void;
  devMode: boolean;
  user: UserProfile | null;
  onAuthenticated: (user: UserProfile) => void;
  onUserUpdated: (user: UserProfile) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  initialTab = 'auth',
  onClose,
  devMode,
  user,
  onAuthenticated,
  onUserUpdated,
}) => {
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    closeButtonRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // KYC & Shipping Address form
  const [docType, setDocType] = useState('US Driver License');
  const [docLast4, setDocLast4] = useState('');
  const [address, setAddress] = useState<ShippingAddress>(
    user?.shippingAddress || {
      fullName: user?.displayName || '',
      line1: '',
      line2: '',
      city: '',
      state: '',
      postalCode: '',
      country: 'US',
    }
  );

  if (!isOpen) return null;

  const showKyc = Boolean(user && initialTab === 'kyc');

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const res = await apiRequest<{ user: UserProfile }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ email, password, displayName }),
      });
      if (res.user.role !== 'collector') {
        throw new Error('This account is a merchant account. Please sign in to Merchant Studio.');
      }
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleDemoCollector = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ user: UserProfile }>(
        '/api/auth/demo-collector',
        { method: 'POST' }
      );
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleKycSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ user: UserProfile }>('/api/kyc/submit', {
        method: 'POST',
        body: JSON.stringify({
          documentType: docType,
          documentLast4: docLast4,
          shippingAddress: address,
        }),
      });
      onUserUpdated(res.user);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-md bg-[#111622] border border-slate-800 rounded-xl shadow-2xl overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            {showKyc ? (
              <UserCheck className="w-4 h-4 text-emerald-400" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-rose-400" />
            )}
            <h3 id="auth-modal-title" className="font-display font-semibold text-base text-slate-100">
              {showKyc
                ? 'Identity & Shipping Verification'
                : mode === 'login'
                  ? 'Sign In to GrailRip'
                  : 'Create Collector Account'}
            </h3>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-100 rounded-lg transition-colors"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6">
          {!showKyc ? (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0E14] border border-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className={`py-2 text-xs font-medium rounded-md transition-colors ${
                    mode === 'login'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setError(null);
                  }}
                  className={`py-2 text-xs font-medium rounded-md transition-colors ${
                    mode === 'register'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Create Account
                </button>
              </div>

              <form onSubmit={handleAuthSubmit} className="space-y-3.5">
                {mode === 'register' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Display Name
                    </label>
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Collector name"
                      className="w-full px-3.5 py-2.5 bg-[#0B0E14] border border-slate-800 focus:border-rose-500 rounded-lg text-sm text-slate-100 outline-none"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full px-3.5 py-2.5 bg-[#0B0E14] border border-slate-800 focus:border-rose-500 rounded-lg text-sm text-slate-100 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full px-3.5 py-2.5 bg-[#0B0E14] border border-slate-800 focus:border-rose-500 rounded-lg text-sm text-slate-100 outline-none"
                  />
                </div>

                {error && (
                  <div role="alert" className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/70 text-xs text-rose-200">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-sm font-medium transition-colors"
                >
                  {loading
                    ? 'Please wait...'
                    : mode === 'login'
                      ? 'Sign In'
                      : 'Create Account'}
                </button>
              </form>

              {devMode && (
                <div className="pt-4 border-t border-slate-800 space-y-2">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleDemoCollector}
                    className="w-full py-2.5 px-4 rounded-lg border border-slate-700 hover:border-slate-600 bg-[#0B0E14] text-slate-200 text-xs font-medium transition-colors"
                  >
                    DEV: Use Verified Collector Account ($15.00 Demo Balance)
                  </button>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleKycSubmit} className="space-y-3.5">
              <p className="text-xs text-slate-400 leading-relaxed">
                Complete verification to unlock $5.00+ Stripe withdrawals and insured physical
                TCGplayer card shipping.
              </p>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    ID Document
                  </label>
                  <select
                    value={docType}
                    onChange={(e) => setDocType(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0B0E14] border border-slate-800 rounded-lg text-xs text-slate-100 outline-none"
                  >
                    <option value="US Driver License">Driver License</option>
                    <option value="Passport">Passport</option>
                    <option value="National ID">National ID</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Last 4 Digits
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={4}
                    pattern="\d{4}"
                    value={docLast4}
                    onChange={(e) => setDocLast4(e.target.value.replace(/\D/g, ''))}
                    placeholder="4829"
                    className="w-full px-3 py-2 bg-[#0B0E14] border border-slate-800 rounded-lg text-xs font-mono text-slate-100 outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Recipient Full Name
                </label>
                <input
                  type="text"
                  required
                  value={address.fullName}
                  onChange={(e) => setAddress({ ...address, fullName: e.target.value })}
                  className="w-full px-3 py-2 bg-[#0B0E14] border border-slate-800 rounded-lg text-xs text-slate-100 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Street Address
                </label>
                <input
                  type="text"
                  required
                  value={address.line1}
                  onChange={(e) => setAddress({ ...address, line1: e.target.value })}
                  placeholder="101 Pallet Town Way"
                  className="w-full px-3 py-2 bg-[#0B0E14] border border-slate-800 rounded-lg text-xs text-slate-100 outline-none"
                />
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">City</label>
                  <input
                    type="text"
                    required
                    value={address.city}
                    onChange={(e) => setAddress({ ...address, city: e.target.value })}
                    className="w-full px-3 py-2 bg-[#0B0E14] border border-slate-800 rounded-lg text-xs text-slate-100 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">State</label>
                  <input
                    type="text"
                    required
                    value={address.state}
                    onChange={(e) => setAddress({ ...address, state: e.target.value })}
                    placeholder="TX"
                    className="w-full px-3 py-2 bg-[#0B0E14] border border-slate-800 rounded-lg text-xs text-slate-100 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">ZIP</label>
                  <input
                    type="text"
                    required
                    value={address.postalCode}
                    onChange={(e) => setAddress({ ...address, postalCode: e.target.value })}
                    placeholder="78701"
                    className="w-full px-3 py-2 bg-[#0B0E14] border border-slate-800 rounded-lg text-xs font-mono text-slate-100 outline-none"
                  />
                </div>
              </div>

              {error && (
                <div role="alert" className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/70 text-xs text-rose-200">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium transition-colors"
              >
                {loading ? 'Submitting...' : 'Submit Verification'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
