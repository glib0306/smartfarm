// Response types of the CPS API (/api/cps/*, /api/cps-feed). Measured, predicted, simulated and planned values are
// kept apart in these types the same way the server keeps them apart (SRS 12.5).
export type Id = number;
export type CommState = 'online' | 'late' | 'offline' | 'unknown';
export type Basis = 'measured' | 'predicted' | 'simulated' | 'forecast' | 'planned' | 'mixed';
export type Values = Record<string, number | string | undefined> & { at?: string };

export interface EnvSummary {
  measured: { t_avg_72h: number | null; t_min_72h: number | null; t_max_72h: number | null; rh_avg_72h: number | null; rain_72h: number | null;
    wind_avg_72h: number | null; wind_max_72h: number | null; wet_hours_48h: number };
  forecast: { days: number; t_avg: number | null; t_min: number | null; rh_avg: number | null; rain_days: number;
    daily: Array<{ forecast_date: string; conditions: string; t_max: number; t_min: number; t_avg: number; humidity: number }> };
}

export interface Alarm {
  id: Id; category: string; sensor_id: Id | null; field_id: Id | null; greenhouse_id: Id | null; metric: string | null; severity: string; message: string;
  value: number | null; limit_value: number | null; raised_at: string; last_at: string; occurrences: number; status: string; ack_by: Id | null; ack_at: string | null;
  cleared_at: string | null; note: string | null; sensor_no?: string | null; sensor_name?: string | null; simulated?: number | null; soil_no?: string | null;
  greenhouse_code?: string | null; ack_name?: string | null;
}

export interface Recommendation {
  id: Id; rec_no: string; category: string; fingerprint: string; field_id: Id | null; greenhouse_id: Id | null; sensor_id: Id | null; priority: 'high' | 'medium' | 'low';
  title: string; rationale: string; basis: Basis; method: string; action: string; quantity: number | null; unit: string | null; expected_gain: string | null;
  status: string; created_at: string; refreshed_at: string; valid_until: string | null; decided_by: Id | null; decided_at: string | null; decision_note: string | null;
  soil_no?: string | null; crop?: string | null; greenhouse_code?: string | null; sensor_no?: string | null; decided_by_name?: string | null;
}

export interface CropOverview { crop: string; fields: number; area_ha: number; production_t: number; planned_t: number | null; risk_high: number; dry: number; stages: Record<string, number> }
export interface CpsOverview {
  sensors: { total: number; online: number; late: number; offline: number; unknown: number; simulated: number; out_of_service: number };
  readings_24h: { n: number; ok: number; suspect: number; rejected: number };
  alarms: Alarm[]; recommendations: Recommendation[]; recommendation_counts: Record<string, number>;
  last_run: { run_no: string; made_at: string; n: number } | null; simulations: { n: number; last: string | null };
  weather_now: Values; env: EnvSummary; simulator: { enabled: boolean; ticks: number; last_tick: string | null }; crops: CropOverview[];
}

