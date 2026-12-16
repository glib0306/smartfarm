// The bridge between the desktop app's own pages (setup, status; file://) and the main process (preload.ts).
// Pages of the SmartFarm server (http://) never get it.

type InstallType = 'server' | 'client' | 'any';
type Mode = 'server' | 'client';

interface DbSettings { host: string; port: number; user: string; password: string; database: string }

interface SetupInfo {
  /** the app's name: SmartFarm ERP, MES, CPS or Server */
  app: string;
  /** erp | mes | cps | server: the app's icon is static/icons/<kind>.png */
  kind: string;
  version: string;
  installType: InstallType;
  mode: Mode | null;
  /** true while nothing has been configured yet */
  firstRun: boolean;
  /** https: the farm server serves HTTPS; fingerprint: its certificate's SHA-256, once made */
  server: { port: number; lan: boolean; backupDir: string; db: DbSettings; hasPassword: boolean; https: boolean; fingerprint: string | null };
  /** fingerprint: the certificate the app trusts when url is https:// */
  client: { url: string; fingerprint: string };
  lanAddresses: string[];
  packaged: boolean;
}

interface DbCheck {
  ok: boolean;
  step?: string;
  code?: string;
  message?: string;
  server?: { version: string; mariadb: boolean; supported: boolean };
  database?: string;
  exists?: boolean;
  tables?: number;
  smartfarm?: boolean;
  users?: number;
  can_create?: boolean;
}

interface ImportResult { ok: boolean; step?: string; message?: string; statements?: number; users?: number; seconds?: number; backup_no?: string | null }

interface Health {
  ok: boolean;
  reachable: boolean;
  error?: string;
  version?: string;
  db?: string;
  db_error?: string;
  maintenance?: boolean;
}

type StatusAction = 'retry' | 'restart-server' | 'settings' | 'logs' | 'quit' | 'restore' | 'continue' | 'rollback' | 'skip-backup';

interface AppStatus {
  phase: 'starting' | 'backup' | 'restoring' | 'error' | 'stopping' | 'offline' | 'question';
  title: string;
  message: string;
  detail?: string;
  actions: StatusAction[];
  /** label overrides for the action buttons */
  labels?: Partial<Record<StatusAction, string>>;
  log: string[];
}

interface SmartfarmBridge {
  setupInfo(): Promise<SetupInfo>;
  testDatabase(db: DbSettings): Promise<DbCheck>;
  importDatabase(db: DbSettings, backupFirst: boolean): Promise<ImportResult>;
  onImportProgress(cb: (done: number, total: number) => void): void;
  testServer(url: string, fingerprint: string): Promise<Health & { url: string }>;
  saveServer(s: { port: number; lan: boolean; backupDir: string; db: DbSettings; https: boolean }): Promise<{ ok: boolean; error?: string; fingerprint?: string | null }>;
  saveClient(url: string, fingerprint: string): Promise<{ ok: boolean; error?: string }>;
  chooseFolder(current: string): Promise<string | null>;
  cancelSetup(): Promise<void>;
  status(): Promise<AppStatus>;
  onStatus(cb: (s: AppStatus) => void): void;
  action(a: StatusAction): Promise<void>;
}

interface Window { smartfarm: SmartfarmBridge }
