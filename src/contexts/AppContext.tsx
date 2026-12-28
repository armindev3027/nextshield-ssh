import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  Announcement,
  AppLog,
  AppSettings,
  AuthStatusResponse,
  AuthUser,
  BannedIp,
  BulkUserActionType,
  ClientPortalPayload,
  LiveSession,
  NodeGroup,
  Server,
  SubscriptionPlan,
  SystemOverview,
  VpnUser,
} from '../types';
import { apiRequest, setAuthToken, setUnauthorizedHandler } from '../lib/api';

const DEFAULT_SETTINGS: AppSettings = {
  panelName: 'NextShield SSH',
  panelSubtitle: 'Ubuntu SSH Tunnel & Node Control Plane',
  panelNameFa: 'نکست‌شیلد SSH',
  panelSubtitleFa: 'پنل مدیریت متمرکز سرورها و تونل‌های SSH',
  primaryColor: '#10b981',
  defaultLanguage: 'fa',
  securityAntiBruteforce: true,
  securityDisableRootPassword: false,
  securityEnforceNoLoginShell: true,
  defaultMaxConnections: 2,
  sshBanner: 'Authorized SSH tunnel connections only.',
  renewalUrl: '',
};

interface CreatedAccount {
  user: VpnUser;
  syncedCount: number;
  queuedCount: number;
}

interface RestoreResult {
  sync?: { complete: boolean; remaining: number };
  warnings?: string[];
}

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
  plans: SubscriptionPlan[];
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
  logoutAllAdminSessions: () => Promise<{ revoked: number }>;

  createUser: (payload: Record<string, unknown>) => Promise<CreatedAccount>;
  bulkCreateUsers: (payload: Record<string, unknown>) => Promise<{ count: number; users: VpnUser[] }>;
  bulkUserAction: (payload: {
    userIds: number[];
    action: BulkUserActionType;
    days?: number;
    groupId?: number | null;
  }) => Promise<{ success: boolean; affected: number }>;
  updateUser: (id: number, payload: Record<string, unknown>) => Promise<void>;
  toggleUser: (id: number) => Promise<void>;
  resetUserUsage: (id: number) => Promise<void>;
  extendUser: (id: number, days: number) => Promise<void>;
  rotateUserSubToken: (id: number) => Promise<VpnUser>;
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

  createPlan: (payload: Record<string, unknown>) => Promise<SubscriptionPlan>;
  updatePlan: (id: number, payload: Record<string, unknown>) => Promise<SubscriptionPlan>;
  deletePlan: (id: number) => Promise<void>;

  toggleMySub: (enabled?: boolean) => Promise<boolean>;
  rotateMySub: () => Promise<string>;
  rotateMyPassword: (newPassword?: string) => Promise<{
    tunnelPassword: string;
    kickedSessions: number;
    syncedNodes: number;
    queuedNodes: number;
  }>;

  refreshSessions: (forceRefresh?: boolean) => Promise<void>;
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
  restoreBackup: (backupJson: unknown) => Promise<RestoreResult>;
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

