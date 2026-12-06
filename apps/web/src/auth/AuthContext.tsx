import { createContext, useContext, useState, type ReactNode } from 'react';
import { setApiAuthSession, type AuthSession } from '../api/client.js';

interface AuthContextValue {
  session: AuthSession | null;
  login: (role: AuthSession['role'], userId?: string) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const DEFAULT_IDS: Record<AuthSession['role'], string> = {
  CANDIDATE: '11111111-1111-4111-8111-111111111111',
  ADMIN: 'admin-demo-1',
  SCAN_HUB: 'hub-demo-1',
  DEPARTMENT: 'DEPT-REVENUE',
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);

  const login = (role: AuthSession['role'], userId?: string) => {
    const next: AuthSession = {
      role,
      userId: userId?.trim() || DEFAULT_IDS[role],
      token: `demo-token-${role.toLowerCase()}`,
    };
    setApiAuthSession(next);
    setSession(next);
  };

  const logout = () => {
    setApiAuthSession(null);
    setSession(null);
  };

  return <AuthContext.Provider value={{ session, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
