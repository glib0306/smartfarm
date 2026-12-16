// Power management: consumption status (monthly / 10-day / weekly tabs) and power system status diagram.
import React, { useEffect, useState } from 'react';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../server/frontend/src/api';
import FarmMap, { MapMarker, useMapView } from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Option, PageTitle, Panel, Row, Select, StatusPill, Tabs, color, notifyError } from '../server/frontend/src/components/ui';

interface Consumption { rows: Row[]; series: Array<{ key: string; name: string }> }
interface PowerOptions { departments: Array<{ id: number; name: string }>; stations: Array<{ id: number; name: string }> }
interface Station { id: number; name: string; type: string; x: number; y: number; status: string; department_name: string | null; load_kw: number; capacity_kw: number; utilisation: number; kwh_today: number }
interface PowerLine { id: number; from_station: number; to_station: number; status: string; voltage_kv: number }
interface PowerSystemView { totals: { load_kw: number; capacity_kw: number; faults: number }; stations: Station[]; lines: PowerLine[]; proposals: Row[] }

function ConsumptionChart({ data }: { data: Consumption | null }) {
  if (!data) return <Loading />;
  return (
    <ResponsiveContainer width="100%" height={420}>
      <BarChart data={data.rows} margin={{ top: 10, right: 10, left: 10, bottom: 0 }}>
        <CartesianGrid stroke="#e3e8e4" vertical={false} />
        <XAxis dataKey="label" />
        <YAxis tickFormatter={(v: number) => (v >= 1000 ? (v / 1000).toFixed(0) + 'k' : String(v))} unit=" kWh" width={80} />
        <Tooltip formatter={(v: number | string) => v.toLocaleString() + ' kWh'} />
        <Legend />
        {data.series.map((s, i) => <Bar key={s.key} dataKey={s.key} name={s.name} fill={color(i)} />)}
      </BarChart>
    </ResponsiveContainer>
  );
}

export function PowerConsumption() {
  const [tab, setTab] = useState('monthly');
  const [opts, setOpts] = useState<PowerOptions | null>(null);
  const [dept, setDept] = useState('all');
  const [stations, setStations] = useState<number[]>([]);
  const [data, setData] = useState<Consumption | null>(null);
  useEffect(() => { api<PowerOptions>('/power/options').then(setOpts).catch(notifyError); }, []);
  useEffect(() => {
    setData(null);
    const q = tab === 'tenday' ? 'stations=' + (stations.length ? stations.join(',') : 'all') : 'department_id=' + dept;
    api<Consumption>(`/power/consumption?mode=${tab}&${q}`).then(setData).catch(notifyError);
  }, [tab, dept, stations]);
  if (!opts) return <Loading />;
  const deptSel = <Select label="Department" value={dept} onChange={setDept}
    options={([{ value: 'all', label: 'All' }] as Option[]).concat(opts.departments.map((d) => ({ value: d.id, label: d.name })))} />;
  return (
    <div>
      <PageTitle>Power consumption status</PageTitle>
      <Panel>
        <Tabs tabs={[{ key: 'monthly', label: 'Monthly' }, { key: 'tenday', label: '10-day' }, { key: 'weekly', label: 'Weekly' }]} active={tab} onChange={setTab} />
        <div className="row" style={{ marginBottom: 8 }}>
          {tab === 'tenday' ? (
            <div className="row">
              <span className="small muted">Stations:</span>
              <FormControlLabel className="field-inline" disableTypography sx={{ m: 0 }} label="All"
                control={<Checkbox size="small" sx={{ p: 0.25 }} checked={!stations.length} onChange={() => setStations([])} />} />
              {opts.stations.map((s) => (
                <FormControlLabel key={s.id} className="field-inline" disableTypography sx={{ m: 0 }} label={s.name}
                  control={<Checkbox size="small" sx={{ p: 0.25 }} checked={stations.indexOf(s.id) >= 0}
                    onChange={(e) => setStations(e.target.checked ? stations.concat(s.id) : stations.filter((x) => x !== s.id))} />} />
              ))}
            </div>
          ) : deptSel}
        </div>
        <ConsumptionChart data={data} />
      </Panel>
    </div>
  );
}

