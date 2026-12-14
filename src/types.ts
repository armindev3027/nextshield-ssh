export type Role = 'admin' | 'client';

export interface AuthUser {
  id: number;
  username: string;
  name: string;
  role: Role;
}

export interface AppSettings {
  panelName: string;
  panelSubtitle: string;
  panelNameFa: string;
  panelSubtitleFa: string;
  primaryColor: string;
  defaultLanguage: 'en' | 'fa';
  securityAntiBruteforce?: boolean;
  securityDisableRootPassword?: boolean;
  securityEnforceNoLoginShell?: boolean;
  defaultMaxConnections?: number;
  sshBanner?: string;
}

export interface AuthStatusResponse {
  needsBootstrap: boolean;
  branding: AppSettings;
}

export interface ServerStatsPoint {
  time: string;
  cpu: number;
  ram: number;
  networkIn: number;
  networkOut: number;
}

export type ServiceState = 'active' | 'inactive' | 'not-installed';

export interface ServerServicesStatus {
  openssh?: ServiceState;
  dropbear?: ServiceState;
  udpgw?: ServiceState;
  ws?: ServiceState;
  stunnel?: ServiceState;
  fail2ban?: ServiceState;
}

export interface Server {
  id: number;
  name: string;
  ip: string;
  location: string;
  mode: 'local' | 'remote';
  sshPort: number;
  dropbearPort: number;
  wsPort: number;
  stunnelPort: number;
  udpgwPort: number;
  enableDropbear: boolean;
  enableWs: boolean;
  enableStunnel: boolean;
  enableUdpGw: boolean;
  sshUsername?: string;
  authType?: 'local' | 'managed_key' | 'key' | 'password';
  hasSecret?: boolean;
  hostFingerprint?: string;
  consecutiveFailures?: number;
  lastError?: string;
  latencyMs?: number;
  osInfo?: string;
  cooldownUntil?: string | null;
  pendingSyncCount?: number;
  customConfig: string;
  status: 'online' | 'offline';
  cpuUsage: number;
  ramUsage: number;
  diskUsage?: number;
  uptime?: string;
  networkIn?: number;
  networkOut?: number;
  statsHistory: ServerStatsPoint[];
  servicesStatus: ServerServicesStatus;
  lastCheckedAt?: string | null;
  createdAt?: string;
}

export interface ControlPlaneKeyInfo {
  publicKey: string;
  fingerprint: string;
}

export interface KeyRotationResult extends ControlPlaneKeyInfo {
  updatedNodes: string[];
  failedNodes: string[];
}

export interface EnrollmentTokenResponse {
  token: string;
  expiresAt: string;
  scriptUrl: string;
  command: string;
  controlKeyFingerprint: string;
}

export interface EnrollmentStatusResponse {
  status: 'pending' | 'enrolled' | 'expired';
  expiresAt?: string;
  server?: Server | null;
}

export interface ConnectionTestResult {
  ok: boolean;
  sandbox: boolean;
  latencyMs: number;
  osInfo: string;
  hostFingerprint: string;
  isRoot: boolean;
  error?: string;
}

export interface NodeGroup {
  id: number;
  name: string;
  description: string;
  serverIds: number[];
  createdAt?: string;
}

export type UserStatus = 'active' | 'disabled' | 'expired' | 'quota_exceeded';

export type BulkUserActionType =
  | 'extend'
  | 'lock'
  | 'unlock'
  | 'reset_usage'
  | 'change_group'
  | 'delete';

export interface VpnUser {
  id: number;
  username: string;
  name: string;
  role: 'client';
  tunnelPassword: string;
  groupId: number | null;
  groupName?: string | null;
  quotaBytes: number;
  usedBytes: number;
  expiryMode: 'fixed' | 'first_connect';
  expiryDays: number;
  expiresAt: string | null;
  firstConnectedAt: string | null;
  maxConnections: number;
  enableUdpGw: boolean;
  shellAccess: boolean;
  status: UserStatus;
  note: string;
  subToken: string;
  activeSessions?: number;
  createdAt?: string;
}

export interface LiveSession {
  id: string;
  userId: number | null;
  username: string;
  userName: string;
  serverId: number;
  serverName: string;
  clientIp: string;
  pid: number;
  protocol: string;
  startedAt: string;
  bytesUsed: number;
}

export interface AppLog {
  id: number;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  source: string;
  message: string;
}

export interface Announcement {
  id: number;
  title: string;
  message: string;
  type: 'info' | 'warning' | 'danger';
  groupId: string;
  createdAt: string;
}

export interface BannedIp {
  id: number;
  serverId: number;
  serverName: string;
  ip: string;
  reason: string;
  bannedAt: string;
}

export interface SystemOverview {
  hostExecutionEnabled: boolean;
  vaultSecretConfigured?: boolean;
  pendingSyncCount?: number;
  totalServers: number;
  onlineServers: number;
  totalUsers: number;
  activeUsers: number;
  liveSessions: number;
  recentErrors: number;
  totalUsedBytes: number;
  totalQuotaBytes: number;
  expiringSoon: Array<{ id: number; username: string; name: string; expiresAt: string }>;
  nearQuota: Array<{ id: number; username: string; name: string; usedBytes: number; quotaBytes: number }>;
}

export interface ClientPortalPayload {
  role: 'client';
  user: VpnUser;
  servers: Server[];
  announcements: Announcement[];
}

export interface PublicSubscriptionNode {
  id: number;
  name: string;
  location: string;
  host: string;
  status: 'online' | 'offline';
  latencyMs: number;
  sshPort: number;
  dropbearPort: number | null;
  wsPort: number | null;
  stunnelPort: number | null;
  udpgwPort: number | null;
  sshUri: string | null;
}

export interface PublicSubscriptionPayload {
  branding: {
    panelName: string;
    panelSubtitle: string;
    panelNameFa: string;
    panelSubtitleFa: string;
    primaryColor?: string;
  };
  username: string;
  name: string;
  status: UserStatus;
  tunnelPassword: string | null;
  quotaBytes: number;
  usedBytes: number;
  expiryMode: 'fixed' | 'first_connect';
  expiryDays: number;
  expiresAt: string | null;
  firstConnectedAt: string | null;
  maxConnections: number;
  activeSessions: number;
  announcements: Array<{
    id: number;
    title: string;
    message: string;
    type: 'info' | 'warning' | 'danger';
    createdAt: string;
  }>;
  nodes: PublicSubscriptionNode[];
}
