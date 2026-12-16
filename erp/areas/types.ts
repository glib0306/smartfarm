// Response types of the phase 4 ERP area endpoints (server/routes/erp/<area>.js). Dates are 'YYYY-MM-DD' strings
// (the database connection returns dates as strings); amounts are plain numbers in the farm's currency.
import { KpiDef, ReportTableDef, Row } from '../../server/frontend/src/components/kit';

export type Id = number;
export type Day = string;

/** The logged-in user as the shell passes it to the pages. */
export interface User { id: Id; username: string; full_name?: string; role: 'admin' | 'manager' | 'operator' | 'farmer' | string; department_level?: number; permissions?: string[] }

// ------------------------------------------------------------------ HR
export interface HrOverview {
  kpi: { employees: number; households: number; labour_capable: number; attendance_pct: number; hours_30d: number; expiring: number; incidents_30d: number };
  by_department: Array<{ id: Id; name: string; people: number; active: number; grade: number }>;
  grades: Array<{ grade: number; n: number }>;
  expiring: Array<{ id: Id; employee_id: Id; qualification: string; category: string; issued_on: Day; expires_on: Day; issuer: string; full_name: string }>;
  trainings: Array<{ id: Id; code: string; title: string; topic: string; start_date: Day; end_date: Day; hours: number; trainer: string; location: string; status: string; attendees: number }>;
  incidents: Array<{ id: Id; record_date: Day; employee_id: Id | null; department_id: Id | null; kind: string; description: string; severity: string; action_taken: string; full_name: string | null }>;
}
export interface LabourGroup { key: string | number; label: string; hours: number; people: number }
export interface HrLabour { from: Day; to: Day; total_hours: number; by_department: LabourGroup[]; by_process: LabourGroup[]; by_crop: LabourGroup[]; by_day: Array<{ date: Day; hours: number }> }
export interface HrUtilisation {
  from: Day; to: Day; workdays: number; hours_per_day: number;
  employees: Array<{ id: Id; employee_no: string; full_name: string; department_id: Id; department_name: string; skill_grade: number; position: string; present: number; absent: number;
    excused: number; hours: number; available_days: number; utilisation_pct: number }>;
  by_department: Array<{ department_id: Id; department_name: string; people: number; hours: number; capacity: number; utilisation_pct: number }>;
}
export interface PayLine { employee_id: Id; employee_no: string; full_name: string; department_name: string; skill_grade: number; settled: boolean; workdays: number; hours: number;
  work_points: number; point_value: number; base_amount: number; bonus: number; amount: number }
export interface HrPay { period: string; from: Day; to: Day; point_value: number; grade_factors: number[]; settled: boolean; lines: PayLine[]; total: number; hours: number }
export interface EmployeeCardData {
  id: Id; employee_no: string; full_name: string; department_name: string; position: string; hire_date: Day; skill_grade: number; status: string;
  household_no: string | null; head_name: string | null; username: string | null;
  qualifications: Array<{ id: Id; qualification: string; category: string; issued_on: Day; expires_on: Day | null; issuer: string }>;
  skills: Array<{ id: Id; assessed_on: Day; skill: string; score: number; grade: number; notes: string; assessor_name: string }>;
  trainings: Array<{ id: Id; title: string; start_date: Day }>;
  safety: Array<{ id: Id; record_date: Day; kind: string; description: string }>;
  pay: Array<{ period: string; workdays: number; hours: number; work_points: number; amount: number }>;
  attendance: Array<{ month: string; present: number; other: number; hours: number }>;
}

// ------------------------------------------------------------------ TM
export interface TmProject { id: Id; code: string; title: string; leader_name: string; end_date: Day; budget: number; spent: number; progress_pct: number; status: string;
  time_pct: number; behind: boolean; over_budget: boolean }