function PowerLineLabel({ a, b, text }: { a: { x: number; y: number }; b: { x: number; y: number }; text: string }) {
  const { k } = useMapView();
  return <text x={(a.x + b.x) / 2 + 5 * k} y={(a.y + b.y) / 2 - 5 * k} className="sub">{text}</text>;
}

const TYPE_ICON: Record<string, string> = { substation: '⚡', transformer: '🔌', pump: '💧', building: '🏢', dryer: '🏭' };

export function PowerSystem() {
  const [d, setD] = useState<PowerSystemView | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  useEffect(() => {
    const load = () => api<PowerSystemView>('/power/system').then(setD).catch(notifyError);
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, []);
  if (!d) return <Loading />;
  const byId: Record<number, Station> = {};
  d.stations.forEach((s) => { byId[s.id] = s; });
  const s = sel ? byId[sel] : null;
  return (
    <div>
      <PageTitle right={<span className="small muted">Load {Math.round(d.totals.load_kw)} / {Math.round(d.totals.capacity_kw)} kW · faults {d.totals.faults}</span>}>
        Power system status
      </PageTitle>
      <div className="grid g-side-r">
        <Panel title="Power system diagram">
          <FarmMap fields={[]} legend={[{ color: '#2f9e44', label: 'Normal' }, { color: '#d64545', label: 'Abnormal / fault' }]}>
            {d.lines.map((l) => {
              const a = byId[l.from_station];
              const b = byId[l.to_station];
              const ok = l.status === 'normal';
              return (
                <g key={l.id}>
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={ok ? '#4be36a' : '#ff5a5a'} strokeWidth={l.voltage_kv > 1 ? 4 : 2.5}
                    className={ok ? 'flow' : 'pulse'} />
                  <PowerLineLabel a={a} b={b} text={l.voltage_kv + ' kV'} />
                </g>
              );
            })}
            {d.stations.map((st) => {
              const ok = st.status === 'normal';
              return (
                <MapMarker key={st.id} x={st.x} y={st.y} r={sel === st.id ? 14 : 11} strokeWidth={2.5} color={ok ? '#2f9e44' : '#d64545'}
                  stroke={sel === st.id ? '#ffe066' : '#fff'} className={ok ? '' : 'pulse'} icon={TYPE_ICON[st.type] || '•'}
                  onClick={() => setSel(st.id)} title={`${st.name} — ${st.status}`}
                  label={sel === st.id || st.type === 'substation' ? st.name : undefined} />
              );
            })}
          </FarmMap>
        </Panel>
        <div className="grid" style={{ alignContent: 'start' }}>
          <Panel title="Station details">
            {s ? (
              <div className="grid" style={{ gridTemplateColumns: 'auto 1fr', gap: '4px 12px' }}>
                <span className="muted">Name</span><span>{s.name}</span>
                <span className="muted">Type</span><span>{s.type}</span>
                <span className="muted">Department</span><span>{s.department_name}</span>
                <span className="muted">Status</span><span><StatusPill status={s.status} /></span>
                <span className="muted">Load / capacity</span><span>{s.load_kw} / {s.capacity_kw} kW ({s.utilisation}%)</span>
                <span className="muted">Energy today</span><span>{s.kwh_today} kWh</span>
              </div>
            ) : <span className="small muted">Click a node in the diagram.</span>}
          </Panel>
          <Panel title="Distribution analysis (load transfer proposals)">
            <DataTable rows={d.proposals} empty="No transfers needed" columns={[
              { key: 'from', label: 'From' }, { key: 'to', label: 'To' }, { key: 'kw', label: 'kW', align: 'right' }, { key: 'reason', label: 'Reason' }]} />
          </Panel>
          <Panel title="Utilisation">
            <DataTable<Station> rows={d.stations} rowKey={(r) => r.id} onRowClick={(r) => setSel(r.id)} selectedKey={sel === null ? undefined : sel} columns={[
              { key: 'name', label: 'Station' }, { key: 'utilisation', label: 'Load %', align: 'right' },
              { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status} /> }]} />
          </Panel>
        </div>
      </div>
    </div>
  );
}
