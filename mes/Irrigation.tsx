// Irrigation system: canals and pumps on the farm map with live pump operation.
import React, { useEffect, useState } from 'react';
import { api, post } from '../server/frontend/src/api';
import FarmMap, { MapField, MapMarker } from '../server/frontend/src/components/FarmMap';
import Button from '@mui/material/Button';
import { DataTable, Loading, PageTitle, Panel, StatusPill, notify, notifyError } from '../server/frontend/src/components/ui';

interface IrrField extends MapField { soil_no: string; crop: string; water_level_cm: number | null; moisture_pct: number | null }
interface Pump { id: number; name: string; status: string; x: number; y: number; flow_m3h: number; power_kw: number }
interface Canal { id: number; name: string; points: string; pump_id: number | null; canal_type: string; capacity_m3h: number }
interface IrrigationView { summary: { running: number; total_flow_m3h: number; power_kw: number }; fields: IrrField[]; pumps: Pump[]; canals: Canal[]; can_control?: boolean }

const PUMP_COLORS: Record<string, string> = { running: '#2f9e44', stopped: '#8a9a8f', fault: '#d64545' };

function moistureColor(f: IrrField): string {
  if (f.crop === 'rice') {
    const wl = f.water_level_cm || 0;
    return wl < 3 ? '#b9dcf2' : wl < 6 ? '#7fbde6' : '#4a9bd6';
  }
  const m = f.moisture_pct || 0;
  return m < 28 ? '#e8d9a8' : m < 35 ? '#cfe3a6' : '#9fcf8a';
}

export default function Irrigation() {
  const [d, setD] = useState<IrrigationView | null>(null);
  const load = () => api<IrrigationView>('/farm/irrigation').then(setD).catch(notifyError);
  useEffect(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, []);
  if (!d) return <Loading />;
  const running: Record<number, boolean> = {};
  d.pumps.forEach((p) => { running[p.id] = p.status === 'running'; });
  async function toggle(p: Pump) {
    if (d && !d.can_control) { notify('Switching a pump is an ACS command: it needs the ACS control right'); return; }
    try { await post('/farm/irrigation/pumps/' + p.id + '/toggle'); notify(p.name + (p.status === 'running' ? ' stopped' : ' started')); load(); } catch (e) { notifyError(e); }
  }
  return (
    <div>
      <PageTitle right={<span className="small muted">{d.summary.running} pumps running · {d.summary.total_flow_m3h} m³/h · {d.summary.power_kw} kW</span>}>
        Irrigation system
      </PageTitle>
      <div className="grid g-side-r">
        <Panel title="Irrigation network">
          <FarmMap fields={d.fields} fillFor={moistureColor}
            labelFor={(f) => [f.soil_no, f.crop === 'rice' ? `water ${f.water_level_cm ?? '-'} cm` : `moisture ${f.moisture_pct ?? '-'} %`]}
            legend={[{ color: '#4a9bd6', label: 'Canal (flowing)' }, { color: '#9fb3c1', label: 'Canal (no flow)' }, { color: '#8a6d4f', label: 'Drain' },
              { color: PUMP_COLORS.running, label: 'Pump running', shape: 'circle' }, { color: PUMP_COLORS.stopped, label: 'Pump stopped', shape: 'circle' },
              { color: PUMP_COLORS.fault, label: 'Pump fault', shape: 'circle' }]}>
            {d.canals.map((c) => {
              const pts = c.points.split(';').map((p) => p.split(',').join(' ')).join(' L ');
              const flowing = c.pump_id ? running[c.pump_id] : false;
              const stroke = c.canal_type === 'drain' ? '#8a6d4f' : flowing ? '#4a9bd6' : '#9fb3c1';
              return (
                <path key={c.id} d={'M ' + pts} fill="none" stroke={stroke} strokeWidth={c.canal_type === 'main' ? 8 : c.canal_type === 'drain' ? 5 : 3}
                  className={flowing ? 'flow' : ''} opacity={c.canal_type === 'branch' ? 0.8 : 1}>
                  <title>{c.name} ({c.capacity_m3h} m³/h)</title>
                </path>
              );
            })}
            {d.pumps.map((p) => (
              <MapMarker key={p.id} x={p.x} y={p.y} r={10} strokeWidth={2.5} color={PUMP_COLORS[p.status]} className={p.status === 'fault' ? 'pulse' : ''}
                onClick={() => toggle(p)} title={`${p.name} — ${p.status} (click to start / stop)`} label={p.name.split(' (')[0]}
                icon={p.status === 'running' ? '⟳' : undefined} />
            ))}
          </FarmMap>
        </Panel>
        <Panel title="Pumps">
          <DataTable<Pump> rowKey={(r) => r.id} rows={d.pumps} columns={[
            { key: 'name', label: 'Pump' }, { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status} /> },
            { key: 'flow_m3h', label: 'Flow m³/h', align: 'right' }, { key: 'power_kw', label: 'kW', align: 'right' },
            { key: 'a', label: '', render: (r) => (
              <Button className="btn" disabled={r.status === 'fault' || !d.can_control} title={d.can_control ? undefined : 'Needs the ACS control right'} onClick={() => toggle(r)}>{r.status === 'running' ? 'Stop' : 'Start'}</Button>) }]} />
        </Panel>
      </div>
    </div>
  );
}
