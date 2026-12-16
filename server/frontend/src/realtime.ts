// One shared WebSocket connection to /ws with automatic reconnect.
// useRealtime(channels, handler) subscribes a component to server push messages {channel, event, data, at}.
import { useEffect, useRef, useState } from 'react';
import { getToken, wsUrl } from './api';

/** a server push message */
export interface RealtimeMessage { channel: string; event?: string; data?: any; at?: string; [k: string]: any }
export type RealtimeStatus = 'offline' | 'connecting' | 'online';
interface Handler { channels: Set<string>; fn: (m: RealtimeMessage) => void }

let socket: WebSocket | null = null;
let retry = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = true;
const handlers = new Set<Handler>();     // { channels: Set, fn }
const statusListeners = new Set<(s: RealtimeStatus) => void>();
let status: RealtimeStatus = 'offline';

function setStatus(s: RealtimeStatus): void { status = s; statusListeners.forEach((l) => l(s)); }

function wanted(): string[] {
  const all = new Set<string>();
  handlers.forEach((h) => h.channels.forEach((c) => all.add(c)));
  return Array.from(all);
}

function subscribe(): void {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'subscribe', channels: wanted() }));
}

function connect(): void {
  if (stopped || !getToken()) return;
  clearTimeout(timer);
  setStatus('connecting');
  let ws: WebSocket;
  try { ws = new WebSocket(wsUrl()); } catch (e) { schedule(); return; }
  socket = ws;
  ws.onopen = () => { retry = 0; setStatus('online'); subscribe(); };
  ws.onmessage = (e: MessageEvent) => {
    let m: RealtimeMessage;
    try { m = JSON.parse(e.data); } catch (x) { return; }
    handlers.forEach((h) => { if (m.channel === 'broadcast' || h.channels.has(m.channel)) h.fn(m); });
  };
  ws.onclose = (e: CloseEvent) => {
    if (socket === ws) socket = null;
    setStatus('offline');
    if (e.code !== 4401) schedule(); // 4401 = token rejected: wait for the next login
  };
  ws.onerror = () => { /* onclose follows */ };
}

function schedule(): void {
  if (stopped) return;
  clearTimeout(timer);
  retry = Math.min(retry + 1, 6);
  timer = setTimeout(connect, 1000 * Math.pow(2, retry - 1)); // 1 s, 2 s, 4 s ... 32 s
}

export function startRealtime(): void { stopped = false; if (!socket) connect(); }
export function stopRealtime(): void {
  stopped = true;
  clearTimeout(timer);
  if (socket) { const s = socket; socket = null; s.close(); }
  setStatus('offline');
}

export function useRealtime(channels: string | string[], fn: (m: RealtimeMessage) => void): void {
  const ref = useRef(fn);
  ref.current = fn;
  const key = ([] as string[]).concat(channels).join(',');
  useEffect(() => {
    const h: Handler = { channels: new Set(key.split(',')), fn: (m) => ref.current(m) };
    handlers.add(h);
    subscribe();
    return () => { handlers.delete(h); };
  }, [key]);
}

export function useRealtimeStatus(): RealtimeStatus {
  const [s, setS] = useState<RealtimeStatus>(status);
  useEffect(() => { statusListeners.add(setS); return () => { statusListeners.delete(setS); }; }, []);
  return s;
}
