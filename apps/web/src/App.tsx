import { Suspense, lazy, type ReactNode } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './auth/AuthContext.js';
import type { AuthSession } from './api/client.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { Skeleton } from './components/Primitives.js';

const LoginPage = lazy(() => import('./pages/LoginPage.js'));
const CandidatePage = lazy(() => import('./pages/CandidatePage.js'));
const AdminPage = lazy(() => import('./pages/AdminPage.js'));
const ReviewQueuePage = lazy(() => import('./pages/ReviewQueuePage.js'));
const DepartmentPage = lazy(() => import('./pages/DepartmentPage.js'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, refetchOnWindowFocus: false },
  },
});

function RequireRole({
  role,
  children,
}: {
  role: AuthSession['role'];
  children: ReactNode;
}) {
  const { session } = useAuth();
  if (!session) return <Navigate to="/login" replace />;
  if (session.role !== role) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function Layout({ children }: { children: ReactNode }) {
  const { session, logout } = useAuth();

  return (
    <div style={{ maxWidth: 860, margin: '0 auto', padding: '1rem' }}>
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          borderBottom: '1px solid #e5e7eb',
          paddingBottom: '0.75rem',
          marginBottom: '1rem',
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: '1.4rem' }}>ParikshaHub</h1>
          <small style={{ color: '#6b7280' }}>Saptagiri State Recruitment Board</small>
        </div>
        <nav aria-label="Primary" style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
          {!session && (
            <>
              <Link to="/login?role=CANDIDATE">Candidate</Link>
              <Link to="/login?role=ADMIN">Admin</Link>
              <Link to="/login?role=SCAN_HUB">Review Queue</Link>
              <Link to="/login?role=DEPARTMENT">Department</Link>
            </>
          )}
          {session?.role === 'CANDIDATE' && <Link to="/candidate">Candidate Portal</Link>}
          {session?.role === 'ADMIN' && <Link to="/admin">Admin Console</Link>}
          {session?.role === 'SCAN_HUB' && <Link to="/review-queue">Review Queue</Link>}
          {session?.role === 'DEPARTMENT' && <Link to="/department">Department</Link>}
          {session ? (
            <button type="button" className="btn btn-secondary" onClick={logout}>
              Logout ({session.role})
            </button>
          ) : (
            <Link to="/login">Sign In</Link>
          )}
        </nav>
      </header>
      <main>{children}</main>
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <BrowserRouter>
            <Layout>
              <Suspense fallback={<Skeleton height={120} />}>
                <Routes>
                  <Route path="/login" element={<LoginPage />} />
                  <Route
                    path="/candidate"
                    element={
                      <RequireRole role="CANDIDATE">
                        <CandidatePage />
                      </RequireRole>
                    }
                  />
                  <Route
                    path="/admin"
                    element={
                      <RequireRole role="ADMIN">
                        <AdminPage />
                      </RequireRole>
                    }
                  />
                  <Route
                    path="/review-queue"
                    element={
                      <RequireRole role="SCAN_HUB">
                        <ReviewQueuePage />
                      </RequireRole>
                    }
                  />
                  <Route
                    path="/department"
                    element={
                      <RequireRole role="DEPARTMENT">
                        <DepartmentPage />
                      </RequireRole>
                    }
                  />
                  <Route path="*" element={<Navigate to="/login" replace />} />
                </Routes>
              </Suspense>
            </Layout>
          </BrowserRouter>
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
