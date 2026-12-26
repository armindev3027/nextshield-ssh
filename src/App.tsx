import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { LanguageProvider } from './contexts/LanguageContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { ToastProvider } from './contexts/ToastContext';
import { AppProvider, useApp } from './contexts/AppContext';
import { Login } from './pages/Login';
import { AdminLayout } from './components/layout/AdminLayout';
import { ClientLayout } from './components/layout/ClientLayout';

const AdminDashboard = lazy(() =>
  import('./pages/admin/Dashboard').then(m => ({ default: m.AdminDashboard }))
);
const AdminMonitoring = lazy(() =>
  import('./pages/admin/Monitoring').then(m => ({ default: m.AdminMonitoring }))
);
const AdminServers = lazy(() =>
  import('./pages/admin/Servers').then(m => ({ default: m.AdminServers }))
);
const AdminGroups = lazy(() =>
  import('./pages/admin/Groups').then(m => ({ default: m.AdminGroups }))
);
const AdminPlans = lazy(() =>
  import('./pages/admin/Plans').then(m => ({ default: m.AdminPlans }))
);
const AdminClients = lazy(() =>
  import('./pages/admin/Clients').then(m => ({ default: m.AdminClients }))
);
const AdminSessions = lazy(() =>
  import('./pages/admin/Sessions').then(m => ({ default: m.AdminSessions }))
);
const AdminLogs = lazy(() =>
  import('./pages/admin/Logs').then(m => ({ default: m.AdminLogs }))
);
const AdminSettings = lazy(() =>
  import('./pages/admin/Settings').then(m => ({ default: m.AdminSettings }))
);
const ClientDashboard = lazy(() =>
  import('./pages/client/Dashboard').then(m => ({ default: m.ClientDashboard }))
);
const PublicSub = lazy(() =>
  import('./pages/PublicSub').then(m => ({ default: m.PublicSub }))
);

function RouteFallback() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950">
      <div className="w-6 h-6 rounded-full border-2 border-emerald-600 border-t-transparent animate-spin" />
    </div>
  );
}

function ProtectedRoute({ children, role }: { children: React.ReactNode; role: 'admin' | 'client' }) {
  const { currentUser, authLoading } = useApp();

  if (authLoading) {
    return <RouteFallback />;
  }

  if (!currentUser) return <Navigate to="/" replace />;
  if (currentUser.role !== role) {
    return <Navigate to={currentUser.role === 'admin' ? '/admin' : '/client'} replace />;
  }

  return <>{children}</>;
}

export default function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AppProvider>
          <LanguageProvider>
            <BrowserRouter>
              <Suspense fallback={<RouteFallback />}>
                <Routes>
                <Route path="/" element={<Login />} />
                <Route path="/sub/:token" element={<PublicSub />} />

                <Route
                  path="/admin"
                  element={
                    <ProtectedRoute role="admin">
                      <AdminLayout>
                        <AdminDashboard />
                      </AdminLayout>
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/clients"
                  element={
                    <ProtectedRoute role="admin">
                      <AdminLayout>
                        <AdminClients />
                      </AdminLayout>
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/plans"
                  element={
                    <ProtectedRoute role="admin">
                      <AdminLayout>
                        <AdminPlans />
                      </AdminLayout>
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/servers"
                  element={
                    <ProtectedRoute role="admin">
                      <AdminLayout>
                        <AdminServers />
                      </AdminLayout>
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/groups"
                  element={
                    <ProtectedRoute role="admin">
                      <AdminLayout>
                        <AdminGroups />
                      </AdminLayout>
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/sessions"
                  element={
                    <ProtectedRoute role="admin">
                      <AdminLayout>
                        <AdminSessions />
                      </AdminLayout>
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/monitoring"
                  element={
                    <ProtectedRoute role="admin">
                      <AdminLayout>
                        <AdminMonitoring />
                      </AdminLayout>
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/logs"
                  element={
                    <ProtectedRoute role="admin">
                      <AdminLayout>
                        <AdminLogs />
                      </AdminLayout>
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin/settings"
                  element={
                    <ProtectedRoute role="admin">
                      <AdminLayout>
                        <AdminSettings />
                      </AdminLayout>
                    </ProtectedRoute>
                  }
                />

                <Route
                  path="/client"
                  element={
                    <ProtectedRoute role="client">
                      <ClientLayout>
                        <ClientDashboard />
                      </ClientLayout>
                    </ProtectedRoute>
                  }
                />

                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
              </Suspense>
            </BrowserRouter>
          </LanguageProvider>
        </AppProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
