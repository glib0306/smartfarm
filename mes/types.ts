// Shapes of the MES overview endpoints (/api/mes/*, server/backend/mes/routes/views.js).
import { KpiDef, Row } from '../server/frontend/src/components/kit';

export interface FieldOption { id: number; name: string; soil_no: string; crop: string; area_ha: number; cultivar_name: string; department_name: string | null; orders: number }

export interface ProcessStep {
  seq: number; process: string; start: string; end: string; status: 'completed' | 'in progress' | 'planned'; progress: number;
  basis: 'recorded' | 'schedule'; planned_ha: number | null; executed_ha: number | null; material: string | null; equipment_type: string | null; requirements: string | null;
}
export interface ProcessRecord {
  id: number; order_no: string; process: string; order_date: string; status: string; planned_qty: number | null; actual_qty: number | null; unit: string | null;
  quality_result: string | null; workers: number; labor_h: number | null; machines: string | null; machine_h: number | null;
}
export interface ProcessView {
  year: number;
  field: { id: number; name: string; soil_no: string; crop: string; cultivar_name: string; area_ha: number; grade: number; department_name: string | null; sowing_date: string | null };
  progress: number; completed_steps: number; steps: ProcessStep[]; records: ProcessRecord[];
  inputs: { labor_h: number; machine_h: number; water_m3: number | null; materials: Array<{ material: string; unit: string; qty: number }> };
  output: { est_t_ha: number; est_basis: string; est_t: number; harvested_t: number; last_harvest: string | null };
}

export interface ResourceRow { key: string; label: string; allocated: number; available: number | null; unit: string; utilization: number | null; detail: string }
export interface ResourcesView {
  from: string; to: string; resources: ResourceRow[];
  materials: Array<{ name: string; unit: string; qty: number; cost: number }>;
  schedule: Array<{ process: string; start: string; end: string; orders: number; workers: number; machines: number }>;
}

export interface QualityCheck { label: string; value: string; ok: boolean | null }
export interface QualityFactor { key: string; title: string; pass_rate: number | null; checks: QualityCheck[] }
export interface QualityView {
  totals: { inspections: number; pass: number; fail: number; pass_rate: number | null; open_deviations: number };
  factors: QualityFactor[];
  inspections: Array<{ insp_no: string; subject_type: string; inspected_on: string; result: string; notes: string | null; standard: string | null; subject: string }>;
}

export interface LandField {
  id: number; name: string; soil_no: string; crop: string; area_ha: number; grade: number; status: string; paddy: number; soil_texture: string | null;
  cultivar_name: string; department_name: string | null; ph: number | null; om: number | null; n: number | null; p: number | null; k: number | null;
  sample_date: string | null; water_m3: number | null; water_need_m3: number; water_ratio: number | null; measures: string[];
}
export interface LandView {
  days: number;
  totals: { area_ha: number; fields: number; active_ha: number; paddy_ha: number; needing_measures: number };
  soil: { ph: number | null; om: number | null; n: number | null; p: number | null; k: number | null };
  by_grade: Array<{ grade: number; fields: number; ha: number }>;
  by_crop: Array<{ crop: string; ha: number }>;
  features: Array<{ kind: string; n: number }>;
  canals: Array<{ id: number; name: string; canal_type: string; capacity_m3h: number; pump_name: string | null }>;
  sources: Array<{ name: string; kind: string; capacity_m3: number; current_m3: number; delivered_m3: number | null }>;
  fields: LandField[];
}

export interface ReportsOverview { from: string; to: string; kpis: KpiDef[]; reports: Array<{ key: string; title: string }> }
export interface ReportData { key: string; title: string; from: string; to: string; columns: Array<{ key: string; label: string }>; rows: Row[] }

export interface SettingItem { key: string; label: string; type: 'text' | 'time' | 'num'; min?: number; max?: number; value: string | null }
export interface SettingsView { editable: boolean; items: SettingItem[] }