export interface SensorStatus {
  id: Id; sensor_no: string; name: string; kind: string; protocol: string; address: string | null; poll_s: number; field_id: Id | null; soil_no: string | null;
  greenhouse_id: Id | null; greenhouse_code: string | null; x: number | null; y: number | null; simulated: number; sim_profile: string; status: string; comm_state: CommState;
  last_seen_at: string | null; age_s: number | null; calibration_due: string | null; calibration_overdue: number | null;
  /** 1 when the device has a key of its own (migration 008) */
  has_key?: number;
  latest: Record<string, { value: number; unit: string; at: string }>; readings_24h: { ok: number; suspect: number; rejected: number }; alarms: number;
}
export interface SensorMetric {
  id: Id; metric: string; unit: string; valid_min: number; valid_max: number; max_step: number | null; alarm_low: number | null; alarm_high: number | null; severity: string;
  stats_24h: { n: number; ok: number; suspect: number; rejected: number; avg: number | null; min: number | null; max: number | null } | null;
  latest: { value: number; at: string } | null;
}
export interface SensorDetail {
  id: Id; sensor_no: string; name: string; kind: string; model: string | null; serial_no: string | null; protocol: string; address: string | null; poll_s: number;
  soil_no: string | null; greenhouse_code: string | null; simulated: number; sim_profile: string; status: string; comm_state: CommState; last_seen_at: string | null;
  age_s: number | null; installed_on: string | null; calibrated_on: string | null; calibration_due: string | null; notes: string | null;
  /** 1 when the device has a key of its own (migration 008) */
  has_key?: number;
  metrics: SensorMetric[]; alarms: Alarm[]; rejected: Array<{ metric: string; raw_value: string | null; measured_at: string; received_at: string; quality: string; reason: string | null }>;
}
export interface Reading { id: Id; metric: string; value: number | null; raw_value: string | null; measured_at: string; received_at: string; quality: string; reason: string | null; source: string }
export interface IngestResult { sensor_no: string; accepted: number; suspect: number; rejected: number; duplicates: number; results: Array<{ metric: string; measured_at: string; quality: string; reason?: string | null }> }
export interface SimulatorState { enabled: boolean; running: boolean; ticks: number; generated: number; backfilled: number; last_tick: string | null; started_at: string | null; device_key_set: boolean; devices: number }

export interface SeriesResponse { metric: string; unit: string; hours: number; sensors: string[]; rows: Array<Record<string, number | string>> }
export interface LatestSensor { id: Id; sensor_no: string; name: string; kind: string; comm_state: CommState; simulated: number; field_id: Id | null; greenhouse_id: Id | null;
  x: number | null; y: number | null; at: string; values: Record<string, number>; units: Record<string, string> }
export interface WeatherResponse {
  station: LatestSensor | null; micro: LatestSensor[]; env: EnvSummary;
  daily: Array<{ d: string; conditions: string; t_max: number; t_min: number; t_avg: number; humidity: number; rainfall: number }>;
  forecast: Array<{ d: string; conditions: string; t_max: number; t_min: number; t_avg: number; humidity: number }>;
  micro_spread: Array<{ metric: string; min: number; max: number }>;
}
export interface SoilField { id: Id; soil_no: string; crop: string; area_ha: number; boundary: string | null; x: number; y: number; w: number; h: number; sensor_id: Id | null;
  sensor_no: string | null; comm_state: CommState | null; last_seen_at: string | null; values: Record<string, number>; at: string | null; moisture_change_24h: number | null;
  limits: Record<string, { low: number | null; high: number | null }>; status: string }
export interface Pump { id: Id; name: string; x: number; y: number; status: string; flow_m3h: number; power_kw: number; sensor_id?: Id | null; sensor_no?: string | null;
  measured_flow: number | null; measured_at?: string | null; volume_24h?: number | null }
export interface Canal { id: Id; name: string; canal_type: string; pump_id: Id | null; points: string; capacity_m3h: number }
export interface IrrigationResponse { gauges: LatestSensor[]; pumps: Pump[]; canals: Canal[]; paddy: { fields: number; avg_level_cm: number | null; below_1cm: number } }
export interface Greenhouse { id: Id; code: string; name: string; feature_code: string | null; boundary: string | null; use_for: string | null; area_m2: number | null;
  t_min: number; t_max: number; rh_min: number; rh_max: number; co2_max: number; status: string; state: string; values: Values; sensor_no?: string | null;
  sensor?: { id: Id; sensor_no: string; comm_state: CommState; simulated: number; at: string } | null;
  day?: Record<string, { min: number; max: number; avg: number; in_band_pct: number | null }> }

export interface PestRisk { pest: string; category: string; catalog_id: Id; risk_now: number; risk_7d: number; level: 'low' | 'medium' | 'high'; present: boolean;
  damaged_m2: number; damaged_pct: number; neighbours: string[]; optimum_temp: number; control: string; pesticide: string; dose_per_ha: number; dose_unit: string }
