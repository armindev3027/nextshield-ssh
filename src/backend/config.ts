import path from 'path';

/**
 * Centralised, validated runtime configuration.
 * Every environment variable the backend reads should be resolved here so the
 * behaviour is documented in one place and invalid values fail predictably.
 */

export type TrustProxySetting = false | 'loopback' | number;
export type CookieSameSite = 'lax' | 'none' | 'strict';

function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  const value = (raw || '').trim().toLowerCase();
  if (!value || value === 'false' || value === '0' || value === 'no') return false;
  if (value === 'loopback' || value === 'true') return 'loopback';
  const hops = Number(value);
  if (Number.isInteger(hops) && hops > 0 && hops < 10) return hops;
  console.warn(`[Config] Ignoring invalid TRUST_PROXY value "${raw}". Falling back to false.`);
  return false;
}

function parsePublicUrl(raw: string | undefined): string {
  const value = (raw || '').trim();
  if (!value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('bad protocol');
    return parsed.origin;
  } catch {
    console.warn(`[Config] Ignoring invalid PANEL_PUBLIC_URL value "${raw}".`);
    return '';
  }
}

function parsePort(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

function parseSshTimeoutMs(raw: string | undefined): number {
  const trimmed = (raw || '').trim();
  if (!trimmed) return 30000;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return 30000;
  return Math.min(300000, Math.max(5000, Math.trunc(n)));
}

function parseCookieSameSite(raw: string | undefined): CookieSameSite {
  const value = (raw || '').trim().toLowerCase();
  if (value === 'lax' || value === 'none' || value === 'strict') return value;
  if (value) {
    console.warn(`[Config] Ignoring invalid COOKIE_SAME_SITE value "${raw}". Falling back to "lax".`);
  }
  return 'lax';
}

export interface AppConfig {
  isProduction: boolean;
  port: number;
  host: string;
  trustProxy: TrustProxySetting;
  publicUrl: string;
  sandboxMode: boolean;
  hostExecEnabled: boolean;
  dataDir: string;
  sshCommandTimeoutMs: number;
  cookieSameSite: CookieSameSite;
  /** Stage 5C experimental flag; default false preserves the 20 s-only sampling behavior. */
  experimentalQuotaPredictiveSampling: boolean;
}

let cached: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (cached) return cached;
  cached = {
    isProduction: process.env.NODE_ENV === 'production',
    port: parsePort(process.env.PORT, 3000),
    host: (process.env.HOST || '0.0.0.0').trim() || '0.0.0.0',
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    publicUrl: parsePublicUrl(process.env.PANEL_PUBLIC_URL),
    sandboxMode: (process.env.NEXTSHIELD_SANDBOX_MODE ?? process.env.NEXUS_SANDBOX_MODE) === 'true',
    hostExecEnabled: (process.env.NEXTSHIELD_ENABLE_HOST_EXEC ?? process.env.NEXUS_ENABLE_HOST_EXEC) === 'true',
    dataDir: path.resolve(
      process.env.NEXTSHIELD_DATA_DIR || process.env.NEXUS_DATA_DIR || path.join(process.cwd(), 'data')
    ),
    sshCommandTimeoutMs: parseSshTimeoutMs(process.env.NEXTSHIELD_SSH_TIMEOUT_MS),
    cookieSameSite: parseCookieSameSite(process.env.COOKIE_SAME_SITE),
    experimentalQuotaPredictiveSampling:
      (process.env.NEXTSHIELD_EXPERIMENTAL_QUOTA_PREDICTIVE_SAMPLING || '').trim().toLowerCase() === 'true',
  };
  return cached;
}

/** Test helper: forget the cached configuration so env changes are re-read. */
export function resetConfigCache(): void {
  cached = null;
}
