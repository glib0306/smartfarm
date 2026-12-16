// Responses of the server console screens: GET /api/system/overview, /api/system/logs, /api/system/status,
// /api/system/realtime (server/backend/routes/system.js and serverScreens.js).

export type ServiceStatus = 'running' | 'stopped' | 'paused' | 'busy' | 'error' | string;
export interface Service { key: string; name: string; type: string; port: number | null; status: ServiceStatus; note?: string; error?: string }
export interface LanAddress { interface: string; address: string; netmask: string }
export type LogLevel = 'info' | 'notice' | 'warning' | 'error' | 'critical';
export interface LogRecord { at: string; source: 'operation' | 'access' | 'device' | 'acs'; module: string; user: string | null; level: LogLevel; message: string }
export type AppKey = 'erp' | 'mes' | 'cps' | 'server' | 'other';

export interface ServerOverview {
  time: string; mode: string;
  host: {
    hostname: string; platform: string; cpus: number; cpu_pct: number | null; mem_total: number; mem_used: number; mem_pct: number;
    disk: { drive: string; size: number; free: number; used_pct: number } | null; lan: LanAddress[]; port: number;
  };
  process: { node: string; pid: number; uptime_s: number; rss: number; heap_used: number };
  services: Service[];
  database: { ok: boolean; error?: string; name: string; host: string; port: number; version?: string; tables?: number; rows?: number; bytes?: number;
    pool?: { limit: number; open: number; free: number }; ping_ms?: number };
  clients: { total: number; by_app: Record<AppKey, number>; list: Array<{ app: AppKey; username: string | null; full_name: string | null; ip: string; connected_at: string }> };
  devices: { total: number; online: number; offline: number; controllers: number; controllers_online: number };
  api: {
    since: string; requests: number; server_errors: number; avg_ms: number;
    systems: Array<{ system: string; requests: number; server_errors: number; avg_ms: number; methods: Record<string, number> }>;
    per_minute: Array<{ t: string; ERP: number; MES: number; CPS: number; System: number }>;
  };
  events: LogRecord[];
  today: { errors: number; warnings: number; info: number };
}

export interface LogsView {
  hours: number;
  sources: Array<{ key: string; label: string; records: number }>;
  total: number;
  levels: Array<{ level: LogLevel; records: number; pct: number }>;
  in_period: number;
  trend: { labels: string[]; series: Array<{ key: string; label: string; values: number[] }> };
  records: LogRecord[];
  users: string[];
}

export interface DbTable { name: string; row_estimate: number; bytes: number; engine: string; group: string }
export interface StatusView {
  time: string; mode: string;
  host: { hostname: string; platform: string; arch: string; cpus: number; total_mem: number; free_mem: number; uptime_s: number; lan: LanAddress[] };
  process: { node: string; pid: number; uptime_s: number; rss: number; heap_used: number };
  services: Service[];
  database: {
    ok: boolean; error?: string; version: string; ping_ms: number; host: string; port: number; name: string; tables: number; bytes: number; rows_estimate: number;
    groups: Array<{ key: string; label: string; tables: number; rows: number; bytes: number }>; top_tables: DbTable[];
    pool: { limit: number; open: number; free: number }; table_list: DbTable[];
  };
  websocket: RealtimeView;
}
export interface RealtimeView {
  running: boolean; path: string; active_connections: number; connections_total: number; messages_sent: number; started_at: string;
  clients: Array<{ user_id: number; app: AppKey; ip: string; connected_at: string; channels: string[] }>;
  channels: Array<{ channel: string; description: string; subscribers: number }>;
}
