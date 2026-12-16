// Offline field work (SAD 8, roadmap R4), the device side: what the phone or tablet keeps in IndexedDB and how it talks to
// /api/sync. The device is registered once (its ID and key stay in the browser's IndexedDB); the user's work for the next
// days is pulled while there is a connection; what is recorded in the field goes into a queue of operations, each with
// its own ID made here and the time it was recorded, and is pushed when the connection is back. The server applies every
// operation once (the ID makes a second send harmless) and answers applied, rejected (with the reason, kept in the
// outbox for the person to see) or failed (sent again later).
// Plain fetch instead of api(): a lost connection or an expired sign-in must not sign the person out of offline work.
import { getToken } from '../../server/frontend/src/api';

const BASE = process.env.REACT_APP_API || '';
const DB_NAME = 'sf-field';
const BATCH = 100; // the server's MAX_OPS

export type OpKind = 'order.progress' | 'order.action' | 'pest.report' | 'growth.survey' | 'attendance';
// unknown: the server had a problem after the operation reached it; it may have been applied, so it is not sent again
// by itself: the person checks (office) and sends it again or discards it
export type OpStatus = 'queued' | 'applied' | 'rejected' | 'failed' | 'pending' | 'unknown';

/** one piece of work recorded on the device */
export interface FieldOp {
  op_id: string;
  kind: OpKind;
  recorded_at: string;
  data: Record<string, unknown>;
  /** what the outbox shows, e.g. "Progress 0.4 ha on PO-20261214-001" */
  label: string;
  /** who recorded it: only their sign-in sends it */
  user_id: number;
  user_name: string;
  status: OpStatus;
  http_status?: number | null;
  error?: string | null;
  sent_at?: string;
  attempts?: number;
}

export interface Device { device_id: string; key: string; name: string; registered_at: string }

export interface FormColumn {
  key: string; label: string; type: string; required?: boolean; ref?: string; options?: string[]; min?: number; max?: number; def?: unknown;
}
export interface FormDef { label: string; note?: string; columns: FormColumn[]; options: Record<string, { value: number | string; label: string }[]> }
export type Section<T> = T | { unavailable: string };
export interface FieldOrder {
  id: number; order_no: string; process: string; crop: string; field_id: number | null; feature_code?: string | null; planned_qty: number; unit: string;
  planned_start: string; planned_end: string; status: string; actual_qty: number; instructions: string | null;
  quality_requirements: string | null; actions?: string[]; soil_no?: string; field_name?: string;
}
export interface FieldInfo { id: number; soil_no: string; crop: string; area_ha: number; cultivar_name?: string; department_id?: number }
export interface PestEntry { id: number; crop: string; name: string; category: string; control_measure?: string }

/** what /api/sync/pull answers: the user's work for the next days and the forms they may fill in */
export interface PullData {
  at: string;
  device: { id: string; name: string };
  user: { id: number; username: string; full_name: string; role: string };
  max_age_days: number;
  kinds: string[];
  orders: Section<FieldOrder[]>;
  fields: Section<FieldInfo[]>;
  pest_catalog: Section<PestEntry[]>;
  survey: Section<FormDef>;
  attendance: Section<FormDef>;
}

export function available<T>(s: Section<T> | undefined): T | null {
  return s && !(typeof s === 'object' && !Array.isArray(s) && 'unavailable' in (s as object)) ? (s as T) : null;
}

// ---------------------------------------------------------------- IndexedDB
let opened: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  if (!opened) {
    opened = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new Error('This browser cannot keep data for offline work (no IndexedDB)')); return; }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('ops')) db.createObjectStore('ops', { keyPath: 'op_id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { opened = null; reject(req.error || new Error('IndexedDB could not be opened')); };
    });
  }
  return opened;
}

function run<T>(store: 'kv' | 'ops', mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const r = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(r ? (r.result as T) : (undefined as unknown as T));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  }));
}

export const kvGet = <T>(key: string): Promise<T | undefined> => run<T | undefined>('kv', 'readonly', (s) => s.get(key));
export const kvSet = (key: string, value: unknown): Promise<void> => run<void>('kv', 'readwrite', (s) => { s.put(value, key); });
export const kvDel = (key: string): Promise<void> => run<void>('kv', 'readwrite', (s) => { s.delete(key); });

export async function allOps(): Promise<FieldOp[]> {
  const list = await run<FieldOp[]>('ops', 'readonly', (s) => s.getAll());
  return (list || []).sort((a, b) => (a.recorded_at < b.recorded_at ? -1 : a.recorded_at > b.recorded_at ? 1 : 0));
}
const putOp = (op: FieldOp): Promise<void> => run<void>('ops', 'readwrite', (s) => { s.put(op); });
const dropOp = (id: string): Promise<void> => run<void>('ops', 'readwrite', (s) => { s.delete(id); });
export async function deleteOp(id: string): Promise<void> { await dropOp(id); notifyChange(); }

// ---------------------------------------------------------------- IDs and state
/** a random version-4 UUID (crypto.randomUUID needs HTTPS; getRandomValues does not) */
export function uuid(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = Array.from(b, (n) => (n < 16 ? '0' : '') + n.toString(16)).join('');
  return x.slice(0, 8) + '-' + x.slice(8, 12) + '-' + x.slice(12, 16) + '-' + x.slice(16, 20) + '-' + x.slice(20);
}