export interface YieldEstimate { value: number; low: number; high: number; unit: string; production_t: number; factors: Record<string, number>; basis: Basis; model: string; potential: number }
export interface FieldState {
  id: Id; soil_no: string; crop: string; cultivar_id: Id; cultivar_name: string; color: string; department_name: string; area_ha: number; grade: number; sowing_date: string;
  das: number; maturity_days: number; progress_pct: number; gdd: number; boundary: string | null; x: number; y: number; w: number; h: number;
  stage_expected: string; stage_recorded: string | null; stage_diff: number | null; stage_status: string;
  survey: { date: string; leaf: number; tiller: number; height: number; spad: number; stage: string } | null;
  performance: number | null; leaf_expected: number | null; tiller_expected: number | null; performance_status: string;
  nutrition: { status: string; n_pct: number | null; p_pct: number | null; k_pct: number | null; spad: number | null; spad_drop: number | null; diag_date: string | null };
  weeds: { coverage_pct: number; species: string; last: string } | null;
  soil: { moisture: number | null; water_level: number | null; soil_temp: number | null; at: string } | null;
  probe: { sensor_no: string; comm_state: CommState; last_seen_at: string | null } | null;
  water_status: string; pest_risk: { level: string; score: number; pest: string } | null; risks: PestRisk[]; disease_indicators: string[];
  yield: YieldEstimate;
  mes_assessment: { expected_yield_t_ha: number; maturity_pct: number; readiness: string; est_harvest_date: string | null; grain_moisture_pct: number | null; lodging_pct: number | null } | null;
  plan: { target_yield_t_ha: number; plan_no: string; vs_plan_pct: number | null } | null;
  harvest_date: string; alarms: number;
}
export interface FieldDetail extends FieldState {
  surveys: Array<{ id: Id; survey_date: string; days_after_sowing: number; leaf_number: number; tiller_number: number; plant_height: number; spad: number; growth_stage: string;
    status: string; notes: string | null; surveyed_by_name: string | null }>;
  nutrients: Array<{ diag_date: string; n_pct: number; p_pct: number; k_pct: number; spad: number; status: string }>;
  weed_surveys: Array<{ survey_date: string; species: string; coverage_pct: number; density_m2: number | null; weed_stage: string | null }>;
  pest_records: Array<{ occurred_on: string; pest_name: string; category: string; individuals: number; damaged_area_m2: number }>;
  soil_series: Array<{ d: string; metric: string; v: number }>;
  predictions: Array<{ made_at: string; kind: string; value: number; low: number | null; high: number | null; unit: string; target_date: string; actual_value: number | null; model: string }>;
}
export interface CropSummary { crop: string; fields: number; area_ha: number; stages: Record<string, number>; performance: number | null; behind: number; nutrition_issues: number;
  weeds_over: number; risk_high: number; risk_medium: number; production_t: number; low_t: number; high_t: number; yield_t_ha: number; planned_t: number | null }
export interface GrowthResponse { fields: FieldState[]; crops: CropSummary[]; env: EnvSummary; plan: { id: Id; plan_no: string; year: number } | null }
export interface PestResponse { env: EnvSummary; risks: Array<PestRisk & { field_id: Id; soil_no: string; crop: string; area_ha: number }>;
  fields: Array<{ id: Id; soil_no: string; crop: string; boundary: string | null; x: number; y: number; w: number; h: number; pest_risk: FieldState['pest_risk']; disease_indicators: string[] }> }

export interface PredictionRun { run_no: string; made_at: string; n: number; fields: number; reconciled: number; kinds: string; made_by: string | null; production_t: number }
export interface Prediction { id: Id; run_no: string; kind: string; field_id: Id | null; crop: string | null; made_at: string; target_date: string | null; model: string; value: number;
  low: number | null; high: number | null; unit: string; detail: string | null; actual_value: number | null; actual_source: string | null; soil_no?: string; area_ha?: number }
