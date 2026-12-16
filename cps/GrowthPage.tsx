// CPS crop growth intelligence (SRS 5.4, CPS-020 .. CPS-027): growth and weed surveys, growth stage analysis,
// nutritional status, weeds, pest risk forecast and disease indicators, growth performance and yield estimates for
// every field, on the bird's-eye photo. Survey data is measured; stage, performance, risk and yield are analysis or
// predictions and are marked as such.
import React, { useState } from 'react';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import FarmMap from '../server/frontend/src/components/FarmMap';
import { DataTable, Loading, Modal, PageTitle, Panel, StatusPill, Tabs } from '../server/frontend/src/components/ui';
import { useApi, useQueryParam } from '../server/frontend/src/components/common';
import { HBars, RegisterTab, useMeta } from '../server/frontend/src/components/kit';
import { BasisBadge, CAT, Dot, LEVEL_COLORS, TimeChart, UserLike, can, n1 } from './cpsKit';
import { FieldDetail, FieldState, GrowthResponse, PestResponse } from './types';

const PERF_COLORS: Record<string, string> = { good: '#2f9e44', fair: '#f2c14e', poor: '#d64545', 'no survey': '#c9d1cc' };
const STAGE_COLORS: Record<string, string> = { behind: '#d64545', 'on track': '#9ccc9c', ahead: '#257de0', 'no survey': '#c9d1cc' };
const NUT_COLORS: Record<string, string> = { sufficient: '#9ccc9c', 'low SPAD': '#f2c14e', deficient: '#d64545', 'no data': '#c9d1cc' };
const FACTOR_LABEL: Record<string, string> = { land_grade: 'Land grade', growth: 'Growth performance', nutrition: 'Nutrition', pests: 'Pest damage', weeds: 'Weeds',
  water: 'Soil water', weather: 'Weather outlook' };

type MapMode = 'stage' | 'performance' | 'nutrition' | 'weeds' | 'risk' | 'yield';
function fill(mode: MapMode, f: FieldState): string {
  if (mode === 'stage') return STAGE_COLORS[f.stage_status] || '#c9d1cc';
  if (mode === 'performance') return PERF_COLORS[f.performance_status] || '#c9d1cc';
  if (mode === 'nutrition') return NUT_COLORS[f.nutrition.status] || '#c9d1cc';
  if (mode === 'weeds') return !f.weeds ? '#e9eeea' : f.weeds.coverage_pct >= 12 ? '#d64545' : f.weeds.coverage_pct >= 6 ? '#f2c14e' : '#9ccc9c';
  if (mode === 'risk') return f.pest_risk ? LEVEL_COLORS[f.pest_risk.level] : '#c9d1cc';
  const v = f.plan ? f.plan.vs_plan_pct : null;
  return v === null ? '#c9d1cc' : v < -15 ? '#c8641f' : v < -5 ? '#f2b28a' : v < 5 ? '#e9eeea' : v < 15 ? '#9cc3ee' : '#257de0';
}
const LEGENDS: Record<MapMode, Array<{ color: string; label: string }>> = {
  stage: Object.keys(STAGE_COLORS).map((k) => ({ color: STAGE_COLORS[k], label: k })),
  performance: [{ color: PERF_COLORS.good, label: '≥ 95 %' }, { color: PERF_COLORS.fair, label: '85–95 %' }, { color: PERF_COLORS.poor, label: '< 85 %' }, { color: PERF_COLORS['no survey'], label: 'no survey' }],
  nutrition: Object.keys(NUT_COLORS).map((k) => ({ color: NUT_COLORS[k], label: k })),
  weeds: [{ color: '#9ccc9c', label: '< 6 % cover' }, { color: '#f2c14e', label: '6–12 %' }, { color: '#d64545', label: '≥ 12 % (act)' }, { color: '#e9eeea', label: 'no survey (30 d)' }],
  risk: [{ color: LEVEL_COLORS.low, label: 'low' }, { color: LEVEL_COLORS.medium, label: 'medium' }, { color: LEVEL_COLORS.high, label: 'high' }],
  yield: [{ color: '#c8641f', label: '> 15 % below plan' }, { color: '#f2b28a', label: '5–15 % below' }, { color: '#e9eeea', label: '±5 %' }, { color: '#9cc3ee', label: '5–15 % above' }, { color: '#257de0', label: '> 15 % above' }]
};

