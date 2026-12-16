// Response types of the hardware integration API (/api/hw) and the backup API (/api/backup), SRS chapters 6 and 11.
import { CommState } from '../../../../cps/types';

export type Id = number;
export type { CommState };

// ------------------------------------------------------------------ devices (6.4)
export interface DeviceRow {
  id: Id; device_no: string; name: string; category: string; group_id: Id | null; group_code: string | null; group_name: string | null;
  manufacturer: string | null; model: string | null; interface: string; address: string | null; location: string | null; x: number | null; y: number | null;
  simulated: number; status: 'active' | 'maintenance' | 'retired'; comm_state: CommState; last_seen_at: string | null; next_maintenance: string | null;
  calibration_due: string | null; controller_id: Id | null; controller_code: string | null; sensor_id: Id | null; pump_id: Id | null; equipment_id: Id | null;
}
export interface CommLogRow {
  id: Id; device_id: Id; at: string; event: string; detail: string | null; latency_ms: number | null; user_id: Id | null; user_name?: string | null;
  device_no?: string; device_name?: string; simulated?: number;
}
export interface DevicePoint { id: Id; tag: string; name: string; io: string; unit: string | null; value: number | null; feedback: number | null; override: number; controller_code: string }
export interface DeviceDetail extends DeviceRow {
  serial_no: string | null; firmware: string | null; conn_config: string | null; poll_s: number; installed_on: string | null; last_maintenance: string | null;
  maintenance_note: string | null; last_calibrated: string | null; notes: string | null; created_at: string;
  sensor_no: string | null; soil_no: string | null; greenhouse_code: string | null; pump_name: string | null; pump_status: string | null; machine: string | null;
  warehouse_code: string | null; facility_code: string | null; real_driver: boolean; log: CommLogRow[]; points: DevicePoint[];
}
export interface DeviceOverview {
  total: number; online: number; late: number; offline: number; unknown: number; simulated: number; maintenance: number; controllers: number;
  groups: Array<{ id: Id; code: string; name: string; n: number; online: number }>; by_category: Record<string, number>; by_state: Record<string, number>;
  events_24h: Array<{ hour: string; failures: number; recoveries: number }>; maintenance_due: number;
  watchdog: { running: boolean; last_run: string | null; polled: number };
}
export interface TestResult { device_no: string; ok: boolean; latency_ms: number | null; detail: string }
export interface MaintenanceRow {
  id: Id; device_no: string; name: string; category: string; location: string | null; simulated: number; status: string; last_maintenance: string | null;
  next_maintenance: string | null; maintenance_note: string | null; last_calibrated: string | null; calibration_due: string | null;
  maintenance_overdue: number | null; calibration_overdue: number | null;
}
export interface Paged<T> { rows: T[]; total: number; limit: number; offset: number }