export const getDevice = (): Promise<Device | undefined> => kvGet<Device>('device');
export const getPull = (): Promise<PullData | undefined> => kvGet<PullData>('pull');

/** record a piece of work: it goes into the queue and is sent at the next synchronisation */
export async function record(kind: OpKind, data: Record<string, unknown>, label: string, user: { id: number; full_name: string }): Promise<FieldOp> {
  const op: FieldOp = { op_id: uuid(), kind, recorded_at: new Date().toISOString(), data, label, user_id: user.id, user_name: user.full_name, status: 'queued' };
  await putOp(op);
  notifyChange();
  return op;
}

// listeners of the page (queue or state changed)
const listeners: (() => void)[] = [];
export function onChange(fn: () => void): () => void {
  listeners.push(fn);
  return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
}
function notifyChange(): void { listeners.slice().forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } }); }

// ---------------------------------------------------------------- the server
export class SyncError extends Error {
  status: number;
  /** 'unknown' or 'revoked' when the device itself was refused */
  device?: string;
  constructor(message: string, status: number, device?: string) { super(message); this.status = status; this.device = device; }
}

async function call<T>(method: string, path: string, body?: unknown, device?: Device): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = 'Bearer ' + token;
  if (device) { headers['X-Sync-Device'] = device.device_id; headers['X-Sync-Key'] = device.key; }
  let res: Response;
  try {
    res = await fetch(BASE + '/api/sync' + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  } catch (e) {
    throw new SyncError('No connection to the SmartFarm server', 0);
  }
  let data: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) throw new SyncError((data && data.error) || 'Request failed (' + res.status + ')', res.status, data && data.device);
  return data as T;
}

/** register this browser as a device for offline work (needs a connection and a sign-in) */
export async function register(name: string): Promise<Device> {
  const r = await call<{ device_id: string; key: string; name: string }>('POST', '/devices', { name, platform: navigator.userAgent.slice(0, 160) });
  const d: Device = { device_id: r.device_id, key: r.key, name: r.name, registered_at: new Date().toISOString() };
  await kvSet('device', d);
  notifyChange();
  return d;
}

/** forget the registration (after the server refused the device); the queue stays */
export async function forgetDevice(): Promise<void> { await kvDel('device'); await kvDel('pull'); notifyChange(); }

export interface SyncResult { sent: number; applied: number; rejected: number; failed: number; pulled: boolean; error?: SyncError }

let running: Promise<SyncResult> | null = null;

/** send the queue of the signed-in user, then fetch fresh work; one at a time */
export function synchronise(userId: number | null): Promise<SyncResult> {
  if (!running) running = doSync(userId).finally(() => { running = null; notifyChange(); });
  return running;
}

async function doSync(userId: number | null): Promise<SyncResult> {
  const out: SyncResult = { sent: 0, applied: 0, rejected: 0, failed: 0, pulled: false };
  const device = await getDevice();
  if (!device) return out;
  try {
    const queue = (await allOps()).filter((o) => (o.status === 'queued' || o.status === 'failed' || o.status === 'pending') && (userId === null || o.user_id === userId));
    for (let i = 0; i < queue.length; i += BATCH) {
      const part = queue.slice(i, i + BATCH);
      const r = await call<{ results: { op_id: string; status: OpStatus; http_status?: number | null; error?: string | null }[] }>('POST', '/push',
        { ops: part.map((o) => ({ op_id: o.op_id, kind: o.kind, recorded_at: o.recorded_at, data: o.data })) }, device);
      const now = new Date().toISOString();
      for (const res of r.results) {
        const op = part.find((o) => o.op_id === res.op_id);
        if (!op) continue;
        op.status = res.status;
        op.http_status = res.http_status === undefined ? null : res.http_status;
        op.error = res.error || null;
        op.sent_at = now;
        op.attempts = (op.attempts || 0) + 1;
        await putOp(op);
        out.sent++;
        if (res.status === 'applied') out.applied++;
        else if (res.status === 'rejected' || res.status === 'unknown') out.rejected++;
        else out.failed++;
      }
      notifyChange();
    }
    const pull = await call<PullData>('GET', '/pull', undefined, device);
    await kvSet('pull', pull);
    out.pulled = true;
    // applied operations are kept a week as a receipt, then dropped from the device (the server keeps the log)
    const old = Date.now() - 7 * 86400000;
    for (const o of await allOps()) if (o.status === 'applied' && o.sent_at && new Date(o.sent_at).getTime() < old) await dropOp(o.op_id);
  } catch (e) {
    out.error = e instanceof SyncError ? e : new SyncError(String((e as Error).message || e), 0);
  }
  await kvSet('last_sync', { at: new Date().toISOString(), result: { ...out, error: out.error ? { message: out.error.message, status: out.error.status, device: out.error.device } : undefined } });
  return out;
}

/** a recorded operation the server refused may be sent again after the person changed nothing (e.g. the leader reopened the order) */
export async function retry(op: FieldOp): Promise<void> { await putOp({ ...op, op_id: uuid(), status: 'queued', error: null, http_status: null }); await dropOp(op.op_id); notifyChange(); }

/** the service worker that keeps the MES app on the device for offline use (only over HTTPS or on localhost) */
export function registerServiceWorker(): void {
  if (process.env.NODE_ENV !== 'production' || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (!window.isSecureContext) return;
  navigator.serviceWorker.register((process.env.PUBLIC_URL || '') + '/field-sw.js').catch(() => { /* not essential */ });
}
