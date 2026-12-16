// Responses of the CPS screens (server/backend/cps/routes/screens.js): GET /api/cps/dashboard and
// GET /api/cps/summary/:area (growth, yield, sources, models, scenarios, reports).
import { SummaryKpi } from '../server/frontend/src/components/AreaOverview';

export type Tone = 'good' | 'bad' | 'warn' | null;
export type SourceStatus = 'ok' | 'late' | 'stale' | 'empty' | string;

/** a field of the farm map with its growth and yield state */
export interface CpsField {
  id: number; soil_no: string; crop: string; cultivar_name: string; color: string; boundary: string | null;
  x: number; y: number; w: number; h: number; area_ha: number;
  stage: string; stage_status: string; performance: number | null; progress_pct: number;
  yield_t_ha: number | null; production_t: number | null; plan_t_ha: number | null; vs_plan_pct: number | null;
  pest: string | null; alarms: number;
}

/** the growth state of one field (the one asked for with ?field=, else the last surveyed) */
export interface FocusField {
  id: number; soil_no: string; crop: string; cultivar_name: string; area_ha: number; das: number; maturity_days: number;
  progress_pct: number; stage: string; stages: string[]; stage_index: number; next_stage: string | null; next_in_days: number | null;
  stage_status: string; performance: number | null;
  survey: { date: string; leaf: number; tiller: number; height: number; spad: number; stage: string } | null;
  growth: { leaf_now: number; leaf_forecast: number; date: string; made_at: string } | null;
  yield: { value: number | null; low: number | null; high: number | null };
  plan_t_ha: number | null; harvest_date: string | null;
}

export interface InputGroup { key: string; label: string; desc: string; status: SourceStatus; last: string | null; records: number; sources: string[] }
export interface CropYield { crop: string; area_ha: number; plan_t: number; simulated_t: number; difference_t?: number; difference_pct?: number | null }

export interface CpsDashboard {
  date: string; plan_no: string | null;
  kpis: SummaryKpi[];
  fields: CpsField[];
  focus: FocusField | null;
  yield_by_crop: CropYield[];
  totals: { plan_t: number; simulated_t: number; difference_t: number; difference_pct: number | null };
  inputs: InputGroup[];
  status: Array<{ key: string; label: string; state: string; tone: Tone; detail: string }>;
}

export interface GrowthSummary {
  kpis: SummaryKpi[];
  stages: Array<{ label: string; value: number }>;
  spad: { labels: string[]; series: Array<{ label: string; values: Array<number | null> }> };
  crops: Array<{
    crop: string; fields: number; area_ha: number; performance: number | null; stage: string; progress_pct: number;
    on_track: number; behind: number; ahead: number; plan_t: number; simulated_t: number;
    leaf_now: number | null; leaf_forecast: number | null; leaf_change_pct: number | null; forecast_date: string | null;
  }>;
  fields: CpsField[];
  focus: FocusField | null;
}

export interface Scenario {
  key: string; name: string; conditions: string;
  labels: { weather: string; irrigation: string; pest_control: string };
  production_t: { p10: number; p50: number; p90: number; mean: number };
  yield_t_ha: number; water_m3: number; cost: number; revenue: number; margin: number; vs_base_pct: number;
  settings: Record<string, unknown>;
}
export interface ScenarioSet { area_ha: number; fields: number; runs: number; scenarios: Scenario[] }

export interface YieldSummary {
  plan_no: string | null;
  kpis: SummaryKpi[];
  crops: CropYield[];
  total: CropYield & { area_ha: number };
  fields: CpsField[];
  by_field: Array<{ field: string; crop: string; plan_t_ha: number | null; simulated_t_ha: number | null }>;
  inputs: InputGroup[];
  scenarios: ScenarioSet;
}

export interface SourceRow { key: string; group: string; name: string; table: string; records: number; last: string | null; last_24h: number; age_h: number | null; expected_h: number; status: SourceStatus }
export interface SourcesSummary {
  groups: InputGroup[];
  list: SourceRow[];
  sensors: Array<{ kind: string; sensors: number; online: number; simulated: number; last: string | null }>;
  reading_quality: Array<{ quality: string; readings: number }>;
  coverage: Array<{ key: string; label: string; pct: number }>;
  fields: CpsField[];
  recent: {
    field: string; field_id: number; crop: string;
    environment: Record<string, number | string | null> | null;
    soil: Record<string, number | string | null> | null;
    survey: FocusField['survey'];
    sensor: { sensor_no: string; comm_state: string; last_seen_at: string | null; poll_s: number } | null;
  } | null;
}

export interface ScoreRow { n: number; r2: number | null; rmse: number | null; mae: number | null; mape: number | null; bias: number | null; coverage: number | null; mean_actual: number | null }
export interface ModelsSummary {
  kpis: SummaryKpi[];
  crops: Array<ScoreRow & { crop: string }>;
  overall: ScoreRow;
  points: Array<{ field: string; crop: string; predicted: number; actual: number; date: string }>;
  monthly: Array<{ month: string; predicted: number; actual: number; n: number }>;
  factors: Array<{ key: string; label: string; mean: number | null; min: number | null }>;
  inputs: InputGroup[];
}

export interface ScenariosSummary extends ScenarioSet {
  kpis: SummaryKpi[];
  base: string; best: string; recommended: string;
  saved: Array<{ id: number; sim_no: string; kind: string; title: string; created_at: string; created_by: string | null }>;
}

export interface ReportsSummary {
  from: string; to: string;
  kinds: Array<{ key: string; title: string; rows: number }>;
  kpis: SummaryKpi[];
  monthly: ModelsSummary['monthly'];
}
