// Pieces shared by the server console screens: status pills, usage meters, log level icons, sizes and uptimes.
import React from 'react';
import { Icon } from '../components/icons';
import { LanAddress, LogLevel } from './screenTypes';

export { bytes } from './BackupPage';

export function uptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number) => (n < 10 ? '0' : '') + n;
  return (d ? d + (d === 1 ? ' day ' : ' days ') : '') + two(h) + ':' + two(m) + ':' + two(Math.floor(s % 60));
}

const PRIVATE = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/;
/** the farm LAN address of the server: a private address, wired or Wi-Fi first (not a VPN) */
export function lanOf(list: LanAddress[]): LanAddress | null {
  const priv = list.filter((a) => PRIVATE.test(a.address));
  return priv.find((a) => /ethernet|wi-?fi|wlan|eth|en\d/i.test(a.interface)) || priv[0] || list[0] || null;
}

const SVC_TEXT: Record<string, string> = { running: 'Running', stopped: 'Stopped', paused: 'Paused', busy: 'Busy', error: 'Error' };
const SVC_TONE: Record<string, string> = { running: 'good', busy: 'good', paused: 'warn', stopped: 'bad', error: 'bad' };
export function SvcPill({ status, text }: { status: string; text?: string }) {
  const tone = SVC_TONE[status] || 'warn';
  return <span className={'srv-pill tone-' + tone}><Icon name={tone === 'good' ? 'check' : 'alert'} size={13} />{text || SVC_TEXT[status] || status}</span>;
}

/** a share of a resource (CPU, memory, disk) with its bar */
export function Meter({ icon, label, pct, sub }: { icon: string; label: string; pct: number | null; sub?: string }) {
  const p = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  const tone = pct === null ? '' : p >= 90 ? ' bad' : p >= 75 ? ' warn' : '';
  return (
    <div className="srv-meter">
      <span className="srv-meter-h"><Icon name={icon} size={24} /><span><span>{label}</span><b>{pct === null ? '-' : Math.round(p) + ' %'}</b></span></span>
      <span className={'srv-bar' + tone}><i style={{ width: p + '%' }} /></span>
      {sub && <small className="muted">{sub}</small>}
    </div>
  );
}

const LEVEL_ICON: Record<LogLevel, string> = { info: 'check', notice: 'info', warning: 'alert', error: 'alert', critical: 'alert' };
export function LevelIcon({ level }: { level: LogLevel }) {
  return <span className={'srv-lvl lvl-' + level} title={level} aria-label={level}><Icon name={LEVEL_ICON[level] || 'info'} size={13} /></span>;
}
export function LevelTag({ level }: { level: LogLevel }) {
  return <span className={'srv-tag lvl-' + level}>{level.toUpperCase()}</span>;
}
