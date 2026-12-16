// Land management (MES function 7, mock-up "Land Management"): land by grade and crop, soil fertility from the latest
// soil tests, the improvement measures each field needs (lime, organic matter, N/P/K, irrigation), the water delivered to
// each field against its requirement and the water sources and canals that supply it.
// Permissions: irrigation, layout or fulfilment.
import React, { useState } from 'react';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import { DataTable, Loading, PageTitle, Panel } from '../server/frontend/src/components/ui';
import { Choice, Kpi, r1, r2, useApi } from '../server/frontend/src/components/common';
import { HBars } from '../server/frontend/src/components/kit';
import FarmMap from '../server/frontend/src/components/FarmMap';
import { LandField, LandView } from './types';

const DAYS = [{ value: 30, label: 'last 30 days' }, { value: 90, label: 'last 90 days' }, { value: 365, label: 'last 12 months' }];
const n0 = (v: number | null): string => (v === null ? '-' : Math.round(v).toLocaleString());

function WaterCell({ f }: { f: LandField }) {
  if (f.water_ratio === null) return <span className="muted">{n0(f.water_m3)}</span>;
  const cls = f.water_ratio < 0.8 || f.water_ratio > 1.3 ? 'text-bad' : '';
  return <span className={cls} title={n0(f.water_m3) + ' of ' + n0(f.water_need_m3) + ' m³ required'}>{n0(f.water_m3)} ({Math.round(100 * f.water_ratio)} %)</span>;
}

// land grade 1 (best) to 5: one green, dark to light
const GRADE_COLORS = ['#0f5a2a', '#1f7a3e', '#3aa35a', '#7cc58f', '#bfe3c8'];

function LandInfo({ f }: { f: LandField | null }) {
  if (!f) {
    return <Panel title="Land information" className="erp-card"><div className="chart-empty">Click a field on the map for its land record</div></Panel>;
  }
  const rows: Array<[string, string]> = [
    ['Field', f.soil_no + ' · ' + f.name], ['Crop', f.crop + ' · ' + f.cultivar_name], ['Area', r2(f.area_ha) + ' ha'], ['Land grade', String(f.grade)],
    ['Land type', f.paddy ? 'paddy' : 'upland'], ['Soil texture', f.soil_texture || '-'], ['Work team', f.department_name || '-'], ['Status', f.status],
    ['Soil pH / OM', (f.ph === null ? '-' : r1(f.ph)) + ' / ' + (f.om === null ? '-' : r2(f.om) + ' %')],
    ['N / P / K', n0(f.n) + ' / ' + n0(f.p) + ' / ' + n0(f.k) + ' mg/kg'], ['Soil sample', f.sample_date || '-'],
    ['Water (of need)', f.water_m3 === null ? '-' : n0(f.water_m3) + ' / ' + n0(f.water_need_m3) + ' m³']
  ];
  return (
    <Panel title="Land information" className="erp-card">
      <ul className="facts">{rows.map(([l, v]) => <li key={l}><span>{l}</span><b>{v}</b></li>)}</ul>
      {f.measures.length > 0 && <div className="small" style={{ marginTop: 8 }}><b>Measures:</b> {f.measures.join('; ')}</div>}
    </Panel>
  );
}

