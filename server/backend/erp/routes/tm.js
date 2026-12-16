// ERP technology management (SRS 3.4, TM-001 .. TM-010): science and technology plans, research projects with
// budget and progress, the technical document library (cultivation, seed production, inspection, storage, pest
// control, machinery techniques, standards, training material) with versions, research results and their adoption,
// and the implementation review of technologies in production. Mounted at /api/erp/tm, permission `erp_tm`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var dates = require('../../core/dates');
var registers = require('../../core/registers');

router.use(auth.requireMenu('erp_tm'));

function today() { return dates.today(); }
function r1(v) { return Math.round(Number(v || 0) * 10) / 10; }
function d10(v) { return v ? (v instanceof Date ? dates.ymd(v) : String(v).slice(0, 10)) : null; }
function span(v, old, a, b) {
  var s = v[a] || (old && d10(old[a])), e = v[b] || (old && d10(old[b]));
  if (s && e && e < s) throw h.fail(400, 'The end date is before the start date');
}
var AREAS = ['cultivation', 'seed_production', 'seed_inspection', 'seed_storage', 'pest_control', 'machinery', 'water', 'other'];
var DOC_TYPES = ['cultivation_technique', 'seed_production', 'inspection_method', 'storage_technique', 'pest_control', 'machinery', 'technical_standard', 'training_material'];