// ------------------------------------------------------------------ ACS (6.5)
export type IoKind = 'DI' | 'DO' | 'AI' | 'AO';
export interface AcsPoint {
  id: Id; controller_id: Id; tag: string; name: string; io: IoKind; unit: string | null; min_value: number | null; max_value: number | null; safe_value: number | null;
  value: number | null; feedback: number | null; updated_at: string | null; device_id: Id | null; device_no: string | null; device_status: string | null;
  pump_id: Id | null; source_sensor_id: Id | null; source_metric: string | null; interlock: string | null; override: number; register_no: number | null; sort: number;
}
export interface AcsProgram {
  id: Id; controller_id: Id; code: string; name: string; kind: string; input_tag: string | null; output_tag: string; setpoint: number; band: number;
  direction: 'cool' | 'heat' | 'guard'; on_value: number; off_value: number; enabled: number; status: string; last_run_at: string | null; last_action: string | null;
}
export interface AcsSchedule {
  id: Id; controller_id: Id; name: string; point_tag: string; value: number; days: string; at_time: string; duration_min: number; enabled: number;
  last_start_at: string | null; last_end_at: string | null; last_result: string | null;
}
export interface AcsController {
  id: Id; code: string; name: string; kind: string; device_id: Id | null; greenhouse_id: Id | null; mode: 'auto' | 'manual'; estop: number; estop_at: string | null;
  estop_by: Id | null; estop_by_name: string | null; estop_reason: string | null; local_override: number; comm_state: CommState; last_seen_at: string | null;
  simulated: number; sim_profile: 'normal' | 'flaky' | 'offline'; fail_safe: string | null;
  points: AcsPoint[]; programs: AcsProgram[]; schedules: AcsSchedule[];
}
export interface AcsOverview {
  controllers: AcsController[]; io_channels: number; programs_running: number; programs: number; schedules: number; alarms_today: number;
  commands_24h: Record<string, number>; simulator: boolean; loop: { running: boolean; ticks: number; last_tick: string | null; paused: boolean };
  reservoir_min_m: number; command_timeout_s: number;
}
export type CommandStatus = 'rejected' | 'sent' | 'confirmed' | 'failed' | 'timeout';
export interface AcsCommand {
  id: Id; cmd_no: string; controller_id: Id; point_id: Id | null; action: string; value: number | null; prev_value: number | null; source: string;
  requested_by: Id | null; requested_by_name?: string | null; reason: string | null; ref: string | null; status: CommandStatus; reject_reason: string | null;
  requested_at: string; sent_at: string | null; confirmed_at: string | null; feedback: number | null; latency_ms: number | null; error: string | null;
  controller_code?: string; tag?: string | null; point_name?: string | null; unit?: string | null; refusal?: string;
}
export interface AcsEvent {
  id: Id; controller_id: Id | null; point_id: Id | null; at: string; category: string; severity: string; message: string; user_id: Id | null; ack_by: Id | null;
  ack_at: string | null; controller_code: string | null; tag: string | null; user_name: string | null; ack_name: string | null;
}
export interface EstopResult { stopped: Array<{ controller: string; unreachable?: boolean; outputs: Array<{ cmd_no: string; status: CommandStatus }> }> }

// ------------------------------------------------------------------ backup (chapter 11)
export interface BackupRow {
  id: Id; backup_no: string; kind: 'database' | 'config' | 'application' | 'full'; trigger_type: string; status: 'running' | 'success' | 'failed' | 'deleted';
  started_at: string; finished_at: string | null; folder: string | null; mirror_folder: string | null; bytes: number | null; files: number | null;
  tables_n: number | null; rows_n: number | null; manifest_sha256: string | null; verify_status: 'ok' | 'failed' | 'restore_ok' | null; verified_at: string | null;
  verify_note: string | null; error: string | null; note: string | null; created_by: Id | null; created_by_name?: string | null;
}
export interface ManifestFile { name: string; bytes: number; sha256: string }
export interface BackupDetail extends BackupRow {
  manifest: { format: string; kind: string; created_at: string; files: ManifestFile[]; tables: Array<{ name: string; rows: number }>; rows: number; server?: string; database?: string } | null;
  folder_exists: boolean; mirror_exists: boolean; restores: RestoreRow[];
}
export interface RestoreRow {
  id: Id; backup_id: Id; scope: 'database' | 'config' | 'application'; status: string; started_at: string; finished_at: string | null; safety_backup_id: Id | null;
  tables_n: number | null; rows_n: number | null; error: string | null; note: string | null; restored_by: Id | null; restored_by_name?: string | null;
  backup_no?: string; kind?: string; safety_backup_no?: string | null; detail?: string | null;
}
export interface Drive { drive: string; type: string; free: number | null; size: number | null; label: string }
export interface Storage {
  dir: string; mirror_dir: string | null; database_datadir: string | null; database_drive: string | null; primary_drive: string; mirror_drive: string | null;
  separate_drive: boolean; warning: string | null; drives: Drive[];
}
export interface BackupSchedule { id: Id; name: string; kind: string; days: string; at_time: string; verify: number; enabled: number; last_run_at: string | null; last_result: string | null }
export interface BackupStatus {
  summary: {
    last: BackupRow | null; last_database: { backup_no: string; started_at: string } | null; last_verified: { backup_no: string; verified_at: string; verify_status: string } | null;
    last_recovery_test: { backup_no: string; verified_at: string } | null; kept: number; failed: number; failed_7d: number; verify_failed: number; bytes: number;
  };
  storage: Storage; busy: string | null; maintenance: string | null; last_check: string | null; schedules: BackupSchedule[]; retention_days: number; keep_min: number;
  kinds: string[]; kept_on_restore: string[]; objectives: RecoveryObjectives;
}
export type ObjectiveState = 'ok' | 'over' | 'unknown';
export interface RtoMeasure { source: string; backup_no: string; at: string; seconds: number; rows: number | null }
export interface RecoveryObjectives {
  targets: { rpo_h: number; rto_min: number; allowance_min: number };
  rpo: { planned_h: number | null; planned_state: ObjectiveState; current_h: number | null; current_state: ObjectiveState; last_backup: { backup_no: string; started_at: string } | null };
  rto: { estimate_min: number | null; state: ObjectiveState; load_min: number | null; allowance_min: number; scaled_to_rows: number | null; measured: RtoMeasure | null; measurements: RtoMeasure[] };
  notes: string[]; ok: boolean;
}