function FieldModal({ id, onClose }: { id: number; onClose: () => void }) {
  const [f] = useApi<FieldDetail>('/cps/growth/fields/' + id);
  if (!f) return <Modal title="Field" onClose={onClose}><Loading /></Modal>;
  const survey = f.surveys.map((s) => ({ t: s.survey_date, leaf: s.leaf_number, tiller: s.tiller_number, spad: s.spad }));
  const soilMetric = f.crop === 'rice' ? 'water_level' : 'soil_moisture';
  const soil = f.soil_series.filter((x) => x.metric === soilMetric).map((x) => ({ t: x.d, v: Math.round(x.v * 10) / 10 }));
  const yp = f.predictions.filter((p) => p.kind === 'yield').slice().reverse().map((p) => ({ t: p.made_at.slice(0, 10), pred: p.value, low: p.low, high: p.high, actual: p.actual_value }));
  return (
    <Modal wide title={'Field ' + f.soil_no + ' · ' + f.cultivar_name + ' · ' + f.area_ha + ' ha'} onClose={onClose}>
      <div className="grid g2">
        <div>
          <h4>Growth surveys <BasisBadge basis="measured" /></h4>
          <TimeChart rows={survey} series={[{ key: 'leaf', label: 'Leaves', color: CAT[0] }, { key: 'tiller', label: 'Tillers', color: CAT[1] }]} height={170} xFmt={(x) => x.slice(5)} />
          <p className="small">Stage {f.survey ? f.survey.stage : '-'} (expected {f.stage_expected} at day {f.das}: <StatusPill status={f.stage_status} />).
            Performance {f.performance === null ? '-' : n1(f.performance) + ' %'}: leaves {f.survey ? f.survey.leaf : '-'} against {n1(f.leaf_expected)} and tillers {f.survey ? f.survey.tiller : '-'} against {n1(f.tiller_expected)} expected from cultivar peers at the same thermal time ({f.gdd} degree-days).</p>
          <h4>{f.crop === 'rice' ? 'Paddy water (cm)' : 'Soil moisture (%)'} · daily mean <BasisBadge basis="measured" /></h4>
          <TimeChart rows={soil} series={[{ key: 'v', label: soilMetric, color: CAT[0] }]} height={130} xFmt={(x) => x.slice(5)} />
        </div>
        <div>
          <h4>Yield estimate <BasisBadge basis="predicted" /></h4>
          <p><b>{f.yield.value} t/ha</b> <span className="muted">({f.yield.low}–{f.yield.high}) · {n1(f.yield.production_t)} t · potential {f.yield.potential} t/ha</span>
            {f.plan && <span> · plan {f.plan.target_yield_t_ha} t/ha <BasisBadge basis="planned" /></span>}</p>
          <HBars rows={Object.keys(f.yield.factors).map((k) => ({ k: FACTOR_LABEL[k] || k, v: f.yield.factors[k] }))} labelKey="k" valueKey="v" max={1.1}
            color={(r) => (Number(r.v) < 0.97 ? '#c8641f' : '#2a78d6')} fmtV={(v) => '× ' + Number(v).toFixed(3)} />
          {f.mes_assessment && <p className="small muted">MES harvest assessment: {f.mes_assessment.expected_yield_t_ha} t/ha, maturity {f.mes_assessment.maturity_pct} %, {f.mes_assessment.readiness}.</p>}
          {yp.length > 1 && <>
            <h4>Prediction history</h4>
            <TimeChart rows={yp} series={[{ key: 'pred', label: 'Predicted t/ha', color: CAT[0], dashed: true }, { key: 'actual', label: 'Measured t/ha', color: CAT[2] }]} height={130} xFmt={(x) => x.slice(5)} />
          </>}
          <h4>Pest and disease risk <BasisBadge basis="predicted" /></h4>
          <DataTable rows={f.risks} rowKey={(r) => r.pest} columns={[
            { key: 'pest', label: 'Pest / disease' }, { key: 'level', label: 'Level', render: (r) => <Dot color={LEVEL_COLORS[r.level]}>{r.level}</Dot> },
            { key: 'risk_now', label: 'Now', align: 'right' }, { key: 'risk_7d', label: '7 days', align: 'right' },
            { key: 'why', label: 'Evidence', render: (r) => <span className="small">{[r.present ? 'present (' + r.damaged_m2 + ' m²)' : '', r.neighbours.length ? 'near ' + r.neighbours.join(', ') : ''].filter(Boolean).join(' · ') || 'weather only'}</span> }]} />
          {f.disease_indicators.length > 0 && <p className="small"><b>Disease indicators:</b> {f.disease_indicators.join('; ')}</p>}
        </div>
      </div>
      <div className="grid g3">
        <div><h4>Nutrient diagnoses</h4><DataTable rows={f.nutrients} maxHeight={160} empty="None" columns={[{ key: 'diag_date', label: 'Date' }, { key: 'n_pct', label: 'N %', align: 'right' },
          { key: 'spad', label: 'SPAD', align: 'right' }, { key: 'status', label: '', render: (x) => <StatusPill status={x.status} /> }]} /></div>
        <div><h4>Weed surveys</h4><DataTable rows={f.weed_surveys} maxHeight={160} empty="None" columns={[{ key: 'survey_date', label: 'Date' }, { key: 'species', label: 'Species' },
          { key: 'coverage_pct', label: 'Cover %', align: 'right' }]} /></div>
        <div><h4>Pest records</h4><DataTable rows={f.pest_records} maxHeight={160} empty="None" columns={[{ key: 'occurred_on', label: 'Date' }, { key: 'pest_name', label: 'Pest' },
          { key: 'damaged_area_m2', label: 'm²', align: 'right' }]} /></div>
      </div>
    </Modal>
  );
}

