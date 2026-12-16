// Server console, Security > Offline Devices: the phones and tablets registered for offline field work (MES /mes/field,
// SAD 8) with their last synchronisation, and the log of the operations they sent. A lost or stolen device is withdrawn
// here; it can then neither fetch work nor send any.
import React, { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import { api, post } from '../api';
import { DataTable, Loading, Panel, notify, notifyError } from '../components/ui';

interface SyncDevice {
  id: string; name: string; platform: string | null; registered_at: string; last_sync_at: string | null; revoked_at: string | null;
  registered_by_name: string | null; last_user_name: string | null; ops: number; rejected: number;
}
interface SyncOp {
  op_id: string; device_name: string; user_name: string | null; kind: string; target: string | null; recorded_at: string; received_at: string;
  status: string; http_status: number | null; attempts: number; error: string | null;
}
const PILL: Record<string, string> = { applied: 'pill-ok', rejected: 'pill-fail', failed: 'pill-warning', applying: 'pill-unknown', unknown: 'pill-warning' };

export default function SyncDevicesPage() {
  const [devices, setDevices] = useState<SyncDevice[] | null>(null);
  const [ops, setOps] = useState<SyncOp[]>([]);
  const [only, setOnly] = useState<string>('');
  const load = () => Promise.all([api<SyncDevice[]>('/sync/devices'), api<SyncOp[]>('/sync/ops?limit=300' + (only ? '&status=' + only : ''))])
    .then(([d, o]) => { setDevices(d); setOps(o); }).catch(notifyError);
  useEffect(() => { load(); }, [only]); // eslint-disable-line react-hooks/exhaustive-deps

  async function revoke(d: SyncDevice) {
    if (!window.confirm('Withdraw "' + d.name + '" from offline work? It can no longer fetch or send work; what it still holds stays on it.')) return;
    try { await post('/sync/devices/' + d.id + '/revoke'); notify(d.name + ' withdrawn'); load(); } catch (e) { notifyError(e); }
  }
  if (!devices) return <Loading />;
  return (
    <div>
      <div className="info-box">Phones and tablets register themselves in MES &gt; Production Daily &gt; Field Work (offline). Each has its own key; the server keeps only its hash.
        Every operation a device sends is applied once through the same rules as the screens, and logged here.</div>
      <Panel title={'Registered devices (' + devices.filter((d) => !d.revoked_at).length + ' active)'}>
        <DataTable<SyncDevice> rowKey={(d) => d.id} rows={devices} empty="No device registered for offline work" columns={[
          { key: 'name', label: 'Device' },
          { key: 'registered_by_name', label: 'Registered by', render: (d) => (d.registered_by_name || '') + ' · ' + String(d.registered_at).slice(0, 16) },
          { key: 'last_sync_at', label: 'Last synchronised', render: (d) => (d.last_sync_at ? String(d.last_sync_at).slice(0, 16) + (d.last_user_name ? ' · ' + d.last_user_name : '') : 'never') },
          { key: 'ops', label: 'Operations', render: (d) => d.ops + (d.rejected ? ' (' + d.rejected + ' refused)' : '') },
          { key: 'revoked_at', label: 'State', render: (d) => <Chip size="small" className={d.revoked_at ? 'pill-fail' : 'pill-ok'} label={d.revoked_at ? 'withdrawn ' + String(d.revoked_at).slice(0, 10) : 'active'} /> },
          { key: 'a', label: '', render: (d) => (d.revoked_at ? null : <Button className="btn" onClick={() => revoke(d)}>Withdraw</Button>) }
        ]} />
      </Panel>
      <Panel title="Synchronisation log" extra={
        <span className="row" style={{ gap: 6 }}>
          {['', 'applied', 'rejected', 'failed', 'unknown'].map((s) => <Button key={s || 'all'} className={'btn' + (only === s ? ' btn-primary' : '')} variant={only === s ? 'contained' : 'outlined'} onClick={() => setOnly(s)}>{s || 'all'}</Button>)}
        </span>}>
        <DataTable<SyncOp> rowKey={(o) => o.op_id} rows={ops} maxHeight={480} empty="No operation received" columns={[
          { key: 'recorded_at', label: 'Recorded', render: (o) => String(o.recorded_at).slice(0, 19) },
          { key: 'received_at', label: 'Received', render: (o) => String(o.received_at).slice(0, 19) },
          { key: 'device_name', label: 'Device' }, { key: 'user_name', label: 'User' }, { key: 'kind', label: 'Operation' },
          { key: 'target', label: 'Endpoint' },
          { key: 'status', label: 'Result', render: (o) => <Chip size="small" className={PILL[o.status] || 'pill-unknown'} label={o.status + (o.http_status ? ' ' + o.http_status : '')} /> },
          { key: 'error', label: 'Reason', render: (o) => o.error || '' }
        ]} />
      </Panel>
    </div>
  );
}
