import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { LanguageProvider } from './contexts/LanguageContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { ToastProvider } from './contexts/ToastContext';
import { AppProvider, useApp } from './contexts/AppContext';
import { Login } from './pages/Login';
import { AdminLayout } from './components/layout/AdminLayout';
import { ClientLayout } from './components/layout/ClientLayout';

import { AdminDashboard } from './pages/admin/Dashboard';
import { AdminMonitoring } from './pages/admin/Monitoring';
import { AdminServers } from './pages/admin/Servers';
import { AdminGroups } from './pages/admin/Groups';
import { AdminClients } from './pages/admin/Clients';
import { AdminSessions } from './pages/admin/Sessions';
import { AdminLogs } from './pages/admin/Logs';
import { AdminSettings } from './pages/admin/Settings';
import { ClientDashboard } from './pages/client/Dashboard';
import { PublicSub } from './pages/PublicSub';

function ProtectedRoute({ children, role }: { children: React.ReactNode; role: 'admin' | 'client' }) {
  const { currentUser, authLoading } = useApp();

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <div className="w-6 h-6 rounded-full border-2 border-emerald-600 border-t-transparent animate-spin" />
      </div>
    );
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
            </BrowserRouter>
          </LanguageProvider>
        </AppProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