export interface TmOverview {
  kpi: { plans: number; active_projects: number; behind: number; budget: number; spent: number; documents: number; adopted_ha: number };
  plans: Array<{ id: Id; plan_no: string; title: string; status: string; projects: number }>;
  projects: TmProject[];
  documents: Array<{ doc_type: string; n: number; current: number }>;
  results: Array<{ result_type: string; n: number; adopted: number; area: number }>;
}
export interface TmImplementation {
  technologies: Array<{ id: Id; code: string; version: string; title: string; crop: string; reviews: number; area_ha: number; yield_effect_pct: number; cost_effect_total: number;
    effective: number; partly: number; ineffective: number }>;
  reviews: Array<{ id: Id; review_date: Day; doc_code: string; area_ha: number; yield_effect_pct: number; assessment: string }>;
  trials: Array<{ code: string; title: string; soil_no: string; year: number; t_ha: number; farm_t_ha: number; effect_pct: number }>;
}
export interface TmDocVersion { id: Id; version: string; title: string; issued_on: Day; owner_name: string; status: string }

// ------------------------------------------------------------------ WM
export interface WaterSource { id: Id; code: string; name: string; kind: string; capacity_m3: number; current_m3: number; safe_yield_m3h: number; x: number; y: number; status: string }
export interface WaterField { id: Id; soil_no: string; crop: string; area_ha: number; x: number; y: number; w: number; h: number; department_name: string; required_m3: number;
  allocated_m3: number; delivered_m3: number; water_level_cm: number | null; moisture_pct: number | null; measured_at: string | null;
  schedule: { start_date: Day; end_date: Day; depth_mm: number; interval_days: number } | null; coverage_pct: number | null; state: 'ok' | 'short' | 'dry' | 'no_need' }
export interface WmMap {
  sources: WaterSource[];
  pumps: Array<{ id: Id; name: string; x: number; y: number; status: string; flow_m3h: number }>;
  canals: Array<{ id: Id; name: string; canal_type: string; points: Array<[number, number]>; capacity_m3h: number }>;
  facilities: Array<{ id: Id; code: string; name: string; kind: string; x: number; y: number; status: string }>;
  fields: WaterField[];
}
export interface BalanceMonth { month: number; required_m3: number; available_m3: number; allocated_m3: number; delivered_m3: number; consumed_m3: number; energy_kwh: number;
  balance_m3: number; utilisation_pct: number }
export interface WmBalance { year: number; plan_id: Id | null; pump_flow_m3h: number; hours_per_day: number; months: BalanceMonth[];
  totals: { required_m3: number; available_m3: number; allocated_m3: number; delivered_m3: number; consumed_m3: number; energy_kwh: number } }
export interface WmOverview {
  kpi: { reserve_m3: number; reserve_pct: number; pumps_running: number; pumps_fault: number; month_required_m3: number; month_available_m3: number; consumed_30d_m3: number;
    flood_risk: string; facility_faults: number };
  sources: WaterSource[]; balance: WmBalance;
  faults: Array<{ id: Id; code: string; name: string; status: string }>;
  flood: Array<{ id: Id; record_date: Day; location: string; water_level_m: number; warning_level_m: number; risk: string }>;
  maintenance: Array<{ id: Id; asset_name: string; kind: string; planned_date: Day; status: string }>;
}

// ------------------------------------------------------------------ SFM
export interface StockMove { id: Id; move_no: string; move_date: Day; kind: string; material_id: Id; batch_id: Id | null; warehouse_id: Id; qty: number; unit_price: number;
  ref_type: string; counterparty: string | null; material_name: string; unit: string; warehouse_code: string; batch_no: string | null; department_name: string | null }
export interface StockLine { material_id: Id; code: string; name: string; category: string; unit: string; unit_price: number; min_stock: number; warehouse_id: Id;
  warehouse_code: string; qty: number; last_move: Day; value: number }
export interface Material { id: Id; code: string; name: string; category: string; unit: string; unit_price: number }
export interface SfmOverview {
  kpi: { items: number; stock_value: number; low: number; open_pos: number; batches: number; seed_kg: number };
  warehouses: Array<{ id: Id; code: string; name: string; kind: string; capacity_t: number; x: number; y: number; status: string; stock_t: number; value: number }>;
  by_category: Array<{ category: string; value: number }>;
  batches_by_status: Array<{ status: string; n: number }>;
  seed_stock: Array<{ cultivar_id: Id; name: string; color: string; generation: string; kg: number }>;
  low_stock: StockLine[];
  recent: StockMove[];
}
export interface SeedBatch { id: Id; batch_no: string; cultivar_name: string; color: string; generation: string; origin: string; soil_no: string | null; parent_no: string | null;
  produced_on: Day; qty_kg: number; stock_kg: number; warehouse_code: string; status: string; germination_pct: number | null; purity_pct: number | null; moisture_pct: number | null;
  cert_no: string | null }