function FieldsTab({ g, mode, setMode, open }: { g: GrowthResponse; mode: MapMode; setMode: (m: string) => void; open: (id: number) => void }) {
  const [crop, setCrop] = useState('');
  const rows = g.fields.filter((f) => !crop || f.crop === crop);
  return (
    <div>
      <Panel title={<span className="row">Fields by <TextField select value={mode} onChange={(e) => setMode(e.target.value)} inputProps={{ 'aria-label': 'Colouring' }}>
        <MenuItem value="stage">growth stage against expectation</MenuItem><MenuItem value="performance">growth performance</MenuItem><MenuItem value="nutrition">nutritional status</MenuItem>
        <MenuItem value="weeds">weeds</MenuItem><MenuItem value="risk">pest &amp; disease risk</MenuItem><MenuItem value="yield">predicted yield against plan</MenuItem></TextField></span>}
        extra={<span className="small muted">click a field for its analysis</span>}>
        <FarmMap fields={g.fields} fillFor={(f) => fill(mode, f)} fieldOpacity={0.6} featureLabels={false} onFieldClick={(f) => open(f.id)}
          labelFor={(f) => [f.soil_no, mode === 'yield' ? f.yield.value + ' t/ha' : mode === 'performance' && f.performance !== null ? n1(f.performance) + ' %' : mode === 'risk' && f.pest_risk ? f.pest_risk.pest : '']}
          legend={LEGENDS[mode]} />
      </Panel>
      <Panel title="All fields" extra={<TextField select value={crop} onChange={(e) => setCrop(e.target.value)} inputProps={{ 'aria-label': 'Crop' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">Both crops</MenuItem><MenuItem value="rice">Rice</MenuItem><MenuItem value="wheat">Wheat</MenuItem></TextField>}>
        <DataTable rows={rows} rowKey={(f) => f.id} maxHeight={520} onRowClick={(f) => open(f.id)} columns={[
          { key: 'soil_no', label: 'Field' }, { key: 'cultivar_name', label: 'Cultivar' }, { key: 'das', label: 'Day', align: 'right' },
          { key: 'stage', label: 'Stage (expected)', render: (f) => <span>{f.survey ? f.survey.stage : '-'} <span className="small muted">({f.stage_expected})</span></span> },
          { key: 'stage_status', label: '', render: (f) => <StatusPill status={f.stage_status} /> },
          { key: 'performance', label: 'Perf. %', align: 'right', render: (f) => n1(f.performance) },
          { key: 'nutrition', label: 'Nutrition', render: (f) => <StatusPill status={f.nutrition.status} /> },
          { key: 'weeds', label: 'Weeds %', align: 'right', render: (f) => (f.weeds ? f.weeds.coverage_pct : '-') },
          { key: 'risk', label: 'Risk', render: (f) => (f.pest_risk ? <Dot color={LEVEL_COLORS[f.pest_risk.level]}>{f.pest_risk.pest}</Dot> : '-') },
          { key: 'yield', label: 'Yield t/ha', align: 'right', render: (f) => <span title={f.yield.low + ' – ' + f.yield.high}>{f.yield.value}</span> },
          { key: 'plan', label: 'vs plan', align: 'right', render: (f) => (f.plan && f.plan.vs_plan_pct !== null ? (f.plan.vs_plan_pct > 0 ? '+' : '') + f.plan.vs_plan_pct + ' %' : '-') }]} />
      </Panel>
    </div>
  );
}

function StagesTab({ g }: { g: GrowthResponse }) {
  return (
    <div className="grid g2">
      {g.crops.map((c) => {
        const fields = g.fields.filter((f) => f.crop === c.crop);
        return (
          <Panel key={c.crop} title={(c.crop === 'rice' ? 'Rice' : 'Wheat') + ' · growth stages'} extra={<span className="small muted">{c.fields} fields · mean performance {n1(c.performance)} %</span>}>
            <HBars rows={Object.keys(c.stages).map((k) => ({ stage: k, n: c.stages[k] }))} labelKey="stage" valueKey="n" unit="fields" color={c.crop === 'rice' ? CAT[2] : CAT[3]} />
            <h4>Behind the expected stage</h4>
            <DataTable rows={fields.filter((f) => f.stage_status === 'behind')} rowKey={(f) => f.id} empty="None" columns={[
              { key: 'soil_no', label: 'Field' }, { key: 'rec', label: 'Recorded', render: (f) => (f.survey ? f.survey.stage : '-') },
              { key: 'stage_expected', label: 'Expected' }, { key: 'das', label: 'Day', align: 'right' }, { key: 'performance', label: 'Perf. %', align: 'right', render: (f) => n1(f.performance) }]} />
            <p className="small muted">Expected stage from the days after sowing against the cultivar's season length; recorded stage from the latest growth survey.</p>
          </Panel>
        );
      })}
    </div>
  );
}

function NutritionTab({ g }: { g: GrowthResponse }) {
  const rows = g.fields.slice().sort((a, b) => (a.nutrition.spad || 99) - (b.nutrition.spad || 99));
  return (
    <Panel title="Nutritional status" extra={<BasisBadge basis="measured" text="nutrient diagnosis + SPAD" />}>
      <p className="small muted">Deficient: the nutrient diagnosis says so. Low SPAD: leaf chlorophyll (SPAD) under 35, an early sign of nitrogen shortage. SPAD drop compares the last two surveys.</p>
      <DataTable rows={rows} rowKey={(f) => f.id} maxHeight={560} columns={[
        { key: 'soil_no', label: 'Field' }, { key: 'crop', label: 'Crop' }, { key: 'status', label: 'Status', render: (f) => <StatusPill status={f.nutrition.status} /> },
        { key: 'n', label: 'N %', align: 'right', render: (f) => n1(f.nutrition.n_pct) }, { key: 'p', label: 'P %', align: 'right', render: (f) => n1(f.nutrition.p_pct) },
        { key: 'k', label: 'K %', align: 'right', render: (f) => n1(f.nutrition.k_pct) }, { key: 'spad', label: 'SPAD', align: 'right', render: (f) => n1(f.nutrition.spad) },
        { key: 'drop', label: 'SPAD drop', align: 'right', render: (f) => (f.nutrition.spad_drop !== null && f.nutrition.spad_drop > 3 ? <b className="text-bad">{f.nutrition.spad_drop}</b> : n1(f.nutrition.spad_drop)) },
        { key: 'diag_date', label: 'Diagnosed', render: (f) => f.nutrition.diag_date || '-' }]} />
    </Panel>
  );
}

function PestsTab() {
  const [d] = useApi<PestResponse>('/cps/growth/pests');
  const [level, setLevel] = useState('');
  if (!d) return <Loading />;
  const rows = d.risks.filter((r) => (level ? r.level === level : r.level !== 'low'));
  return (
    <div className="grid g-side-r">
      <Panel title="Pest and disease risk by field" extra={<BasisBadge basis="predicted" />}>
        <FarmMap fields={d.fields} fillFor={(f) => (f.pest_risk ? LEVEL_COLORS[f.pest_risk.level] : '#c9d1cc')} fieldOpacity={0.6} featureLabels={false}
          labelFor={(f) => [f.soil_no, f.pest_risk && f.pest_risk.level === 'high' ? f.pest_risk.pest : '']} legend={LEGENDS.risk} />
        <p className="small muted">Organism names are shown on the high-risk fields. Risk = temperature against each organism's optimum, humidity and leaf-wetness hours (measured, 72 h) or the forecast (next 7 days), infestation recorded on the field and on
          neighbouring fields within ~440 m, with the organism's growth and spread rates from the pest catalogue.</p>
      </Panel>
      <div className="stack">
        <Panel title="Conditions">
          <Table className="table" size="small"><TableBody>
            <TableRow><TableCell>Mean air temperature 72 h <BasisBadge basis="measured" /></TableCell><TableCell className="num">{n1(d.env.measured.t_avg_72h)} °C</TableCell></TableRow>
            <TableRow><TableCell>Mean humidity 72 h</TableCell><TableCell className="num">{n1(d.env.measured.rh_avg_72h)} %</TableCell></TableRow>
            <TableRow><TableCell>Hours RH ≥ 90 % (48 h)</TableCell><TableCell className="num">{d.env.measured.wet_hours_48h}</TableCell></TableRow>
            <TableRow><TableCell>Forecast 7 days <BasisBadge basis="forecast" /></TableCell><TableCell className="num">{n1(d.env.forecast.t_avg)} °C · {n1(d.env.forecast.rh_avg)} %</TableCell></TableRow>
          </TableBody></Table>
        </Panel>
        <Panel title="Risks" extra={<TextField select value={level} onChange={(e) => setLevel(e.target.value)} inputProps={{ 'aria-label': 'Level' }} SelectProps={{ displayEmpty: true }}><MenuItem value="">medium and high</MenuItem><MenuItem value="high">high</MenuItem><MenuItem value="medium">medium</MenuItem><MenuItem value="low">low</MenuItem></TextField>}>
          <DataTable rows={rows} rowKey={(r) => r.field_id + r.pest} maxHeight={420} empty="No risk at this level" columns={[
            { key: 'soil_no', label: 'Field' }, { key: 'pest', label: 'Pest / disease', render: (r) => <span>{r.pest} <span className="small muted">{r.category}</span></span> },
            { key: 'level', label: '', render: (r) => <Dot color={LEVEL_COLORS[r.level]}>{r.level}</Dot> },
            { key: 'risk_now', label: 'Now', align: 'right' }, { key: 'risk_7d', label: '7 d', align: 'right' },
            { key: 'present', label: 'Present', render: (r) => (r.present ? r.damaged_m2 + ' m²' : '') }]} />
          <p className="small muted">Sorted by the higher of the risk now and in 7 days.</p>
        </Panel>
      </div>
    </div>
  );
}

function YieldTab({ g, open }: { g: GrowthResponse; open: (id: number) => void }) {
  return (
    <div>
      <div className="grid g2">
        {g.crops.map((c) => (
          <Panel key={c.crop} title={(c.crop === 'rice' ? 'Rice' : 'Wheat') + ' seed production'} extra={<BasisBadge basis="predicted" />}>
            <div className="kpi-row">
              <div className="kpi-card"><span className="l">Predicted</span><span className="v">{n1(c.production_t)}<small> t</small></span></div>
              <div className="kpi-card"><span className="l">Range</span><span className="v">{n1(c.low_t)}–{n1(c.high_t)}<small> t</small></span></div>
              <div className="kpi-card"><span className="l">Mean yield</span><span className="v">{c.yield_t_ha}<small> t/ha</small></span></div>
              <div className={'kpi-card' + (c.planned_t && c.production_t < c.planned_t * 0.95 ? ' kpi-bad' : '')}><span className="l">Plan <BasisBadge basis="planned" /></span>
                <span className="v">{c.planned_t === null ? '-' : n1(c.planned_t)}<small> t</small></span></div>
            </div>
            <HBars rows={g.fields.filter((f) => f.crop === c.crop).sort((a, b) => a.yield.value - b.yield.value).map((f) => ({ soil_no: f.soil_no, v: f.yield.value }))} labelKey="soil_no" valueKey="v"
              fmtV={(v) => Number(v).toFixed(2)} unit="t/ha" />
          </Panel>
        ))}
      </div>
      <Panel title="Yield estimate per field" extra={<span className="small muted">potential × land grade × growth × nutrition × pests × weeds × water × weather</span>}>
        <DataTable rows={g.fields} rowKey={(f) => f.id} maxHeight={480} onRowClick={(f) => open(f.id)} columns={[
          { key: 'soil_no', label: 'Field' }, { key: 'cultivar_name', label: 'Cultivar' }, { key: 'area_ha', label: 'ha', align: 'right' },
          { key: 'y', label: 't/ha', align: 'right', render: (f) => f.yield.value }, { key: 'band', label: 'range', render: (f) => <span className="small muted">{f.yield.low}–{f.yield.high}</span> },
          { key: 't', label: 't', align: 'right', render: (f) => n1(f.yield.production_t) },
          { key: 'limit', label: 'Limiting factors', render: (f) => <span className="small">{Object.keys(f.yield.factors).filter((k) => k !== 'land_grade' && f.yield.factors[k] < 0.98)
            .map((k) => (FACTOR_LABEL[k] || k) + ' ×' + f.yield.factors[k]).join(', ') || '-'}</span> },
          { key: 'plan', label: 'Plan t/ha', align: 'right', render: (f) => (f.plan ? f.plan.target_yield_t_ha : '-') },
          { key: 'mes', label: 'MES assessment', align: 'right', render: (f) => (f.mes_assessment ? f.mes_assessment.expected_yield_t_ha : '-') }]} />
      </Panel>
    </div>
  );
}

export default function GrowthPage({ user }: { user: UserLike }) {
  const [tab, setTab] = useQueryParam('tab', 'fields');
  const [mode, setMode] = useQueryParam('map', 'stage');
  const [field, setField] = useQueryParam('field', '');
  const [g, reload] = useApi<GrowthResponse>('/cps/growth/fields');
  const [meta] = useMeta('/cps/g');
  const mayRecord = can(user, 'cps_survey');
  return (
    <div>
      <PageTitle right={g && g.plan ? <span className="small muted">plan {g.plan.plan_no}</span> : null}>Crop growth intelligence</PageTitle>
      <Tabs tabs={[{ key: 'fields', label: 'Fields' }, { key: 'stages', label: 'Growth stages' }, { key: 'nutrition', label: 'Nutrition' }, { key: 'pests', label: 'Pests & diseases' },
        { key: 'yield', label: 'Performance & yield' }, { key: 'surveys', label: 'Growth surveys' }, { key: 'weeds', label: 'Weed surveys' }]} active={tab} onChange={setTab} />
      {!g ? <Loading text="Analysing the crops ..." /> : <>
        {tab === 'fields' && <FieldsTab g={g} mode={(LEGENDS[mode as MapMode] ? mode : 'stage') as MapMode} setMode={setMode} open={(id) => setField(String(id))} />}
        {tab === 'stages' && <StagesTab g={g} />}
        {tab === 'nutrition' && <NutritionTab g={g} />}
        {tab === 'pests' && <PestsTab />}
        {tab === 'yield' && <YieldTab g={g} open={(id) => setField(String(id))} />}
        {(tab === 'surveys' || tab === 'weeds') && (
          <Panel>
            {!mayRecord && <p className="small muted">Recording surveys needs the "CPS crop surveys" permission.</p>}
            <RegisterTab key={tab} area="/cps/g" reg={tab} meta={meta} onChanged={reload} />
          </Panel>
        )}
      </>}
      {field && <FieldModal id={Number(field)} onClose={() => setField(null)} />}
    </div>
  );
}
