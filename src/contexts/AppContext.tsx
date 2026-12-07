import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  Announcement,
  AppLog,
  AppSettings,
  AuthStatusResponse,
  AuthUser,
  BannedIp,
  ClientPortalPayload,
  LiveSession,
  NodeGroup,
  Server,
  SystemOverview,
  VpnUser,
} from '../types';
import { apiRequest, setAuthToken, setUnauthorizedHandler } from '../lib/api';

const DEFAULT_SETTINGS: AppSettings = {
  panelName: 'Nexus Connect',
  panelSubtitle: 'Ubuntu SSH Tunnel & Node Control Plane',
  panelNameFa: 'نکسوس کانکت',
  panelSubtitleFa: 'پنل مدیریت متمرکز سرورها و تونل‌های SSH',
  primaryColor: '#10b981',
  defaultLanguage: 'fa',
  securityAntiBruteforce: true,
  securityDisableRootPassword: false,
  securityEnforceNoLoginShell: true,
  defaultMaxConnections: 2,
  sshBanner: 'Authorized SSH tunnel connections only.',
};

interface AppContextType {
  authStatus: AuthStatusResponse | null;
  authLoading: boolean;
  dataLoading: boolean;
  currentUser: AuthUser | null;
  clientPortal: ClientPortalPayload | null;
  settings: AppSettings;
  overview: SystemOverview | null;
  servers: Server[];
  groups: NodeGroup[];
  users: VpnUser[];
  sessions: LiveSession[];
  logs: AppLog[];
  announcements: Announcement[];
  bannedIps: BannedIp[];

  refreshStatus: () => Promise<void>;
  refreshAllAdminData: () => Promise<void>;
  refreshClientPortal: () => Promise<void>;

