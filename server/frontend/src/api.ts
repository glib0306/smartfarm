// REST client for the SmartFarm IIMS server (same origin in production, CRA proxy in development).
// One login token serves ERP, MES, CPS and the server console.
const BASE = process.env.REACT_APP_API || '';
const TOKEN_KEY = 'sf_token';
export const LOGOUT_EVENT = 'sf-logout';

/** an error thrown by api(): the HTTP status, the server's warning flag and its JSON body */
export interface ApiError extends Error { status?: number; warning?: boolean; data?: any }

export function getToken(): string {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
}

export function setToken(t: string): void {
  try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
}

export async function api<T = any>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + '/api' + path, {
    method: options.method || (options.body ? 'POST' : 'GET'),
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  let data: any = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (res.status === 401 && path.indexOf('/auth/login') < 0) {
    setToken('');
    window.dispatchEvent(new Event(LOGOUT_EVENT));
  }
  if (!res.ok) {
    const err: ApiError = new Error((data && data.error) || 'Request failed (' + res.status + ')');
    err.status = res.status;
    err.warning = !!(data && data.warning);
    err.data = data;
    throw err;
  }
  return data as T;
}

/** a GET whose answer is not JSON (an image, a file): the Response, or an ApiError with the server's message */
export async function apiBlob(path: string): Promise<Response> {
  const token = getToken();
  const res = await fetch(BASE + '/api' + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
  if (!res.ok) {
    let data: any = null;
    try { data = await res.json(); } catch (e) { data = null; }
    const err: ApiError = new Error((data && data.error) || 'Request failed (' + res.status + ')');
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return res;
}

export const post = <T = any>(path: string, body?: unknown): Promise<T> => api<T>(path, { method: 'POST', body: body || {} });
export const put = <T = any>(path: string, body?: unknown): Promise<T> => api<T>(path, { method: 'PUT', body: body || {} });
export const del = <T = any>(path: string): Promise<T> => api<T>(path, { method: 'DELETE' });

// WebSocket URL of the real-time service (dev server proxies /api only, so talk to the API port directly there).
export function wsUrl(): string {
  const token = encodeURIComponent(getToken());
  // app: which of the four apps holds the connection (the server console lists the clients by app)
  const app = '&app=' + encodeURIComponent(process.env.REACT_APP_SYSTEM || 'server');
  if (process.env.REACT_APP_WS) return process.env.REACT_APP_WS + '?token=' + token + app;
  const loc = window.location;
  const host = process.env.NODE_ENV === 'development' ? loc.hostname + ':4000' : loc.host;
  return (loc.protocol === 'https:' ? 'wss://' : 'ws://') + host + '/ws?token=' + token + app;
}