// ------------------------------------------------------------------ phase 8: API statistics, security, system settings
export interface ApiEndpointStat { endpoint: string; requests: number; ok: number; client_errors: number; server_errors: number; avg_ms: number; max_ms: number; last: string }
export interface ApiStats {
  api: { since: string; requests: number; server_errors: number; avg_ms: number; last_minute: number; endpoints: ApiEndpointStat[]; endpoint_count: number;
    per_minute: Array<{ t: string; requests: number; errors: number }> };
  realtime: { running: boolean; path: string; active_connections: number; connections_total: number; messages_sent: number;
    channels: Array<{ channel: string; description: string; subscribers: number }> };
}
export interface SecurityRole { id: number; code: string; name: string; status: string; users: number; permissions: string[] }
export interface SecurityView {
  policy: { maxFailedLogins: number; lockoutMinutes: number; sessionHours: number; passwordMinLength: number };
  users: { total: number; active: number; unapproved: number; recent: number };
  sessions: Array<{ username: string; full_name: string; role: string; signed_in: string; ip: string | null }>;
  logins_24h: { ok: number; failed: number };
  failures: Array<{ username: string; failures: number; last_failure: string; ip: string | null; locked: boolean }>;
  menus: Array<{ key: string; system: string; label: string }>;
  roles: SecurityRole[];
}

// ------------------------------------------------------------------ roadmap R3: drivers, Modbus reading, MQTT
export interface DriverInterface { interface: string; n: number; real_n: number; driver: string | null; missing: string | null; advice: string | null }
export interface MqttStatus {
  url: string | null; connected: boolean; last_error: string | null; subscriptions: string[]; messages: number; readings: number; rejected: number;
  last_message_at: string | null; last_reject: { topic: string; device_no: string; error: string; at: string } | null; started: boolean;
  broker: { port: number; tls?: boolean; tls_fingerprint?: string | null; tls_errors?: number; error?: string; clients?: number; retained?: number; connections?: number; refused?: number; messages_in?: number; messages_out?: number } | null;
  tls?: 'fingerprint' | 'certificate check' | null;
}
export interface WsStatus {
  running: boolean; devices: number; open: number; messages: number; readings: number; skipped: number; rejected: number;
  last_error: string | null; last_message_at: string | null;
  connections: Array<{ device_no: string; url: string; open: boolean; last_message_at: string | null; last_error: string | null }>;
}
export interface DriversView {
  interfaces: DriverInterface[];
  modbus_reading: { running: boolean; devices: number; polls: number; readings: number; errors: number; last_error: string | null };
  mqtt: MqttStatus;
  websocket: WsStatus;
}
export interface MqttSettingsView {
  settings: { 'hw.mqtt_url': string; 'hw.mqtt_user': string; 'hw.mqtt_broker': string; 'hw.mqtt_broker_port': string; 'hw.mqtt_broker_tls': string;
    'hw.mqtt_fingerprint': string; password_set: boolean; farm_certificate: boolean };
  status: MqttStatus;
}
export interface DiscoveryFound {
  address?: string; unit_id?: number; answer?: string; latency_ms?: number; device_id?: string; topic?: string; last_at?: string; messages?: number;
  sample?: string; registered: string | null;
}
export interface DiscoveryResult { kind: string; scanned: string; seconds: number; found: DiscoveryFound[]; new_devices: number }
