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
  renewalUrl?: string;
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
  sessionsCheckedAt?: string | null;
  sessionsStatus?: string;
  sessionsReason?: string;
  trafficCheckedAt?: string | null;
  trafficStatus?: string;
  trafficReason?: string;
  dropbearCompat?: string;
  dropbearCompatReason?: string;
  capabilitiesCheckedAt?: string | null;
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

export type ExpiryMode = 'fixed' | 'first_connect' | 'unlimited';

export type PlanCurrency = 'IRT' | 'USD' | 'EUR' | 'USDT';

export interface SubscriptionPlan {
  id: number;
  name: string;
  description: string;
  groupId: number | null;
  quotaBytes: number;
  expiryMode: ExpiryMode;
  expiryDays: number;
  maxConnections: number;
  enableUdpGw: boolean;
  price: number;
  currency: PlanCurrency;
  isPublic: boolean;
  isActive: boolean;
  sortOrder: number;
  createdAt?: string;
}

export interface AccountActivity {
  activeSessions?: number;
  connections?: { serverName: string; protocol: string; startedAt: string; clientIp: string | null }[];
  sessionsIncomplete?: boolean;
  trafficIncomplete?: boolean;
}

export interface VpnUser extends AccountActivity {
  id: number;
  username: string;
  name: string;
  role: 'client';
  tunnelPassword: string;
  groupId: number | null;
  groupName?: string | null;
  quotaBytes: number;
  usedBytes: number;
  expiryMode: ExpiryMode;
  expiryDays: number;
  expiresAt: string | null;
  firstConnectedAt: string | null;
  maxConnections: number;
  enableUdpGw: boolean;
  shellAccess: boolean;
  status: UserStatus;
  note: string;
  subToken: string;
  subEnabled?: boolean;
  enforcementStatus?: string;
  enforcementReason?: string;
  enforcementCheckedAt?: string | null;
  enforcementConfirmedCount?: number;
  enforcementTotalNodes?: number;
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
  stale?: boolean;
  sessionsStatus?: string;
  sessionsReason?: string;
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
  unconfirmedRestrictions?: number;
  nodeCapabilityWarnings?: number;
  incompleteNodeCounters?: number;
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

export interface ClientPortalServer {
  id: number;
  name: string;
  ip: string;
  location: string;
  sshPort: number;
  dropbearPort: number | null;
  dropbearUnreliable?: boolean;
  dropbearCompat?: string;
  wsPort: number;
  stunnelPort: number;
  udpgwPort: number;
  enableDropbear: boolean;
  enableWs: boolean;
  enableStunnel: boolean;
  enableUdpGw: boolean;
  customConfig: string;
  status: 'online' | 'offline';
  latencyMs?: number;
}

export interface ClientPortalPayload {
  role: 'client';
  user: VpnUser;
  servers: ClientPortalServer[];
  announcements: Announcement[];
  availablePlans?: SubscriptionPlan[];
  renewalUrl?: string;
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
  customConfig?: string;
  sshUri: string | null;
  dropbearUnreliable?: boolean;
  dropbearCompat?: string;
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
  expiryMode: ExpiryMode;
  expiryDays: number;
  expiresAt: string | null;
  firstConnectedAt: string | null;
  maxConnections: number;
  activeSessions: number;
  sessionsIncomplete?: boolean;
  trafficIncomplete?: boolean;
  enforcementStatus?: string;
  enforcementReason?: string;
  enforcementCheckedAt?: string | null;
  enforcementConfirmedCount?: number;
  enforcementTotalNodes?: number;
  announcements: Array<{
    id: number;
    title: string;
    message: string;
    type: 'info' | 'warning' | 'danger';
    createdAt: string;
  }>;
  nodes: PublicSubscriptionNode[];
}
