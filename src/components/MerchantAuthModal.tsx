import React, { useState } from 'react';
import { Store, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { UserProfile } from '../types/app';

interface MerchantAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAuthenticated: (token: string, user: UserProfile) => void;
}

export const MerchantAuthModal: React.FC<MerchantAuthModalProps> = ({
  isOpen,
  onClose,
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('register');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/merchant-register';
      const body =
        mode === 'login'
          ? { email, password }
          : { displayName: displayName || email.split('@')[0], email, password };
      const res = await apiRequest<{ token: string; user: UserProfile }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (mode === 'login' && res.user.role === 'collector') {
        throw new Error(
          'This email belongs to a collector account. Create a merchant account to launch a store.'
        );
      }
      onAuthenticated(res.token, res.user);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleDemoMerchant = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ token: string; user: UserProfile }>(
        '/api/auth/demo-merchant',
        { method: 'POST' }
      );
      onAuthenticated(res.token, res.user);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-md bg-[#111622] border border-slate-800 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <Store className="w-4 h-4 text-rose-400" />
            <h3 className="font-display font-semibold text-base text-slate-100">
              Merchant Studio Access
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-slate-400 hover:text-slate-100 rounded-lg transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="flex items-center gap-1 p-1 bg-[#090C12] rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors ${
                mode === 'register'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors ${
                mode === 'login'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Sign In
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Operator Name</label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 text-sm text-slate-100 outline-none"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">Work Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@yourbrand.com"
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 text-sm text-slate-100 outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 text-sm text-slate-100 outline-none"
              />
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/70 text-xs text-rose-200">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-sm font-semibold transition-colors"
            >
              {loading
                ? 'Please wait...'
                : mode === 'register'
                  ? 'Continue to Store Setup'
                  : 'Sign In to Studio'}
            </button>
          </form>

          <div className="pt-4 border-t border-slate-800 space-y-2.5">
            <button
              type="button"
              disabled={loading}
              onClick={handleDemoMerchant}
              className="w-full py-2.5 px-4 rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 transition-colors"
            >
              Try demo merchant (3 live storefronts)
            </button>
            <p className="text-[11px] text-slate-500 text-center">
              Demo credentials: merchant@grailrip.io · merchant123
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