var REGS = [
  { key: 'plans', table: 'tm_plans', label: 'S&T plans', order: 'year DESC, plan_no', number: { col: 'plan_no', prefix: 'STP', dateCol: 'period_start' },
    uses: [['tm_projects', 'plan_id', 'projects']],
    stamp: function (ctx) { return { owner_id: ctx.user.id }; },
    validate: async function (v, old) {
      span(v, old, 'period_start', 'period_end');
      if (v.status && old && v.status !== old.status && ['approved', 'active', 'completed'].indexOf(v.status) >= 0 && old.status === 'draft' && v.status !== 'approved') {
        throw h.fail(400, 'A draft plan is approved before it becomes ' + v.status);
      }
    },
    columns: [
      { key: 'plan_no', label: 'Number' }, { key: 'title', label: 'Title', required: true, wide: true },
      { key: 'plan_type', label: 'Type', type: 'select', options: ['st_plan', 'annual', 'phased'], required: true },
      { key: 'year', label: 'Year', type: 'int', min: 2000, max: 2100, required: true },
      { key: 'period_start', label: 'From', type: 'date', required: true }, { key: 'period_end', label: 'To', type: 'date', required: true },
      { key: 'budget', label: 'Budget', type: 'money', min: 0, def: 0 },
      { key: 'status', label: 'Status', type: 'select', options: ['draft', 'approved', 'active', 'completed'], def: 'draft' },
      { key: 'objectives', label: 'Objectives', type: 'textarea', list: false, wide: true }] },
  { key: 'projects', table: 'tm_projects', label: 'Research projects', order: "FIELD(status, 'active', 'proposed', 'suspended', 'completed'), code",
    uses: [['tm_results', 'project_id', 'results']],
    validate: async function (v, old, ctx, q) {
      span(v, old, 'start_date', 'end_date');
      var p = v.progress_pct !== undefined ? v.progress_pct : old && Number(old.progress_pct);
      var st = v.status || (old && old.status);
      if (st === 'completed' && p < 100) v.progress_pct = 100;
      // the plan the project will have (also when only the status changes): a draft plan does not start projects
      var planId = v.plan_id !== undefined ? v.plan_id : old && old.plan_id;
      if (planId) {
        var pl = (await q('SELECT status FROM tm_plans WHERE id = ?', [planId]))[0];
        if (pl && pl.status === 'draft' && st === 'active') throw h.fail(400, 'The S&T plan is still a draft; approve it before starting projects');
      }
    },
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'title', label: 'Title', required: true, wide: true },
      { key: 'plan_id', label: 'S&T plan', type: 'ref', ref: 'tm_plans' }, { key: 'area', label: 'Area', type: 'select', options: AREAS, required: true },
      { key: 'leader_id', label: 'Leader', type: 'ref', ref: 'users' },
      { key: 'start_date', label: 'Start', type: 'date', required: true }, { key: 'end_date', label: 'End', type: 'date', required: true },
      { key: 'budget', label: 'Budget', type: 'money', min: 0, def: 0 }, { key: 'spent', label: 'Spent', type: 'money', min: 0, def: 0 },
      { key: 'progress_pct', label: 'Progress', type: 'num', unit: '%', min: 0, max: 100, def: 0 },
      { key: 'status', label: 'Status', type: 'select', options: ['proposed', 'active', 'completed', 'suspended'], def: 'proposed' },
      { key: 'field_id', label: 'Trial field', type: 'ref', ref: 'fields', list: false },
      { key: 'objectives', label: 'Objectives', type: 'textarea', list: false, wide: true }] },
  { key: 'documents', table: 'tm_documents', label: 'Technical documents', order: 'doc_type, code, version DESC',
    uses: [['tm_results', 'document_id', 'research results'], ['tm_reviews', 'document_id', 'reviews'], ['hr_trainings', 'document_id', 'trainings']],
    stamp: function (ctx) { return { owner_id: ctx.user.id }; },
    // only one current version of a document code (TM-006)
    after: async function (q, row) {
      if (row.status === 'current') await q("UPDATE tm_documents SET status = 'withdrawn' WHERE code = ? AND id <> ? AND status = 'current'", [row.code, row.id]);
    },
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'version', label: 'Version', def: '1.0', required: true },
      { key: 'title', label: 'Title', required: true, wide: true }, { key: 'doc_type', label: 'Type', type: 'select', options: DOC_TYPES, required: true },
      { key: 'crop', label: 'Crop', type: 'select', options: ['rice', 'wheat'] },
      { key: 'status', label: 'Status', type: 'select', options: ['draft', 'current', 'withdrawn'], def: 'draft' },
      { key: 'issued_on', label: 'Issued', type: 'date' }, { key: 'summary', label: 'Summary', wide: true, list: false },
      { key: 'content', label: 'Content', type: 'textarea', list: false, wide: true }] },
  { key: 'results', table: 'tm_results', label: 'Research results', order: 'result_date DESC', dateCol: 'result_date',
    validate: async function (v, old) {
      if (v.result_date && v.result_date > today()) throw h.fail(400, 'Date: today or earlier');
      var ad = v.adopted !== undefined ? v.adopted : old && old.adopted;
      var area = v.adoption_area_ha !== undefined ? v.adoption_area_ha : old && Number(old.adoption_area_ha);
      if (!ad && area > 0) throw h.fail(400, 'An adoption area is recorded only for an adopted result');
    },
    columns: [
      { key: 'project_id', label: 'Project', type: 'ref', ref: 'tm_projects', required: true }, { key: 'result_date', label: 'Date', type: 'date', required: true },
      { key: 'title', label: 'Result', required: true, wide: true },
      { key: 'result_type', label: 'Type', type: 'select', options: ['finding', 'new_variety', 'technique', 'publication', 'patent', 'standard'], required: true },
      { key: 'adopted', label: 'Adopted', type: 'bool', def: 0 }, { key: 'adoption_area_ha', label: 'Adopted on', type: 'num', unit: 'ha', min: 0, def: 0 },
      { key: 'document_id', label: 'Became document', type: 'ref', ref: 'tm_documents', list: false },
      { key: 'description', label: 'Description', type: 'textarea', list: false, wide: true }] },
  { key: 'reviews', table: 'tm_reviews', label: 'Implementation reviews', order: 'review_date DESC', dateCol: 'review_date',
    stamp: function (ctx) { return { reviewer_id: ctx.user.id }; },
    validate: async function (v, old) {
      if (v.review_date && v.review_date > today()) throw h.fail(400, 'Date: today or earlier');
      if (!old && !v.document_id && !v.project_id) throw h.fail(400, 'Review a technical document or a project');
    },
    columns: [
      { key: 'review_date', label: 'Date', type: 'date', required: true }, { key: 'document_id', label: 'Technology', type: 'ref', ref: 'tm_documents' },
      { key: 'project_id', label: 'Project', type: 'ref', ref: 'tm_projects' }, { key: 'area_ha', label: 'Applied on', type: 'num', unit: 'ha', min: 0, def: 0 },
      { key: 'yield_effect_pct', label: 'Yield effect', type: 'num', unit: '%' }, { key: 'cost_effect', label: 'Cost effect / ha', type: 'money', hint: 'Saving +, extra cost -' },
      { key: 'assessment', label: 'Assessment', type: 'select', options: ['effective', 'partly', 'ineffective'], required: true },
      { key: 'notes', label: 'Notes', wide: true }] }
];
router.use(registers.router('tm', REGS));