export function applyPrimaryPalette(primaryColor?: string): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const keys = [
    '--primary-50', '--primary-100', '--primary-200', '--primary-300',
    '--primary-400', '--primary-500', '--primary-600', '--primary-700',
    '--primary-800', '--primary-900', '--primary-950',
  ];
  for (const k of keys) root.style.removeProperty(k);
  const color = (primaryColor || '#10b981').trim();
  const palette = ACCENT_PALETTES[color];
  if (palette) {
    for (const [k, v] of Object.entries(palette)) {
      root.style.setProperty(k, v);
    }
  } else if (/^#[0-9a-fA-F]{6}$/.test(color)) {
    root.style.setProperty('--primary-500', color);
    root.style.setProperty('--primary-600', color);
  }
}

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
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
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
    applyPrimaryPalette(settings.primaryColor);
  }, [settings.primaryColor]);

  const refreshAllAdminData = useCallback(async () => {
    setDataLoading(true);
    try {
      const [ov, srvs, grps, plns, usrs, sess, lgs, stg, anns, bans] = await Promise.all([
        apiRequest<SystemOverview>('/api/system/overview'),
        apiRequest<Server[]>('/api/servers'),
        apiRequest<NodeGroup[]>('/api/groups'),
        apiRequest<SubscriptionPlan[]>('/api/plans'),
        apiRequest<VpnUser[]>('/api/users'),
        apiRequest<LiveSession[]>('/api/sessions'),
        apiRequest<AppLog[]>('/api/system/logs'),
        apiRequest<AppSettings>('/api/system/settings'),
        apiRequest<Announcement[]>('/api/system/announcements'),
        apiRequest<BannedIp[]>('/api/system/security/bans'),
      ]);
      setOverview(ov);
      setServers(srvs);
      setGroups(grps);
      setPlans(plns);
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

  const refreshUsersAndOverview = useCallback(async () => {
    const [ov, usrs, lgs] = await Promise.all([
      apiRequest<SystemOverview>('/api/system/overview'),
      apiRequest<VpnUser[]>('/api/users'),
      apiRequest<AppLog[]>('/api/system/logs'),
    ]);
    setOverview(ov);
    setUsers(usrs);
    setLogs(lgs);
  }, []);

  const refreshServersAndOverview = useCallback(async () => {
    const [ov, srvs, grps, lgs] = await Promise.all([
      apiRequest<SystemOverview>('/api/system/overview'),
      apiRequest<Server[]>('/api/servers'),
      apiRequest<NodeGroup[]>('/api/groups'),
      apiRequest<AppLog[]>('/api/system/logs'),
    ]);
    setOverview(ov);
    setServers(srvs);
    setGroups(grps);
    setLogs(lgs);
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

  // Read the scheduler snapshot only. Never run node probes from an open browser.
  useEffect(() => {
    if (currentUser?.role !== 'client' || !clientPortal) return;
    let stopped = false;
    let inFlight = false;
    const poll = async () => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const data = await apiRequest<Pick<VpnUser, 'id' | 'status' | 'usedBytes' | 'quotaBytes' |
          'expiresAt' | 'firstConnectedAt' | 'activeSessions' | 'connections' | 'sessionsIncomplete' | 'trafficIncomplete'>>('/api/auth/client/activity');
        if (stopped || data?.id !== currentUser.id) return;
        if (data.status !== clientPortal.user.status) {
          await refreshClientPortal();
          return;
        }
        setClientPortal(prev => prev?.user.id === data.id ? { ...prev, user: { ...prev.user, ...data } } : prev);
      } catch {
        if (!stopped) setClientPortal(prev => prev && ({ ...prev, user: {
          ...prev.user, sessionsIncomplete: true, trafficIncomplete: true, connections: [], activeSessions: 0,
        }}));
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(poll, 20_000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [currentUser?.id, currentUser?.role, clientPortal?.user.id, clientPortal?.user.status, refreshClientPortal]);

  const refreshStatus = useCallback(async () => {
    try {
      const status = await apiRequest<AuthStatusResponse>('/api/auth/status', { skipAuth: true });
      setAuthStatus(status);
      if (status.branding) {
        setSettings(prev => ({ ...prev, ...status.branding }));
      }
      const isPublicSubRoute =
        typeof window !== 'undefined' && window.location.pathname.startsWith('/sub/');
      // Silently restore active HttpOnly cookie session across reloads
      if (!status.needsBootstrap && !isPublicSubRoute) {
        try {
          const me = await apiRequest<any>('/api/auth/me', { silent: true });
          if (me?.role === 'admin' && me?.user) {
            setCurrentUser(me.user);
            await refreshAllAdminData();
          } else if (me?.role === 'client' && me?.user) {
            setCurrentUser({
              id: me.user.id,
              username: me.user.username,
              name: me.user.name,
              role: 'client',
            });
            setClientPortal(me);
          }
        } catch {
          // No active session cookie — stay logged out cleanly
        }
      }
    } catch (err) {
      console.error('[Auth Status Error]', err);
    } finally {
      setAuthLoading(false);
    }
  }, [refreshAllAdminData]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const bootstrapAdmin = useCallback(async (username: string, password: string) => {
    const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/bootstrap', {
      method: 'POST',
      body: { username, password },
      skipAuth: true,
    });
    setAuthToken(res.token);
    setCurrentUser(res.user);
    const status = await apiRequest<AuthStatusResponse>('/api/auth/status', { skipAuth: true });
    setAuthStatus(status);
    await refreshAllAdminData();
  }, [refreshAllAdminData]);

  const login = useCallback(async (username: string, password: string): Promise<AuthUser> => {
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
  }, [refreshAllAdminData, refreshClientPortal]);

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout network errors
    }
    setAuthToken(null);
    setCurrentUser(null);
    setClientPortal(null);
  }, []);

  const logoutAllAdminSessions = useCallback(async () => {
    return apiRequest<{ success: boolean; revoked: number }>('/api/auth/logout-all', {
      method: 'POST',
    });
  }, []);

  const createUser = useCallback(async (payload: Record<string, unknown>) => {
    const res = await apiRequest<CreatedAccount>('/api/users', { method: 'POST', body: payload });
    await refreshUsersAndOverview();
    return res;
  }, [refreshUsersAndOverview]);

  const bulkCreateUsers = useCallback(async (payload: Record<string, unknown>) => {
    const res = await apiRequest<{ count: number; users: VpnUser[] }>('/api/users/bulk', {
      method: 'POST',
      body: payload,
    });
    await refreshUsersAndOverview();
    return res;
  }, [refreshUsersAndOverview]);

  const bulkUserAction = useCallback(async (payload: {
    userIds: number[];
    action: BulkUserActionType;
    days?: number;
    groupId?: number | null;
  }) => {
    const res = await apiRequest<{ success: boolean; affected: number }>('/api/users/bulk-action', {
      method: 'POST',
      body: payload,
    });
    await refreshUsersAndOverview();
    return res;
  }, [refreshUsersAndOverview]);

  const updateUser = useCallback(async (id: number, payload: Record<string, unknown>) => {
    await apiRequest(`/api/users/${id}`, { method: 'PUT', body: payload });
    await refreshUsersAndOverview();
  }, [refreshUsersAndOverview]);

  const toggleUser = useCallback(async (id: number) => {
    await apiRequest(`/api/users/${id}/toggle`, { method: 'POST' });
    await refreshUsersAndOverview();
  }, [refreshUsersAndOverview]);

  const resetUserUsage = useCallback(async (id: number) => {
    await apiRequest(`/api/users/${id}/reset-usage`, { method: 'POST' });
    await refreshUsersAndOverview();
  }, [refreshUsersAndOverview]);

  const extendUser = useCallback(async (id: number, days: number) => {
    await apiRequest(`/api/users/${id}/extend`, { method: 'POST', body: { days } });
    await refreshUsersAndOverview();
  }, [refreshUsersAndOverview]);

  const rotateUserSubToken = useCallback(async (id: number) => {
    const res = await apiRequest<{ user: VpnUser }>(`/api/users/${id}/rotate-sub`, {
      method: 'POST',
    });
    setUsers(prev => prev.map(u => (u.id === id ? res.user : u)));
    return res.user;
  }, []);

  const deleteUser = useCallback(async (id: number) => {
    await apiRequest(`/api/users/${id}`, { method: 'DELETE' });
    await refreshUsersAndOverview();
  }, [refreshUsersAndOverview]);

  const createServer = useCallback(async (payload: Record<string, unknown>) => {
    await apiRequest('/api/servers', { method: 'POST', body: payload });
    await refreshServersAndOverview();
  }, [refreshServersAndOverview]);

  const updateServer = useCallback(async (id: number, payload: Record<string, unknown>) => {
    await apiRequest(`/api/servers/${id}`, { method: 'PUT', body: payload });
    await refreshServersAndOverview();
  }, [refreshServersAndOverview]);

  const deleteServer = useCallback(async (id: number) => {
    await apiRequest(`/api/servers/${id}`, { method: 'DELETE' });
    await refreshServersAndOverview();
  }, [refreshServersAndOverview]);

  const probeServer = useCallback(async (id: number) => {
    await apiRequest(`/api/servers/${id}/probe`, { method: 'POST' });
    await refreshServersAndOverview();
  }, [refreshServersAndOverview]);

  const manageProtocol = useCallback(async (serverId: number, protocol: string, action: string, port?: number) => {
    const res = await apiRequest<{ success: boolean; sandbox: boolean; output: string }>(
      `/api/servers/${serverId}/protocols`,
      { method: 'POST', body: { protocol, action, port } }
    );
    await refreshServersAndOverview();
    return res;
  }, [refreshServersAndOverview]);

  const syncServerUsers = useCallback(async (serverId: number) => {
    const res = await apiRequest<{ synced: number; failed: number }>(`/api/servers/${serverId}/sync-users`, {
      method: 'POST',
    });
    await refreshServersAndOverview();
    return res;
  }, [refreshServersAndOverview]);

  const createGroup = useCallback(async (payload: { name: string; description: string; serverIds: number[] }) => {
    await apiRequest('/api/groups', { method: 'POST', body: payload });
    await refreshServersAndOverview();
  }, [refreshServersAndOverview]);

  const updateGroup = useCallback(async (id: number, payload: { name: string; description: string; serverIds: number[] }) => {
    await apiRequest(`/api/groups/${id}`, { method: 'PUT', body: payload });
    await refreshServersAndOverview();
  }, [refreshServersAndOverview]);

  const deleteGroup = useCallback(async (id: number) => {
    await apiRequest(`/api/groups/${id}`, { method: 'DELETE' });
    await refreshAllAdminData();
  }, [refreshAllAdminData]);

  const createPlan = useCallback(async (payload: Record<string, unknown>) => {
    const res = await apiRequest<SubscriptionPlan>('/api/plans', { method: 'POST', body: payload });
    const nextPlans = await apiRequest<SubscriptionPlan[]>('/api/plans');
    setPlans(nextPlans);
    return res;
  }, []);

  const updatePlan = useCallback(async (id: number, payload: Record<string, unknown>) => {
    const res = await apiRequest<SubscriptionPlan>(`/api/plans/${id}`, { method: 'PUT', body: payload });
    const nextPlans = await apiRequest<SubscriptionPlan[]>('/api/plans');
    setPlans(nextPlans);
    return res;
  }, []);

  const deletePlan = useCallback(async (id: number) => {
    await apiRequest(`/api/plans/${id}`, { method: 'DELETE' });
    const nextPlans = await apiRequest<SubscriptionPlan[]>('/api/plans');
    setPlans(nextPlans);
  }, []);

  const toggleMySub = useCallback(
    async (enabled?: boolean) => {
      const res = await apiRequest<{ subEnabled: boolean }>('/api/auth/client/toggle-sub', {
        method: 'POST',
        body: enabled === undefined ? {} : { enabled },
      });
      await refreshClientPortal();
      return res.subEnabled;
    },
    [refreshClientPortal]
  );

  const rotateMySub = useCallback(async () => {
    const res = await apiRequest<{ subToken: string }>('/api/auth/client/rotate-sub', {
      method: 'POST',
    });
    await refreshClientPortal();
    return res.subToken;
  }, [refreshClientPortal]);

  const rotateMyPassword = useCallback(
    async (newPassword?: string) => {
      const res = await apiRequest<{
        tunnelPassword: string;
        kickedSessions: number;
        syncedNodes: number;
        queuedNodes: number;
      }>('/api/auth/client/rotate-password', {
        method: 'POST',
        body: newPassword ? { newPassword } : {},
      });
      await refreshClientPortal();
      return res;
    },
    [refreshClientPortal]
  );

  const refreshSessions = useCallback(async (forceRefresh = true) => {
    const list = forceRefresh
      ? await apiRequest<LiveSession[]>('/api/sessions/refresh', { method: 'POST' })
      : await apiRequest<LiveSession[]>('/api/sessions');
    setSessions(list);
  }, []);

  const disconnectSession = useCallback(async (sessionId: string) => {
    await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/kill`, { method: 'POST' });
    await refreshSessions(false);
  }, [refreshSessions]);

  const clearLogs = useCallback(async () => {
    await apiRequest('/api/system/logs', { method: 'DELETE' });
    const lgs = await apiRequest<AppLog[]>('/api/system/logs');
    setLogs(lgs);
  }, []);

  const updateSettings = useCallback(async (payload: Partial<AppSettings>) => {
    await apiRequest('/api/system/settings', { method: 'PUT', body: payload });
    setSettings(prev => ({ ...prev, ...payload }));
  }, []);

  const createAnnouncement = useCallback(async (payload: { title: string; message: string; type: string; groupId: string }) => {
    await apiRequest('/api/system/announcements', { method: 'POST', body: payload });
    const anns = await apiRequest<Announcement[]>('/api/system/announcements');
    setAnnouncements(anns);
  }, []);

  const deleteAnnouncement = useCallback(async (id: number) => {
    await apiRequest(`/api/system/announcements/${id}`, { method: 'DELETE' });
    const anns = await apiRequest<Announcement[]>('/api/system/announcements');
    setAnnouncements(anns);
  }, []);

  const blockIp = useCallback(async (serverId: number, ip: string, reason?: string) => {
    await apiRequest('/api/system/security/bans', { method: 'POST', body: { serverId, ip, reason } });
    const bans = await apiRequest<BannedIp[]>('/api/system/security/bans');
    setBannedIps(bans);
  }, []);

  const unbanIp = useCallback(async (banId: number) => {
    await apiRequest(`/api/system/security/bans/${banId}`, { method: 'DELETE' });
    const bans = await apiRequest<BannedIp[]>('/api/system/security/bans');
    setBannedIps(bans);
  }, []);

  const applySecurityPolicy = useCallback(async (antiBruteforce: boolean, disableRootPassword: boolean) => {
    await apiRequest('/api/system/security/apply', {
      method: 'POST',
      body: { antiBruteforce, disableRootPassword },
    });
    await refreshAllAdminData();
  }, [refreshAllAdminData]);

  const changeAdminPassword = useCallback(async (currentPassword: string, newPassword: string) => {
    await apiRequest('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword, newPassword },
    });
  }, []);

  const exportBackup = useCallback(async () => {
    return apiRequest('/api/system/backup/export');
  }, []);

  const restoreBackup = useCallback(async (backupJson: unknown) => {
    const result = await apiRequest<RestoreResult>('/api/system/backup/restore', { method: 'POST', body: backupJson });
    await refreshAllAdminData();
    return result;
  }, [refreshAllAdminData]);

  const value = useMemo<AppContextType>(
    () => ({
      authStatus,
      authLoading,
      dataLoading,
      currentUser,
      clientPortal,
      settings,
      overview,
      servers,
      groups,
      plans,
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
      logoutAllAdminSessions,
      createUser,
      bulkCreateUsers,
      bulkUserAction,
      updateUser,
      toggleUser,
      resetUserUsage,
      extendUser,
      rotateUserSubToken,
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
      createPlan,
      updatePlan,
      deletePlan,
      toggleMySub,
      rotateMySub,
      rotateMyPassword,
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
    }),
    [
      authStatus,
      authLoading,
      dataLoading,
      currentUser,
      clientPortal,
      settings,
      overview,
      servers,
      groups,
      plans,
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
      logoutAllAdminSessions,
      createUser,
      bulkCreateUsers,
      bulkUserAction,
      updateUser,
      toggleUser,
      resetUserUsage,
      extendUser,
      rotateUserSubToken,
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
      createPlan,
      updatePlan,
      deletePlan,
      toggleMySub,
      rotateMySub,
      rotateMyPassword,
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
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