export default function LandPage() {
  const [days, setDays] = useState('30');
  const [onlyMeasures, setOnlyMeasures] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  const [d] = useApi<LandView>('/mes/land?days=' + days);
  const rows = d ? d.fields.filter((f) => !onlyMeasures || f.measures.length) : [];
  return (
    <div>
      <PageTitle right={<Choice value={days} onChange={setDays} options={DAYS} aria-label="Water period" />}>Land management</PageTitle>
      {!d ? <Loading /> : <>
        <div className="kpi-row">
          <Kpi label="Land area" value={r1(d.totals.area_ha)} unit="ha" sub={d.totals.fields + ' fields · ' + r1(d.totals.paddy_ha) + ' ha paddy'} />
          <Kpi label="Soil pH (avg)" value={d.soil.ph === null ? '-' : r1(d.soil.ph)} tone={d.soil.ph !== null && d.soil.ph >= 5.5 && d.soil.ph <= 7.5 ? 'good' : 'bad'} />
          <Kpi label="Organic matter (avg)" value={d.soil.om === null ? '-' : r2(d.soil.om)} unit="%" tone={d.soil.om !== null && d.soil.om >= 2 ? 'good' : 'bad'} />
          <Kpi label="N / P / K (avg)" value={n0(d.soil.n) + ' / ' + n0(d.soil.p) + ' / ' + n0(d.soil.k)} unit="mg/kg" />
          <Kpi label="Fields needing measures" value={d.totals.needing_measures} tone={d.totals.needing_measures ? 'bad' : 'good'} />
        </div>
        <div className="erp-row">
          <Panel title="Land map (field boundaries, GeoJSON)" className="erp-card span2" extra={<span className="small muted">colour: land grade · click a field</span>}>
            <FarmMap fields={d.fields} height={360} selectedId={sel} onFieldClick={(f) => setSel(f.id)} fillFor={(f) => GRADE_COLORS[(f.grade || 5) - 1]}
              labelFor={(f) => [f.soil_no]} legend={GRADE_COLORS.map((c, i) => ({ color: c, label: 'Grade ' + (i + 1) }))} />
          </Panel>
          <LandInfo f={d.fields.find((x) => x.id === sel) || null} />
        </div>
        <div className="grid g3">
          <Panel title="Area by land grade"><HBars rows={d.by_grade.map((g) => ({ label: 'Grade ' + g.grade + ' (' + g.fields + ' fields)', ha: g.ha }))} labelKey="label" valueKey="ha" unit="ha" /></Panel>
          <Panel title="Area by crop"><HBars rows={d.by_crop} labelKey="crop" valueKey="ha" unit="ha" color={(r) => (r.crop === 'rice' ? '#2a78d6' : '#c9a227')} /></Panel>
          <Panel title={'Water sources (' + DAYS.find((x) => String(x.value) === days)!.label + ')'}>
            <DataTable rows={d.sources} columns={[
              { key: 'name', label: 'Source' },
              { key: 'current_m3', label: 'Stored m³', align: 'right', render: (s) => n0(s.current_m3) + ' / ' + n0(s.capacity_m3) },
              { key: 'delivered_m3', label: 'Delivered m³', align: 'right', render: (s) => n0(s.delivered_m3) }]} />
            <p className="small muted">{d.canals.length} canals and ditches; land-use features on the map: {d.features.map((f) => f.n + ' ' + f.kind).join(', ')}.</p>
          </Panel>
        </div>
        <Panel title="Fields: soil, water and improvement measures" extra={<FormControlLabel className="small" sx={{ m: 0 }} disableTypography label="only fields that need measures"
          control={<Checkbox size="small" checked={onlyMeasures} onChange={(e) => setOnlyMeasures(e.target.checked)} />} />}>
          <DataTable rows={rows} maxHeight={560} columns={[
            { key: 'soil_no', label: 'Field' },
            { key: 'name', label: 'Name' },
            { key: 'crop', label: 'Crop' },
            { key: 'area_ha', label: 'ha', align: 'right', render: (f) => r2(f.area_ha) },
            { key: 'grade', label: 'Grade', align: 'right' },
            { key: 'ph', label: 'pH', align: 'right', render: (f) => (f.ph === null ? '-' : r1(f.ph)) },
            { key: 'om', label: 'OM %', align: 'right', render: (f) => (f.om === null ? '-' : r2(f.om)) },
            { key: 'npk', label: 'N/P/K', align: 'right', render: (f) => n0(f.n) + '/' + n0(f.p) + '/' + n0(f.k) },
            { key: 'water_m3', label: 'Water m³ (of need)', align: 'right', render: (f) => <WaterCell f={f} /> },
            { key: 'measures', label: 'Measures', render: (f) => (f.measures.length ? <ul className="tight">{f.measures.map((m) => <li key={m}>{m}</li>)}</ul> : <span className="text-good">none</span>) }]} />
          <p className="small muted">Measures follow the latest soil test of each field. The water need is the monthly irrigation norm of the crop times the field area.</p>
        </Panel>
      </>}
    </div>
  );
}
