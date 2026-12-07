import { localizeApiError } from './errors';

let memoryAuthToken: string | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  memoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return memoryAuthToken;
}

export function setUnauthorizedHandler(cb: (() => void) | null): void {
  onUnauthorizedCallback = cb;
}

export class ApiError extends Error {
  status: number;
  rawMessage: string;
  constructor(message: string, status: number, rawMessage = message) {
    super(message);
    this.status = status;
    this.rawMessage = rawMessage;
  }
}

export async function apiRequest<T = any>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    skipAuth?: boolean;
    silent?: boolean;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'NexusConnect',
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (!options.skipAuth && memoryAuthToken) {
    headers.Authorization = `Bearer ${memoryAuthToken}`;
  }

  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method || 'GET',
      headers,
      credentials: 'same-origin',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch (networkErr: any) {
    const raw = String(networkErr?.message || 'Failed to fetch');
    throw new ApiError(localizeApiError(raw, 0), 0, raw);
  }

  if (res.status === 401 && !options.skipAuth && !options.silent) {
    memoryAuthToken = null;
    onUnauthorizedCallback?.();
  }

  const text = await res.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  if (!res.ok) {
    const raw = String(data?.error || data?.message || '');
    throw new ApiError(localizeApiError(raw, res.status), res.status, raw);
  }

  return data as T;
}