router.get('/overview', h.wrap(async function (req, res) {
  var projects = db.num(await db.query('SELECT p.*, u.full_name AS leader_name, f.soil_no FROM tm_projects p LEFT JOIN users u ON u.id = p.leader_id LEFT JOIN fields f ON f.id = p.field_id ' +
    "ORDER BY FIELD(p.status, 'active', 'proposed', 'suspended', 'completed'), p.code"), ['budget', 'spent', 'progress_pct']);
  var t = today();
  projects.forEach(function (p) {
    var s = d10(p.start_date), e = d10(p.end_date);
    var total = dates.daysBetween(s, e), gone = Math.max(0, Math.min(total, dates.daysBetween(s, t)));
    p.time_pct = r1(gone / total * 100);
    p.behind = p.status === 'active' && p.progress_pct + 15 < p.time_pct;
    p.over_budget = p.spent > p.budget && p.budget > 0;
  });
  var docs = await db.query("SELECT doc_type, COUNT(*) AS n, SUM(status = 'current') AS current FROM tm_documents GROUP BY doc_type ORDER BY doc_type");
  var results = db.num(await db.query('SELECT result_type, COUNT(*) AS n, SUM(adopted) AS adopted, SUM(adoption_area_ha) AS area FROM tm_results GROUP BY result_type'), ['n', 'adopted', 'area']);
  var plans = db.num(await db.query('SELECT pl.*, (SELECT COUNT(*) FROM tm_projects p WHERE p.plan_id = pl.id) AS projects, (SELECT COALESCE(SUM(spent), 0) FROM tm_projects p WHERE p.plan_id = pl.id) AS spent ' +
    'FROM tm_plans pl ORDER BY pl.year DESC, pl.plan_no'), ['budget', 'projects', 'spent']);
  var active = projects.filter(function (p) { return p.status === 'active'; });
  res.json({ kpi: { plans: plans.length, active_projects: active.length, behind: active.filter(function (p) { return p.behind; }).length,
    budget: active.reduce(function (a, p) { return a + p.budget; }, 0), spent: active.reduce(function (a, p) { return a + p.spent; }, 0),
    documents: docs.reduce(function (a, d) { return a + Number(d.current); }, 0), adopted_ha: r1(results.reduce(function (a, r) { return a + r.area; }, 0)) },
  plans: plans, projects: projects, documents: docs, results: results });
}));

// TM-009 / TM-010: implementation review - where each technology is used and with what effect, plus trial yields
router.get('/implementation', h.wrap(async function (req, res) {
  var docs = db.num(await db.query("SELECT d.id, d.code, d.version, d.title, d.doc_type, d.crop, d.status, COUNT(r.id) AS reviews, SUM(r.area_ha) AS area_ha, " +
    'SUM(r.yield_effect_pct * r.area_ha) / NULLIF(SUM(CASE WHEN r.yield_effect_pct IS NULL THEN 0 ELSE r.area_ha END), 0) AS yield_effect_pct, ' +
    'SUM(r.cost_effect * r.area_ha) AS cost_effect_total, ' +
    "SUM(r.assessment = 'effective') AS effective, SUM(r.assessment = 'partly') AS partly, SUM(r.assessment = 'ineffective') AS ineffective " +
    'FROM tm_documents d LEFT JOIN tm_reviews r ON r.document_id = d.id GROUP BY d.id ORDER BY reviews DESC, d.code'),
  ['reviews', 'area_ha', 'yield_effect_pct', 'cost_effect_total', 'effective', 'partly', 'ineffective']);
  docs.forEach(function (d) { d.area_ha = r1(d.area_ha); d.yield_effect_pct = d.yield_effect_pct === null ? null : r1(d.yield_effect_pct); });
  var reviews = await db.query('SELECT r.*, d.code AS doc_code, d.title AS doc_title, p.code AS project_code, u.full_name AS reviewer_name FROM tm_reviews r ' +
    'LEFT JOIN tm_documents d ON d.id = r.document_id LEFT JOIN tm_projects p ON p.id = r.project_id LEFT JOIN users u ON u.id = r.reviewer_id ORDER BY r.review_date DESC LIMIT 40');
  // trial fields: yield of the trial field vs the farm average of the same crop and year (PM actuals)
  var trials = db.num(await db.query('SELECT p.code, p.title, f.id AS field_id, f.soil_no, f.crop, YEAR(h.harvest_date) AS year, SUM(h.net_kg) / SUM(h.area_ha) / 1000 AS t_ha, ' +
    "(SELECT SUM(x.net_kg) / SUM(x.area_ha) / 1000 FROM pm_harvests x WHERE x.status = 'accepted' AND x.crop = f.crop AND YEAR(x.harvest_date) = YEAR(h.harvest_date)) AS farm_t_ha " +
    "FROM tm_projects p JOIN fields f ON f.id = p.field_id JOIN pm_harvests h ON h.field_id = f.id AND h.status = 'accepted' GROUP BY p.id, f.id, year ORDER BY year DESC, p.code"),
  ['t_ha', 'farm_t_ha', 'year']);
  trials.forEach(function (t) { t.t_ha = Math.round(t.t_ha * 100) / 100; t.farm_t_ha = Math.round(t.farm_t_ha * 100) / 100; t.effect_pct = t.farm_t_ha ? r1((t.t_ha / t.farm_t_ha - 1) * 100) : null; });
  res.json({ technologies: docs, reviews: reviews, trials: trials });
}));

router.get('/documents/:code/versions', h.wrap(async function (req, res) {
  res.json(await db.query('SELECT d.*, u.full_name AS owner_name FROM tm_documents d LEFT JOIN users u ON u.id = d.owner_id WHERE d.code = ? ORDER BY d.id DESC', [req.params.code]));
}));

module.exports = router;