export interface BatchTrace {
  batch: SeedBatch; ancestors: SeedBatch[]; children: SeedBatch[];
  field: { id: Id; soil_no: string; crop: string; area_ha: number; department_name: string } | null;
  harvest: { harvest_no: string; harvest_date: Day; net_kg: number; accepted_by_name: string | null } | null;
  weighings: Array<{ id: Id; ticket_no: string; vehicle: string; net_kg: number }>;
  orders: Array<{ order_no: string }>;
  processing: Array<{ id: Id; process_date: Day; step: string; input_kg: number; output_kg: number; designation: string | null }>;
  inspections: Array<{ id: Id; insp_no: string; standard_code: string; inspected_on: Day; inspector_name: string; result: string }>;
  certificates: Array<{ id: Id; cert_no: string; cert_class: string; issued_on: Day; valid_until: Day; status: string }>;
  moves: StockMove[];
  dispatches: Array<{ id: Id; dispatch_no: string; dispatch_date: Day; customer: string; purpose: string; qty: number }>;
}
/** forward trace for a recall: every later generation of a batch (or of a supplier's batches), their stock and dispatches */
export interface Recall {
  source: { kind: 'batch' | 'supplier'; id: Id; label: string };
  batches: Array<SeedBatch & { depth: number }>;
  dispatches: Array<{ id: Id; dispatch_no: string; dispatch_date: Day; customer: string; purpose: string; batch_id: Id; batch_no: string; qty: number }>;
  customers: Array<{ customer: string; qty_kg: number; dispatches: number; batches: string[]; first: Day; last: Day }>;
  totals: { batches: number; generations: number; fields: number; in_stock_kg: number; in_stock_batches: number; dispatched_kg: number; customers: number };
  truncated: string | null;
}
export interface Procurement { id: Id; po_no: string; supplier_name: string; warehouse_code: string; order_date: Day; expected_date: Day; status: string; total: number;
  received_value: number; lines: Array<{ id: Id; material_id: Id; qty: number; unit_price: number; received_qty: number; material_name: string; unit: string }> }
export interface SeedPlan { year: number; plan: { plan_no: string; version: number; status: string } | null;
  rows: Array<{ cultivar_id: Id; name: string; crop: string; color: string; area_ha: number; rate_kg_ha: number; need_kg: number; certified_kg: number; in_process_kg: number;
    to_buy_kg: number; cost: number }> }
export interface Consumption { from: Day; to: Day; by_material: Array<{ id: Id; name: string; unit: string; qty: number; value: number }>;
  by_unit: Array<{ department: string | null; value: number }>; by_purpose: Array<{ ref_type: string; value: number }>; by_month: Array<{ month: string; issued: number; received: number }> }

// ------------------------------------------------------------------ FEM
export interface DueTask { id: Id; equipment_id: Id; task: string; interval_hours: number | null; interval_days: number | null; last_done_on: Day | null; designation: string;
  open_wo: string | null; due_pct: number; state: string; basis: 'hours' | 'days' }
export interface WorkOrder { id: Id; wo_no: string; equipment_id: Id; kind: string; status: string; designation?: string; reported_on: Day; description: string; findings: string | null;
  labour_cost: number; parts_cost: number }
export interface TypeUse { type: string; machines: number; worked_h: number; available_h: number; downtime_h: number; in_repair: number; utilisation_pct: number }
export interface FemOverview {
  kpi: { machines: number; available_pct: number; in_repair: number; due: number; open_work_orders: number; utilisation_pct: number };
  by_status: Array<{ status: string; n: number }>; due: DueTask[]; work_orders: WorkOrder[]; by_type: TypeUse[];
  positions: Array<{ id: Id; designation: string; type: string; status: string; x: number; y: number }>;
}
export interface FemUtilisation { from: Day; to: Day; days: number; by_type: TypeUse[];
  machines: Array<{ id: Id; designation: string; type: string; status: string; department_name: string; worked_h: number; orders: number; downtime_h: number; utilisation_pct: number; cost: number }> }
