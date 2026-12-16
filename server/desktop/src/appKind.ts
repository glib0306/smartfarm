// Which of the four SmartFarm desktop apps this is: SmartFarm ERP, MES, CPS or Server. One desktop source builds all four;
// tools/build-desktop.js writes "smartfarmApp" into each app's package.json. In development: SMARTFARM_APP=erp|mes|cps|server
// (npm run desktop -- defaults to the server app).
import * as fs from 'fs';
import * as path from 'path';

export type AppKind = 'erp' | 'mes' | 'cps' | 'server';
export const KINDS: AppKind[] = ['erp', 'mes', 'cps', 'server'];

export interface AppInfo {
  kind: AppKind;
  /** product name: window title, About, the installer */
  name: string;
  /** what the app is for, one line */
  about: string;
  /** the page of the SmartFarm server the window opens */
  start: string;
  /** window background while loading (the app's accent colour) */
  color: string;
}

const INFO: Record<AppKind, Omit<AppInfo, 'kind'>> = {
  erp: { name: 'SmartFarm ERP', about: 'Seed farm resource planning: crops, seasons, plans, purchasing, sales, finance.', start: '/erp/', color: '#2563eb' },
  mes: { name: 'SmartFarm MES', about: 'Seed production execution: annual to 5-day plans, work orders, daily reports, quality.', start: '/mes/', color: '#1f9d4c' },
  cps: { name: 'SmartFarm CPS', about: 'Cyber-physical farm: sensors, crop growth, models and the farm map.', start: '/cps/', color: '#7c3aed' },
  server: { name: 'SmartFarm Server', about: 'The farm server console: users, devices, backups, system settings.', start: '/', color: '#0d9488' }
};

function fromPackage(): string | undefined {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).smartfarmApp; } catch (e) { return undefined; }
}

export function appKind(): AppKind {
  const k = String(process.env.SMARTFARM_APP || fromPackage() || 'server').toLowerCase();
  return (KINDS as string[]).indexOf(k) >= 0 ? (k as AppKind) : 'server';
}

export function appInfo(kind: AppKind = appKind()): AppInfo { return { kind, ...INFO[kind] }; }
