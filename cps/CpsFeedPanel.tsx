// What CPS reports to ERP/MES (SRS 12.4) on the integrated dashboard: predicted production against the plan, growth,
// field environment, pest risk and the open recommendations. Read from /api/cps-feed, open to every signed-in user.
import React from 'react';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import { Link } from 'react-router-dom';
import { Panel } from '../server/frontend/src/components/ui';
import { useApi } from '../server/frontend/src/components/common';
import { BasisBadge, Dot, LEVEL_COLORS, PRIORITY_COLORS, n1 } from './cpsKit';
import { CpsFeed } from './types';

export default function CpsFeedPanel({ linkable }: { linkable: boolean }) {
  const [f] = useApi<CpsFeed>('/cps-feed');
  if (!f) return null;
  const e = f.environment;
  const more = (to: string, text: string) => (linkable ? <Link className="small" to={to}>{text} ›</Link> : null);
  return (
    <div className="grid g3" style={{ marginTop: 12 }}>
      <Panel title="CPS · seed production outlook" extra={<BasisBadge basis="predicted" />}>
        <Table className="table" size="small"><TableBody>
          {f.yield.map((y) => (
            <TableRow key={y.crop}><TableCell>{y.crop === 'rice' ? 'Rice' : 'Wheat'}</TableCell>
              <TableCell className="num"><b>{n1(y.predicted_t)} t</b> <span className="small muted">({n1(y.low_t)}–{n1(y.high_t)})</span></TableCell>
              <TableCell className="num small">{y.planned_t === null ? '' : 'plan ' + n1(y.planned_t) + ' t'}</TableCell>
              <TableCell className="num small">{y.vs_plan_pct === null ? '' : (y.vs_plan_pct > 0 ? '+' : '') + y.vs_plan_pct + ' %'}</TableCell></TableRow>
          ))}
          {f.growth.map((g) => (
            <TableRow key={'g' + g.crop}><TableCell className="small muted">{g.crop} growth</TableCell>
              <TableCell className="small" colSpan={3}>{g.fields} fields · performance {n1(g.performance)} % · {g.behind} behind the expected stage</TableCell></TableRow>
          ))}
        </TableBody></Table>
        {more('/cps/crops?page=monitoring&tab=yield', 'Crop growth')}
      </Panel>
      <Panel title="CPS · field environment (72 h)" extra={<BasisBadge basis="measured" />}>
        <Table className="table" size="small"><TableBody>
          <TableRow><TableCell>Air temperature</TableCell><TableCell className="num">{n1(e.t_avg_72h)} °C <span className="small muted">({n1(e.t_min_72h)} – {n1(e.t_max_72h)})</span></TableCell></TableRow>
          <TableRow><TableCell>Humidity · rain</TableCell><TableCell className="num">{n1(e.rh_avg_72h)} % · {n1(e.rain_72h)} mm</TableCell></TableRow>
          <TableRow><TableCell>Forecast minimum <BasisBadge basis="forecast" /></TableCell><TableCell className="num">{n1(e.forecast_t_min)} °C · {e.forecast_rain_days} rain days</TableCell></TableRow>
          <TableRow><TableCell>Sensor alarms</TableCell><TableCell className="num">{e.open_alarms}{e.serious_alarms ? <b className="text-bad"> ({e.serious_alarms} serious)</b> : ''}</TableCell></TableRow>
        </TableBody></Table>
        {f.pest_risk.length > 0 && <p className="small">High pest risk: {f.pest_risk.slice(0, 6).map((p) => (
          <Dot key={p.field_id + p.pest} color={LEVEL_COLORS[p.level]}>{p.soil_no} {p.pest}</Dot>)).reduce<React.ReactNode[]>((a, x, i) => (i ? a.concat([' ', x]) : [x]), [])}</p>}
        {more('/cps/environment', 'Environment')}
      </Panel>
      <Panel title={'CPS · recommendations (' + f.recommendations.length + ')'} extra={<span className="small muted">advice only, no equipment is switched</span>}>
        {f.recommendations.length === 0 ? <div className="muted small">Nothing to act on.</div> : (
          <Table className="table" size="small"><TableBody>
            {f.recommendations.slice(0, 6).map((r) => (
              <TableRow key={r.id}><TableCell style={{ width: 70 }}><Dot color={PRIORITY_COLORS[r.priority]}>{r.priority}</Dot></TableCell>
                <TableCell className="small">{linkable ? <Link to={'/cps/decision?rec=' + r.id}>{r.title}</Link> : r.title}</TableCell></TableRow>
            ))}
          </TableBody></Table>
        )}
        {more('/cps/decision', 'Decision support')}
      </Panel>
    </div>
  );
}