export interface MachineCardData { id: Id; designation: string; equipment_no: string; type: string; manufacturer: string; model: string; year_built: number | null; engine_hours: number;
  department_name: string; operator_name: string | null; hourly_cost: number; status: string; plans: DueTask[]; work_orders: WorkOrder[];
  inspections: Array<{ id: Id; insp_no: string; inspected_on: Day; notes: string | null; result: string }>; usage: Array<{ month: string; hours: number; orders: number }> }

// ------------------------------------------------------------------ PO
export interface Operation { process_id: Id; process_code: string; process: string; sector: string; seq: number; operation: string; start_doy: number; end_doy: number; start: Day; end: Day;
  volume: number; unit: string; requirements: string | null; labour_h: number; equipment_type: string | null; machine_h: number; material: string | null; material_unit: string | null;
  material_qty: number }
export interface PoOverview { year: number; areas: { rice: number; wheat: number }; processes: Array<{ sector: string; n: number }>; operations_now: Operation[]; operations_next_30d: Operation[];
  totals: { labour_h: number; machine_h: number; operations: number } }
export interface PoSectors {
  sectors: Array<{ sector: string; people: number; machines: number; area_ha: number;
    units: Array<{ id: Id; name: string; production_sector: string | null; people: number; machines: number; area_ha: number }> }>;
  processes: Array<{ id: Id; code: string; name: string; sector: string; department_name: string | null; volume: number; unit: string; status: string }>;
  orders: Array<{ category: string; orders: number; completed: number; qty: number }>;
}
export interface PoCalendar { year: number; plan_id: Id | null; operations: Operation[] }
export interface PoSupply { from: Day; to: Day; materials: Array<{ material_id: Id | null; material: string; unit: string; required: number; in_stock: number; on_order: number; shortage: number;
  first_needed: Day; operations: string[]; state: string }> }
export interface PoImplementation { from: Day; to: Day; kpi: { plan_pct: number; orders: number; completion_pct: number; delayed: number; quality_issues: number };
  tasks: Array<{ process: string; department_name: string; planned: number; executed: number; pct: number }>;
  by_unit: Array<{ department_id: Id; department_name: string; orders: number; completed: number; cancelled: number; completion_pct: number; on_time_pct: number; delayed: number; quality_issues: number }>;
  by_category: Array<{ category: string; orders: number; completed: number }> }

// ------------------------------------------------------------------ PM
export interface YieldField { field_id: Id; soil_no: string; crop: string; cultivar_name: string; color: string; department_name: string; area_ha: number; target_t_ha: number; planned_t: number;
  estimate_t_ha: number | null; estimate_t: number | null; readiness: string | null; harvested_ha: number; actual_t: number; actual_t_ha: number | null; last_harvest: Day | null;
  vs_plan_pct: number | null }
export interface VarietyYield { crop: string; cultivar_name: string; color: string; area_ha: number; planned_t: number; estimate_t: number; actual_t: number; harvested_ha: number }
export interface PmYields { year: number; plan: { plan_no: string; version: number } | null; fields: YieldField[]; by_variety: VarietyYield[] }
export interface PmOverview { year: number; kpi: { planned_t: number; estimate_t: number; actual_t: number; harvested_ha: number; area_ha: number; waiting: number; dispatched_value: number };
  by_variety: VarietyYield[]; dispatches: Array<{ purpose: string; qty: number; value: number }>; products: StockLine[] }
export interface Harvest { id: Id; harvest_no: string; crop: string; soil_no: string; cultivar_name: string; harvest_date: Day; area_ha: number; moisture_pct: number; net_kg: number; status: string;
  warehouse_code: string | null; batch_id: Id | null; batch_no: string | null; accepted_by_name: string | null; yield_t_ha: number | null;
  weighings: Array<{ id: Id; ticket_no: string; weighed_at: string; vehicle: string; gross_kg: number; tare_kg: number; net_kg: number; full_name: string }>;
  parent_options: Array<{ id: Id; batch_no: string; generation: string }> }