export interface Accuracy { models: Array<{ kind: string; model: string; n: number; mae: number | null; mape_pct: number | null; in_band_pct: number | null; hit_rate_pct: number | null }>;
  yield_pairs: Array<{ field_id: Id; soil_no: string; crop: string; made_at: string; target_date: string; value: number; low: number; high: number; actual_value: number; actual_source: string }> }

export interface ScenarioSettings { name: string; weather: string; irrigation: string; n_rate: number | ''; pest_control: string; weeding: boolean }
export interface ScenarioResult { name: string; settings: ScenarioSettings & { n_rate: number }; labels: { weather: string; irrigation: string; pest_control: string };
  production_t: { p10: number; p50: number; p90: number; mean: number }; yield_t_ha: number; water_m3: number; revenue: number; cost: number; margin: number; margin_per_ha: number;
  fields: Array<{ id: Id; soil_no: string; yield_t_ha: number }>; vs_first: { production_pct: number; margin: number } }
export interface ScenarioResponse { crop: string; runs: number; fields: number; area_ha: number; scenarios: ScenarioResult[]; best: string; basis: 'simulated';
  recorded?: SimulationRow; options: ScenarioOptions }
export interface ScenarioOptions { weather: Record<string, { label: string }>; irrigation: Record<string, { label: string }>; pest_control: Record<string, { label: string }> }
export interface SimulationRow { id: Id; sim_no: string; kind: string; title: string; summary?: unknown; production_plan_id?: Id | null; note?: string | null; created_at: string; created_by_name?: string | null }
export interface SimulationFull extends SimulationRow { params: unknown; result: unknown }

export interface TwinField { id: Id; soil_no: string; crop: string; cultivar_name: string; color: string; department_name: string; area_ha: number; grade: number; boundary: string | null;
  x: number; y: number; w: number; h: number; das: number; progress_pct: number; stage: string; stage_status: string; survey: FieldState['survey']; performance: number | null;
  performance_status: string; nutrition: string; weeds_pct: number | null; soil: FieldState['soil']; water_status: string; probe: FieldState['probe'];
  pest_risk: FieldState['pest_risk']; yield: { value: number; low: number; high: number; production_t: number }; plan: FieldState['plan']; harvest_date: string; alarms: number }
export interface TwinSensor { id: Id; sensor_no: string; name: string; kind: string; x: number | null; y: number | null; field_id: Id | null; greenhouse_id: Id | null; pump_id: Id | null;
  simulated: number; status: string; comm_state: CommState; last_seen_at: string | null; values: Values }
export interface Machine { id: Id; equipment_no: string; designation: string; type: string; x: number; y: number; heading: number; speed_kmh: number; status: string; task: string | null;
  recorded_at: string; field_id: Id | null }
export interface TwinResponse { fields: TwinField[]; greenhouses: Greenhouse[]; sensors: TwinSensor[]; canals: Canal[]; pumps: Pump[];
  facilities: Array<{ id: Id; code: string; name: string; kind: string; x: number; y: number; status: string }>;
  features: Array<{ code: string; kind: string; name: string; geometry: string }>; equipment: Machine[];
  reservoir: { sensor_no: string; level_m: number | null; at?: string } | null; env: EnvSummary; counts: { alarms: number; recommendations: number; machines: number } }

export interface CpsFeed {
  basis: Record<string, string>;
  growth: Array<{ crop: string; fields: number; area_ha: number; stages: Record<string, number>; behind: number; performance: number | null }>;
  yield: Array<{ crop: string; predicted_t: number; low_t: number; high_t: number; planned_t: number | null; vs_plan_pct: number | null }>;
  environment: EnvSummary['measured'] & { open_alarms: number; serious_alarms: number; forecast_t_min: number | null; forecast_rain_days: number };
  pest_risk: Array<{ field_id: Id; soil_no: string; crop: string; pest: string; level: string; score: number }>;
  simulations: SimulationRow[]; recommendations: Array<Pick<Recommendation, 'id' | 'rec_no' | 'category' | 'priority' | 'title' | 'action' | 'basis' | 'status' | 'soil_no'>>;
}