  bootstrapAdmin: (username: string, password: string) => Promise<void>;
  login: (username: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;

  createUser: (payload: Record<string, unknown>) => Promise<any>;
  bulkCreateUsers: (payload: Record<string, unknown>) => Promise<{ count: number; users: VpnUser[] }>;
  updateUser: (id: number, payload: Record<string, unknown>) => Promise<void>;
  toggleUser: (id: number) => Promise<void>;
  resetUserUsage: (id: number) => Promise<void>;
  extendUser: (id: number, days: number) => Promise<void>;
  deleteUser: (id: number) => Promise<void>;

  createServer: (payload: Record<string, unknown>) => Promise<void>;
  updateServer: (id: number, payload: Record<string, unknown>) => Promise<void>;
  deleteServer: (id: number) => Promise<void>;
  probeServer: (id: number) => Promise<void>;
  manageProtocol: (
    serverId: number,
    protocol: string,
    action: string,
    port?: number
  ) => Promise<{ success: boolean; sandbox: boolean; output: string }>;
  syncServerUsers: (serverId: number) => Promise<{ synced: number; failed: number }>;

  createGroup: (payload: { name: string; description: string; serverIds: number[] }) => Promise<void>;
  updateGroup: (id: number, payload: { name: string; description: string; serverIds: number[] }) => Promise<void>;
  deleteGroup: (id: number) => Promise<void>;

  refreshSessions: () => Promise<void>;
  disconnectSession: (sessionId: string) => Promise<void>;

  clearLogs: () => Promise<void>;
  updateSettings: (payload: Partial<AppSettings>) => Promise<void>;
  createAnnouncement: (payload: { title: string; message: string; type: string; groupId: string }) => Promise<void>;
  deleteAnnouncement: (id: number) => Promise<void>;

  blockIp: (serverId: number, ip: string, reason?: string) => Promise<void>;
  unbanIp: (banId: number) => Promise<void>;
  applySecurityPolicy: (antiBruteforce: boolean, disableRootPassword: boolean) => Promise<void>;
  changeAdminPassword: (currentPassword: string, newPassword: string) => Promise<void>;
  exportBackup: () => Promise<any>;
  restoreBackup: (backupJson: unknown) => Promise<void>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const ACCENT_PALETTES: Record<string, Record<string, string>> = {
  '#10b981': {},
  '#3b82f6': {
    '--primary-50': '#eff6ff',
    '--primary-100': '#dbeafe',
    '--primary-200': '#bfdbfe',
    '--primary-300': '#93c5fd',
    '--primary-400': '#60a5fa',
    '--primary-500': '#3b82f6',
    '--primary-600': '#2563eb',
    '--primary-700': '#1d4ed8',
    '--primary-800': '#1e40af',
    '--primary-900': '#1e3a8a',
    '--primary-950': '#172554',
  },
  '#8b5cf6': {
    '--primary-50': '#f5f3ff',
    '--primary-100': '#ede9fe',
    '--primary-200': '#ddd6fe',
    '--primary-300': '#c4b5fd',
    '--primary-400': '#a78bfa',
    '--primary-500': '#8b5cf6',
    '--primary-600': '#7c3aed',
    '--primary-700': '#6d28d9',
    '--primary-800': '#5b21b6',
    '--primary-900': '#4c1d95',
    '--primary-950': '#2e1065',
  },
  '#f43f5e': {
    '--primary-50': '#fff1f2',
    '--primary-100': '#ffe4e6',
    '--primary-200': '#fecdd3',
    '--primary-300': '#fda4af',
    '--primary-400': '#fb7185',
    '--primary-500': '#f43f5e',
    '--primary-600': '#e11d48',
    '--primary-700': '#be123c',
    '--primary-800': '#9f1239',
    '--primary-900': '#881337',
    '--primary-950': '#4c0519',
  },
  '#f59e0b': {
    '--primary-50': '#fffbeb',
    '--primary-100': '#fef3c7',
    '--primary-200': '#fde68a',
    '--primary-300': '#fcd34d',
    '--primary-400': '#fbbf24',
    '--primary-500': '#f59e0b',
    '--primary-600': '#d97706',
    '--primary-700': '#b45309',
    '--primary-800': '#92400e',
    '--primary-900': '#78350f',
    '--primary-950': '#451a03',
  },
};

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [dataLoading, setDataLoading] = useState(false);

  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [clientPortal, setClientPortal] = useState<ClientPortalPayload | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [overview, setOverview] = useState<SystemOverview | null>(null);
  const [servers, setServers] = useState<Server[]>([]);
  const [groups, setGroups] = useState<NodeGroup[]>([]);
  const [users, setUsers] = useState<VpnUser[]>([]);
  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [logs, setLogs] = useState<AppLog[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [bannedIps, setBannedIps] = useState<BannedIp[]>([]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setCurrentUser(null);
      setClientPortal(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // Sync dynamic primary accent color variables cleanly
  useEffect(() => {
    const root = document.documentElement;
    const keys = [
      '--primary-50', '--primary-100', '--primary-200', '--primary-300',
      '--primary-400', '--primary-500', '--primary-600', '--primary-700',
      '--primary-800', '--primary-900', '--primary-950',
    ];
    for (const k of keys) root.style.removeProperty(k);
    const palette = ACCENT_PALETTES[settings.primaryColor || '#10b981'];
    if (palette) {
      for (const [k, v] of Object.entries(palette)) {
        root.style.setProperty(k, v);
      }
    }
  }, [settings.primaryColor]);

  const refreshStatus = useCallback(async () => {
    try {
      const status = await apiRequest<AuthStatusResponse>('/api/auth/status', { skipAuth: true });
      setAuthStatus(status);
      if (status.branding) {
        setSettings(prev => ({ ...prev, ...status.branding }));
      }
    } catch (err) {
      console.error('[Auth Status Error]', err);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const refreshAllAdminData = useCallback(async () => {
    setDataLoading(true);
    try {
      const [ov, srvs, grps, usrs, sess, lgs, stg, anns, bans] = await Promise.all([
        apiRequest<SystemOverview>('/api/system/overview'),
        apiRequest<Server[]>('/api/servers'),
        apiRequest<NodeGroup[]>('/api/groups'),
        apiRequest<VpnUser[]>('/api/users'),
        apiRequest<LiveSession[]>('/api/sessions?refresh=false'),
        apiRequest<AppLog[]>('/api/system/logs'),
        apiRequest<AppSettings>('/api/system/settings'),
        apiRequest<Announcement[]>('/api/system/announcements'),
        apiRequest<BannedIp[]>('/api/system/security/bans'),
      ]);
      setOverview(ov);
      setServers(srvs);
      setGroups(grps);
      setUsers(usrs);
      setSessions(sess);
      setLogs(lgs);
      setSettings(stg);
      setAnnouncements(anns);
      setBannedIps(bans);
    } finally {
      setDataLoading(false);
    }
  }, []);

  const refreshClientPortal = useCallback(async () => {
    setDataLoading(true);
    try {
      const payload = await apiRequest<ClientPortalPayload>('/api/auth/me');
      setClientPortal(payload);
    } finally {
      setDataLoading(false);
    }
  }, []);

  const bootstrapAdmin = async (username: string, password: string) => {
    const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/bootstrap', {
      method: 'POST',
      body: { username, password },
      skipAuth: true,
    });
    setAuthToken(res.token);
    setCurrentUser(res.user);
    await refreshStatus();
    await refreshAllAdminData();
  };

  const login = async (username: string, password: string): Promise<AuthUser> => {
    const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: { username, password },
      skipAuth: true,
    });
    setAuthToken(res.token);
    setCurrentUser(res.user);
    if (res.user.role === 'admin') {
      await refreshAllAdminData();
    } else {
      await refreshClientPortal();
    }
    return res.user;
  };

  const logout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout network errors
    }
    setAuthToken(null);
    setCurrentUser(null);
    setClientPortal(null);
  };

  const createUser = async (payload: Record<string, unknown>) => {
    const res = await apiRequest('/api/users', { method: 'POST', body: payload });
    await refreshAllAdminData();
    return res;
  };

  const bulkCreateUsers = async (payload: Record<string, unknown>) => {
    const res = await apiRequest<{ count: number; users: VpnUser[] }>('/api/users/bulk', {
      method: 'POST',
      body: payload,
    });
    await refreshAllAdminData();
    return res;
  };

  const updateUser = async (id: number, payload: Record<string, unknown>) => {
    await apiRequest(`/api/users/${id}`, { method: 'PUT', body: payload });
    await refreshAllAdminData();
  };

  const toggleUser = async (id: number) => {
    await apiRequest(`/api/users/${id}/toggle`, { method: 'POST' });
    await refreshAllAdminData();
  };

  const resetUserUsage = async (id: number) => {
    await apiRequest(`/api/users/${id}/reset-usage`, { method: 'POST' });
    await refreshAllAdminData();
  };

  const extendUser = async (id: number, days: number) => {
    await apiRequest(`/api/users/${id}/extend`, { method: 'POST', body: { days } });
    await refreshAllAdminData();
  };

  const deleteUser = async (id: number) => {
    await apiRequest(`/api/users/${id}`, { method: 'DELETE' });
    await refreshAllAdminData();
  };

  const createServer = async (payload: Record<string, unknown>) => {
    await apiRequest('/api/servers', { method: 'POST', body: payload });
    await refreshAllAdminData();
  };

  const updateServer = async (id: number, payload: Record<string, unknown>) => {
    await apiRequest(`/api/servers/${id}`, { method: 'PUT', body: payload });
    await refreshAllAdminData();
  };

  const deleteServer = async (id: number) => {
    await apiRequest(`/api/servers/${id}`, { method: 'DELETE' });
    await refreshAllAdminData();
  };

  const probeServer = async (id: number) => {
    await apiRequest(`/api/servers/${id}/probe`, { method: 'POST' });
    await refreshAllAdminData();
  };

  const manageProtocol = async (serverId: number, protocol: string, action: string, port?: number) => {
    const res = await apiRequest<{ success: boolean; sandbox: boolean; output: string }>(
      `/api/servers/${serverId}/protocols`,
      { method: 'POST', body: { protocol, action, port } }
    );
    await refreshAllAdminData();
    return res;
  };

  const syncServerUsers = async (serverId: number) => {
    const res = await apiRequest<{ synced: number; failed: number }>(`/api/servers/${serverId}/sync-users`, {
      method: 'POST',
    });
    await refreshAllAdminData();
    return res;
  };

  const createGroup = async (payload: { name: string; description: string; serverIds: number[] }) => {
    await apiRequest('/api/groups', { method: 'POST', body: payload });
    await refreshAllAdminData();
  };

  const updateGroup = async (id: number, payload: { name: string; description: string; serverIds: number[] }) => {
    await apiRequest(`/api/groups/${id}`, { method: 'PUT', body: payload });
    await refreshAllAdminData();
  };

  const deleteGroup = async (id: number) => {
    await apiRequest(`/api/groups/${id}`, { method: 'DELETE' });
    await refreshAllAdminData();
  };

  const refreshSessions = async () => {
    const list = await apiRequest<LiveSession[]>('/api/sessions?refresh=true');
    setSessions(list);
  };

  const disconnectSession = async (sessionId: string) => {
    await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/kill`, { method: 'POST' });
    await refreshAllAdminData();
  };

  const clearLogs = async () => {
    await apiRequest('/api/system/logs', { method: 'DELETE' });
    await refreshAllAdminData();
  };

  const updateSettings = async (payload: Partial<AppSettings>) => {
    await apiRequest('/api/system/settings', { method: 'PUT', body: payload });
    setSettings(prev => ({ ...prev, ...payload }));
    await refreshStatus();
  };

  const createAnnouncement = async (payload: { title: string; message: string; type: string; groupId: string }) => {
    await apiRequest('/api/system/announcements', { method: 'POST', body: payload });
    await refreshAllAdminData();
  };

  const deleteAnnouncement = async (id: number) => {
    await apiRequest(`/api/system/announcements/${id}`, { method: 'DELETE' });
    await refreshAllAdminData();
  };

  const blockIp = async (serverId: number, ip: string, reason?: string) => {
    await apiRequest('/api/system/security/bans', { method: 'POST', body: { serverId, ip, reason } });
    await refreshAllAdminData();
  };

  const unbanIp = async (banId: number) => {
    await apiRequest(`/api/system/security/bans/${banId}`, { method: 'DELETE' });
    await refreshAllAdminData();
  };

  const applySecurityPolicy = async (antiBruteforce: boolean, disableRootPassword: boolean) => {
    await apiRequest('/api/system/security/apply', {
      method: 'POST',
      body: { antiBruteforce, disableRootPassword },
    });
    await refreshAllAdminData();
  };

  const changeAdminPassword = async (currentPassword: string, newPassword: string) => {
    await apiRequest('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword, newPassword },
    });
  };

  const exportBackup = async () => {
    return apiRequest('/api/system/backup/export');
  };

  const restoreBackup = async (backupJson: unknown) => {
    await apiRequest('/api/system/backup/restore', { method: 'POST', body: backupJson });
    await refreshAllAdminData();
  };

  return (
    <AppContext.Provider
      value={{
        authStatus,
        authLoading,
        dataLoading,
        currentUser,
        clientPortal,
        settings,
        overview,
        servers,
        groups,
        users,
        sessions,
        logs,
        announcements,
        bannedIps,
        refreshStatus,
        refreshAllAdminData,
        refreshClientPortal,
        bootstrapAdmin,
        login,
        logout,
        createUser,
        bulkCreateUsers,
        updateUser,
        toggleUser,
        resetUserUsage,
        extendUser,
        deleteUser,
        createServer,
        updateServer,
        deleteServer,
        probeServer,
        manageProtocol,
        syncServerUsers,
        createGroup,
        updateGroup,
        deleteGroup,
        refreshSessions,
        disconnectSession,
        clearLogs,
        updateSettings,
        createAnnouncement,
        deleteAnnouncement,
        blockIp,
        unbanIp,
        applySecurityPolicy,
        changeAdminPassword,
        exportBackup,
        restoreBackup,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