// ------------------------------------------------------------------ QM
export interface StandardParam { id: Id; param: string; unit: string | null; min_value: number | null; max_value: number | null }
export interface Standard { id: Id; code: string; title: string; subject_type: string; params: StandardParam[] }
export interface QmOverview {
  kpi: { inspections: number; pass_pct: number; open_deviations: number; overdue_actions: number; valid_certificates: number; awaiting: number };
  by_subject: Array<{ subject_type: string; n: number; pass: number; fail: number; cond: number }>;
  deviations: Array<{ severity: string; open: number; n: number }>;
  overdue: Array<{ id: Id; action: string; due_date: Day }>;
  awaiting: AwaitingBatch[];
  process: Array<{ quality_result: string; n: number }>;
  history: Array<{ kind: string; id: Id; no: string; day: Day; subject_type: string; state: string; subject: string }>;
}
export interface AwaitingBatch { id: Id; batch_no: string; status: string; cultivar_name: string; produced_on: Day }
export interface Inspection { id: Id; insp_no: string; subject_type: string; inspected_on: Day; result: string; notes: string | null; standard_code: string | null; standard_title: string | null;
  inspector_name: string; batch_no: string | null; soil_no: string | null; designation: string | null; material_name: string | null; warehouse_code: string | null; order_no: string | null;
  harvest_no: string | null; values: Array<{ id: Id; param: string; value: number; unit: string | null; ok: number | null }>; deviations: Array<{ dev_no: string }> }
export interface Deviation { id: Id; dev_no: string; found_on: Day | null; subject_type: string; description: string; severity: string; root_cause: string | null; status: string;
  raised_by_name: string | null; insp_no: string | null; order_no: string | null; batch_no: string | null }
export interface SoilMapData { standard: Standard | null;
  fields: Array<{ field_id: Id; soil_no: string; crop: string; sample_date: Day | null; ph: number | null; organic_matter: number | null; n: number | null; p: number | null; k: number | null;
    failed: string[]; ok: boolean }> }

// ------------------------------------------------------------------ FI
export interface CategoryLine { kind: 'income' | 'expense'; category: string; budget: number; actual: number; months: number[]; used_pct: number | null }
export interface CostParts { crop: string; labour: number; machinery: number; material: number; total: number }
export interface PlannedCrop extends CostParts { area_ha: number; production_t: number; cost_per_t: number; cost_per_ha: number }
export interface CropCost { crop: string; actual: CostParts | null; planned: PlannedCrop | null; harvested_t: number; harvested_ha: number; actual_cost_per_t: number | null;
  planned_cost_per_t: number | null; variance: number }
export interface FiCosts { year: number;
  actual: { from: Day; to: Day; point_value: number; by_crop: CostParts[]; labour: number; machinery: number; material: number; repairs: number; total: number; hours: { labour: number; machine: number } };
  planned: { plan_no: string; version: number; by_crop: PlannedCrop[]; labour: number; machinery: number; material: number; total: number } | null;
  crops: CropCost[] }
export interface FiOverview { year: number;
  kpi: { income: number; expense: number; result: number; budget_expense: number; budget_used_pct: number; production_cost: number; other_cost: number; planned_cost: number };
  months: Array<{ month: number; income: number; expense: number }>; categories: CategoryLine[]; crops: CropCost[];
  recent: Array<{ id: Id; tx_date: Day; kind: string; category: string; amount: number }>; settled: Array<{ year: number; cash_result: number; closed_at: string }> }
export interface FiValuation { total: number; by_category: Array<{ category: string; value: number }>;
  rows: Array<{ material_id: Id; code: string; name: string; warehouse_code: string; qty: number; unit: string; price: number; basis: string; value: number }> }
export interface Settlement { closed: boolean; year: number; income: number; expense: number; cash_result: number; production_cost: number; labour_cost: number; machinery_cost: number;
  material_cost: number; stock_value: number; notes?: string; closed_at?: string; closed_by_name?: string; blockers: string[]; warnings: string[] }

// ------------------------------------------------------------------ MR
export interface Analysis { scope: string; from: Day; to: Day; kpis: KpiDef[]; tables: ReportTableDef[] }
export interface MrOverview { from: Day; to: Day; scopes: string[]; kpis: KpiDef[];
  reviews: Array<{ id: Id; review_no: string; review_date: Day; title: string; status: string; chaired_by_name: string }> }
export interface Performance extends ReportTableDef { from: Day; to: Day }
export interface AnnualReport { year: number; settlement: Settlement | null; costs: FiCosts | null; kpis: KpiDef[]; performance: ReportTableDef }

export type { Row };
