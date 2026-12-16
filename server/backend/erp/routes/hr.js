// ERP labour management (SRS 3.3, HR-001 .. HR-014): employees and farm households, attendance (recorded by hand or
// derived from the worked hours of MES production orders), qualifications, skill assessments and grades, training,
// labour safety, labour allocation by unit and process, utilisation, and monthly remuneration by work points
// (hours x skill-grade factor x point value) settled into finance. Mounted at /api/erp/hr, permission `erp_hr`.
var router = require('express').Router();
var db = require('../../core/db');
var auth = require('../../core/auth');
var h = require('../../core/http');
var dates = require('../../core/dates');
var settings = require('../../core/settings');
var registers = require('../../core/registers');
var finance = require('../lib/finance');
var realtime = require('../../realtime');
var bus = require('../../core/events');

router.use(auth.requireMenu('erp_hr'));

function today() { return dates.today(); }
function r1(v) { return Math.round(Number(v || 0) * 10) / 10; }
var r2 = finance.r2;
var QUAL_CATS = ['machine licence', 'pesticide', 'electrical', 'seed inspection', 'first aid', 'education'];
var EMPLOYMENT = ['permanent', 'seasonal', 'contract', 'intern'];
var MARITAL = ['single', 'married', 'divorced', 'widowed'];
var BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
var RELATIONS = ['spouse', 'child', 'father', 'mother', 'sibling', 'grandparent', 'grandchild', 'in-law', 'other'];
var EDU_LEVELS = ['primary', 'secondary', 'high school', 'vocational', 'college', 'bachelor', 'master', 'doctorate'];
// writes: hr_employee_photos, hr_family_members, hr_education, hr_career
var OWN_TABLES = ['hr_employee_photos', 'hr_family_members', 'hr_education', 'hr_career'];
function d10(v) { return v ? String(v instanceof Date ? dates.ymd(v) : v).slice(0, 10) : null; }
function yearOk(y) { return y === null || y === undefined || (y >= 1930 && y <= new Date().getFullYear() + 6); }

// skill score 0..100 -> grade 1..6 (HR-008)
/** sets the employee's grade from the latest assessment (leaving out one about to be deleted); none: grade 1 */
async function regrade(q, employeeId, without) {
  var last = (await q('SELECT grade FROM hr_skill_assessments WHERE employee_id = ? AND id <> ? ORDER BY assessed_on DESC, id DESC LIMIT 1', [employeeId, without || 0]))[0];
  await q('UPDATE hr_employees SET skill_grade = ? WHERE id = ?', [last ? last.grade : 1, employeeId]);
}
function gradeOf(score) { var s = Number(score); return s >= 90 ? 6 : s >= 80 ? 5 : s >= 70 ? 4 : s >= 60 ? 3 : s >= 50 ? 2 : 1; }

var REGS = [
  { key: 'employees', table: 'hr_employees', label: 'Employees', order: 'department_id, full_name',
    number: { col: 'employee_no', prefix: 'EMP' }, remove: false,
    validate: async function (v, old) {
      if (v.birth_date && v.birth_date > dates.ymd(dates.addDays(new Date(), -365 * 16))) throw h.fail(400, 'Employees are at least 16 years old');
      if (v.hire_date && v.hire_date > today()) throw h.fail(400, 'Hire date: today or earlier');
      if (!old && v.status === undefined) v.status = 'active';
      if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) throw h.fail(400, 'E-mail: not a valid address');
      ['phone', 'emergency_phone'].forEach(function (k) { if (v[k] && !/^[+0-9 ()./-]{5,30}$/.test(v[k])) throw h.fail(400, (k === 'phone' ? 'Phone' : 'Emergency phone') + ': digits, spaces and + ( ) - only'); });
    },
    // the employee's own records go with the employee
    beforeDelete: async function (q, row) {
      for (var i = 0; i < OWN_TABLES.length; i++) await q('DELETE FROM ' + OWN_TABLES[i] + ' WHERE employee_id = ?', [row.id]);
    },
    columns: [
      { key: 'employee_no', label: 'Number' }, { key: 'full_name', label: 'Name', required: true },
      { key: 'department_id', label: 'Unit', type: 'ref', ref: 'departments', required: true }, { key: 'position', label: 'Position', def: 'Farm worker' },
      { key: 'skill_grade', label: 'Grade', type: 'int', min: 1, max: 6, def: 1, form: false, hint: 'Set by skill assessments' },
      { key: 'status', label: 'Status', type: 'select', options: ['active', 'leave', 'left'], def: 'active' },
      { key: 'gender', label: 'Gender', type: 'select', options: ['M', 'F'], list: false }, { key: 'birth_date', label: 'Born', type: 'date', list: false },
      { key: 'hire_date', label: 'Hired', type: 'date' }, { key: 'household_id', label: 'Household', type: 'ref', ref: 'households', list: false },
      { key: 'user_id', label: 'Login account', type: 'ref', ref: 'users', list: false }, { key: 'phone', label: 'Phone', list: false, maxLength: 30 },
      { key: 'employment_type', label: 'Employment', type: 'select', options: EMPLOYMENT, def: 'permanent', list: false },
      { key: 'email', label: 'E-mail', list: false, maxLength: 120 }, { key: 'national_id', label: 'National ID', list: false, maxLength: 30 },
      { key: 'nationality', label: 'Nationality', list: false, maxLength: 40 }, { key: 'birthplace', label: 'Place of birth', list: false, maxLength: 100 },
      { key: 'marital_status', label: 'Marital status', type: 'select', options: MARITAL, list: false },
      { key: 'blood_type', label: 'Blood type', type: 'select', options: BLOOD, list: false },
      { key: 'address', label: 'Address', list: false, wide: true, maxLength: 255 },
      { key: 'emergency_name', label: 'Emergency contact', list: false, maxLength: 100 },
      { key: 'emergency_relation', label: 'Relation', list: false, maxLength: 30 }, { key: 'emergency_phone', label: 'Emergency phone', list: false, maxLength: 30 },
      { key: 'background', label: 'Background', type: 'textarea', list: false, wide: true, maxLength: 4000 },
      { key: 'notes', label: 'Notes', list: false, wide: true, maxLength: 255 }] },
  { key: 'households', table: 'hr_households', label: 'Households', order: 'household_no', number: { col: 'household_no', prefix: 'HH' },
    uses: [['hr_employees', 'household_id', 'employees']],
    validate: async function (v, old) {
      var m = v.members !== undefined ? v.members : old.members;
      var l = v.labour_capable !== undefined ? v.labour_capable : old.labour_capable;
      if (l > m) throw h.fail(400, 'Labour-capable members cannot exceed the household size');
    },
    columns: [
      { key: 'household_no', label: 'Number' }, { key: 'head_name', label: 'Head of household', required: true },
      { key: 'settlement_code', label: 'Settlement', type: 'ref', ref: 'settlements' },
      { key: 'members', label: 'Members', type: 'int', min: 1, max: 50, def: 1 }, { key: 'labour_capable', label: 'Labour-capable', type: 'int', min: 0, max: 50, def: 1 },
      { key: 'notes', label: 'Notes', wide: true }] },
  { key: 'attendance', table: 'hr_attendance', label: 'Attendance', order: 'work_date DESC, employee_id', dateCol: 'work_date',
    locked: function (r) { return r.source === 'orders' ? 'This day was derived from production orders; correct the order instead' : null; },
    validate: async function (v, old, ctx, q) {
      var d = v.work_date || (old && old.work_date);
      if (d && String(d).slice(0, 10) > today()) throw h.fail(400, 'Attendance is recorded for today or earlier');
      var st = v.status || (old && old.status);
      // the hours as they will be stored: the ones sent, else the ones kept from before
      var hrs = v.hours !== undefined ? Number(v.hours || 0) : Number((old && old.hours) || 0);
      if (st !== 'present' && hrs > 0) {
        if (v.hours === undefined && old) v.hours = 0; // a day changed to absent / leave / sick loses its worked hours
        else throw h.fail(400, 'Only a present day has worked hours');
      }
      if (st === 'present' && !(hrs > 0)) throw h.fail(400, 'Give the hours worked');
      // the employee was employed that day
      var emp = (await q('SELECT full_name, status, hire_date FROM hr_employees WHERE id = ?', [v.employee_id || (old && old.employee_id)]))[0];
      if (emp && emp.status === 'left') throw h.fail(400, emp.full_name + ' has left the farm: no attendance is recorded');
      if (emp && emp.hire_date && d && String(d).slice(0, 10) < String(emp.hire_date).slice(0, 10)) throw h.fail(400, emp.full_name + ' was hired on ' + String(emp.hire_date).slice(0, 10) + ': no attendance before that');
    },
    stamp: function () { return { source: 'manual' }; },
    columns: [
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', required: true }, { key: 'work_date', label: 'Date', type: 'date', required: true },
      { key: 'status', label: 'Status', type: 'select', options: ['present', 'absent', 'leave', 'sick', 'holiday'], required: true },
      { key: 'hours', label: 'Hours', type: 'num', min: 0, max: 16, def: 0 },
      { key: 'source', label: 'Source', form: false }, { key: 'notes', label: 'Notes' }] },
  { key: 'qualifications', table: 'hr_qualifications', label: 'Qualifications', order: 'expires_on IS NULL, expires_on',
    validate: async function (v, old) {
      var a = v.issued_on || (old && old.issued_on), b = v.expires_on || (old && old.expires_on);
      if (a && b && String(b).slice(0, 10) <= String(a).slice(0, 10)) throw h.fail(400, 'Expiry must be after the issue date');
    },
    columns: [
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', required: true }, { key: 'qualification', label: 'Qualification', required: true },
      { key: 'cert_no', label: 'Certificate no.', maxLength: 40 },
      { key: 'category', label: 'Category', type: 'select', options: QUAL_CATS, required: true },
      { key: 'issued_on', label: 'Issued', type: 'date' }, { key: 'expires_on', label: 'Expires', type: 'date' }, { key: 'issuer', label: 'Issuer' }] },
  { key: 'skills', table: 'hr_skill_assessments', label: 'Skill assessments', order: 'assessed_on DESC', dateCol: 'assessed_on',
    validate: async function (v, old) {
      if (v.assessed_on && v.assessed_on > today()) throw h.fail(400, 'Assessment date: today or earlier');
      if (v.score !== undefined) v.grade = gradeOf(v.score);
    },
    stamp: function (ctx) { return { assessor_id: ctx.user.id }; },
    // the latest assessment sets the employee's grade (HR-008): after a save, for the employee it moved away from as well,
    // and after a delete (no assessment left: grade 1, the grade of an unassessed worker)
    after: async function (q, row, old) {
      await regrade(q, row.employee_id);
      if (old && old.employee_id && Number(old.employee_id) !== Number(row.employee_id)) await regrade(q, old.employee_id);
    },
    beforeDelete: async function (q, row) { await regrade(q, row.employee_id, row.id); },
    columns: [
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', required: true }, { key: 'assessed_on', label: 'Date', type: 'date', required: true },
      { key: 'skill', label: 'Skill / process', required: true }, { key: 'score', label: 'Score', type: 'num', min: 0, max: 100, required: true },
      { key: 'grade', label: 'Grade', form: false }, { key: 'notes', label: 'Notes', wide: true }] },
  { key: 'trainings', table: 'hr_trainings', label: 'Training', order: 'start_date DESC', dateCol: 'start_date',
    uses: [['hr_training_attendees', 'training_id', 'attendees']],
    validate: async function (v, old) {
      var a = v.start_date || (old && String(old.start_date).slice(0, 10)), b = v.end_date || (old && String(old.end_date).slice(0, 10));
      if (a && b && b < a) throw h.fail(400, 'The training ends before it starts');
      if (v.status === 'done' && a > today()) throw h.fail(400, 'A training in the future cannot be done');
    },
    columns: [
      { key: 'code', label: 'Code', required: true }, { key: 'title', label: 'Title', required: true, wide: true }, { key: 'topic', label: 'Topic', required: true },
      { key: 'start_date', label: 'Start', type: 'date', required: true }, { key: 'end_date', label: 'End', type: 'date', required: true },
      { key: 'hours', label: 'Hours', type: 'num', min: 0, max: 2000 }, { key: 'trainer', label: 'Trainer' }, { key: 'location', label: 'Location', list: false },
      { key: 'document_id', label: 'Material', type: 'ref', ref: 'tm_documents', list: false },
      { key: 'status', label: 'Status', type: 'select', options: ['planned', 'done', 'cancelled'], def: 'planned' }] },
  { key: 'attendees', table: 'hr_training_attendees', label: 'Training attendees', order: 'training_id DESC, id',
    columns: [
      { key: 'training_id', label: 'Training', type: 'ref', ref: 'trainings', required: true }, { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', required: true },
      { key: 'result', label: 'Result', type: 'select', options: ['enrolled', 'attended', 'passed', 'failed'], def: 'enrolled' }] },
  { key: 'safety', table: 'hr_safety_records', label: 'Labour safety', order: 'record_date DESC', dateCol: 'record_date',
    validate: async function (v, old) {
      if (v.record_date && v.record_date > today()) throw h.fail(400, 'Date: today or earlier');
      var k = v.kind || (old && old.kind), s = v.severity || (old && old.severity) || 'none';
      if (k === 'incident' && s === 'none') throw h.fail(400, 'Grade the severity of an incident');
      if (k === 'incident' && s === 'serious' && !(v.action_taken || (old && old.action_taken))) throw h.fail(400, 'A serious incident needs the action taken');
    },
    columns: [
      { key: 'record_date', label: 'Date', type: 'date', required: true }, { key: 'kind', label: 'Kind', type: 'select', options: ['induction', 'ppe', 'incident', 'medical', 'inspection'], required: true },
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees' }, { key: 'department_id', label: 'Unit', type: 'ref', ref: 'departments' },
      { key: 'description', label: 'Description', required: true, wide: true },
      { key: 'severity', label: 'Severity', type: 'select', options: ['none', 'minor', 'serious'], def: 'none' }, { key: 'action_taken', label: 'Action taken', wide: true }] }
];
REGS.push(
  { key: 'family', table: 'hr_family_members', label: 'Family members', order: 'employee_id, FIELD(relation, ' + RELATIONS.map(function (r) { return "'" + r + "'"; }).join(', ') + '), birth_date',
    validate: async function (v, old) {
      if (v.birth_date && v.birth_date > today()) throw h.fail(400, 'Born: today or earlier');
      if (v.phone && !/^[+0-9 ()./-]{5,30}$/.test(v.phone)) throw h.fail(400, 'Phone: digits, spaces and + ( ) - only');
      var rel = v.relation || (old && old.relation);
      var emp = v.employee_id || (old && old.employee_id);
      if (rel === 'spouse') {
        var other = await db.one("SELECT COUNT(*) AS n FROM hr_family_members WHERE employee_id = ? AND relation = 'spouse' AND id <> ?", [emp, old ? old.id : 0]);
        if (Number(other.n)) throw h.fail(400, 'This employee already has a spouse on record');
      }
    },
    columns: [
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', required: true }, { key: 'full_name', label: 'Name', required: true, maxLength: 100 },
      { key: 'relation', label: 'Relation', type: 'select', options: RELATIONS, required: true }, { key: 'birth_date', label: 'Born', type: 'date' },
      { key: 'occupation', label: 'Occupation', maxLength: 80 }, { key: 'workplace', label: 'Workplace / school', list: false, maxLength: 100 },
      { key: 'phone', label: 'Phone', list: false, maxLength: 30 },
      { key: 'same_household', label: 'Same household', type: 'bool', def: 1 }, { key: 'dependent', label: 'Dependent', type: 'bool', def: 0 },
      { key: 'notes', label: 'Notes', list: false, wide: true, maxLength: 255 }] },
  { key: 'education', table: 'hr_education', label: 'Education', order: 'employee_id, from_year DESC',
    validate: async function (v, old) {
      var a = v.from_year !== undefined ? v.from_year : old && old.from_year, b = v.to_year !== undefined ? v.to_year : old && old.to_year;
      if (!yearOk(a) || !yearOk(b)) throw h.fail(400, 'Years: between 1930 and ' + (new Date().getFullYear() + 6));
      if (a && b && b < a) throw h.fail(400, 'The studies end before they start');
    },
    columns: [
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', required: true },
      { key: 'level', label: 'Level', type: 'select', options: EDU_LEVELS, required: true }, { key: 'institution', label: 'School / institution', required: true, maxLength: 120 },
      { key: 'field_of_study', label: 'Field of study', maxLength: 100 },
      { key: 'from_year', label: 'From', type: 'int', min: 1930, max: 2100 }, { key: 'to_year', label: 'To', type: 'int', min: 1930, max: 2100 },
      { key: 'award', label: 'Diploma / degree', maxLength: 100 }, { key: 'result', label: 'Result', list: false, maxLength: 40 },
      { key: 'notes', label: 'Notes', list: false, wide: true, maxLength: 255 }] },
  { key: 'career', table: 'hr_career', label: 'Career', order: 'employee_id, from_date DESC', dateCol: 'from_date',
    validate: async function (v, old) {
      var a = v.from_date || (old && d10(old.from_date)), b = v.to_date !== undefined ? v.to_date : old && d10(old.to_date);
      if (a && a > today()) throw h.fail(400, 'From: today or earlier');
      if (a && b && b < a) throw h.fail(400, 'The position ends before it starts');
    },
    columns: [
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', required: true },
      { key: 'kind', label: 'Where', type: 'select', options: ['internal', 'external'], def: 'external' },
      { key: 'from_date', label: 'From', type: 'date', required: true }, { key: 'to_date', label: 'To', type: 'date', hint: 'Empty: until now' },
      { key: 'organisation', label: 'Organisation', required: true, maxLength: 120 }, { key: 'position', label: 'Position', required: true, maxLength: 80 },
      { key: 'unit', label: 'Unit / department', list: false, maxLength: 80 },
      { key: 'duties', label: 'Duties and achievements', list: false, wide: true, maxLength: 255 },
      { key: 'leaving_reason', label: 'Reason for leaving', list: false, maxLength: 120 }] }
);
// social insurance and welfare (labour protection, living conditions, social security)
var SCHEMES = ['pension', 'health', 'accident', 'unemployment', 'maternity'];
var WELFARE = ['housing', 'canteen', 'childcare', 'medical', 'culture', 'hardship', 'holiday', 'other'];
REGS.push(
  { key: 'insurance', table: 'hr_social_insurance', label: 'Social insurance', order: "employee_id, FIELD(status, 'active', 'suspended', 'ended'), scheme", dateCol: 'start_date',
    validate: async function (v, old) {
      var a = v.start_date || (old && d10(old.start_date)), b = v.end_date !== undefined ? v.end_date : old && d10(old.end_date);
      if (a && b && b < a) throw h.fail(400, 'The cover ends before it starts');
      if (b && b <= today() && (v.status || (old && old.status)) === 'active') v.status = 'ended';
      var emp = v.employee_id || (old && old.employee_id), sc = v.scheme || (old && old.scheme);
      if ((v.status || (old && old.status) || 'active') === 'active') {
        var dup = await db.one("SELECT COUNT(*) AS n FROM hr_social_insurance WHERE employee_id = ? AND scheme = ? AND status = 'active' AND id <> ?", [emp, sc, old ? old.id : 0]);
        if (Number(dup.n)) throw h.fail(409, 'This employee already has an active ' + sc + ' insurance', { warning: true });
      }
    },
    columns: [
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', required: true },
      { key: 'scheme', label: 'Scheme', type: 'select', options: SCHEMES, required: true }, { key: 'policy_no', label: 'Policy no.', maxLength: 40 },
      { key: 'start_date', label: 'Covered from', type: 'date', required: true }, { key: 'end_date', label: 'Until', type: 'date', hint: 'Empty: still covered' },
      { key: 'employee_share', label: 'Employee / month', type: 'money', min: 0, max: 1e6, def: 0 }, { key: 'farm_share', label: 'Farm / month', type: 'money', min: 0, max: 1e6, def: 0 },
      { key: 'status', label: 'Status', type: 'select', options: ['active', 'suspended', 'ended'], def: 'active' },
      { key: 'notes', label: 'Notes', list: false, wide: true, maxLength: 255 }] },
  { key: 'welfare', table: 'hr_welfare', label: 'Welfare & living conditions', order: 'record_date DESC, id DESC', dateCol: 'record_date',
    validate: async function (v, old) {
      var emp = v.employee_id !== undefined ? v.employee_id : old && old.employee_id;
      var hh = v.household_id !== undefined ? v.household_id : old && old.household_id;
      var dep = v.department_id !== undefined ? v.department_id : old && old.department_id;
      if (!emp && !hh && !dep) throw h.fail(400, 'Name the employee, the household or the unit that benefits');
      var st = v.status || (old && old.status), day = v.record_date || (old && d10(old.record_date));
      if (st === 'provided' && day > today()) throw h.fail(400, 'Welfare is marked provided on or after its date');
    },
    columns: [
      { key: 'record_date', label: 'Date', type: 'date', required: true }, { key: 'category', label: 'Category', type: 'select', options: WELFARE, required: true },
      { key: 'description', label: 'Measure', required: true, wide: true, maxLength: 255 },
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees' }, { key: 'household_id', label: 'Household', type: 'ref', ref: 'households' },
      { key: 'department_id', label: 'Unit', type: 'ref', ref: 'departments' },
      { key: 'beneficiaries', label: 'People', type: 'int', min: 1, max: 100000, def: 1 }, { key: 'amount', label: 'Cost', type: 'money', min: 0, max: 1e8, def: 0 },
      { key: 'status', label: 'Status', type: 'select', options: ['planned', 'provided', 'cancelled'], def: 'planned' }] }
);
OWN_TABLES.push('hr_social_insurance');

// coverage of the active workforce per insurance scheme and welfare by category in a year
router.get('/welfare', h.wrap(async function (req, res) {
  var year = Number(req.query.year) || new Date().getFullYear();
  var active = Number((await db.one("SELECT COUNT(*) AS n FROM hr_employees WHERE status = 'active'")).n);
  var cover = db.num(await db.query("SELECT i.scheme, COUNT(DISTINCT i.employee_id) AS covered, SUM(i.employee_share) AS employee_share, SUM(i.farm_share) AS farm_share " +
    "FROM hr_social_insurance i JOIN hr_employees e ON e.id = i.employee_id AND e.status = 'active' WHERE i.status = 'active' GROUP BY i.scheme"), ['covered', 'employee_share', 'farm_share']);
  var byScheme = {};
  cover.forEach(function (c) { byScheme[c.scheme] = c; });
  var schemes = SCHEMES.map(function (s) {
    var c = byScheme[s] || { covered: 0, employee_share: 0, farm_share: 0 };
    return { scheme: s, covered: c.covered, uncovered: Math.max(0, active - c.covered), pct: active ? Math.round(c.covered / active * 1000) / 10 : 0,
      employee_share: c.employee_share, farm_share: c.farm_share };
  });
  var uninsured = await db.query("SELECT e.id, e.employee_no, e.full_name, d.name AS department_name FROM hr_employees e LEFT JOIN departments d ON d.id = e.department_id " +
    "WHERE e.status = 'active' AND NOT EXISTS (SELECT 1 FROM hr_social_insurance i WHERE i.employee_id = e.id AND i.status = 'active') ORDER BY e.full_name");
  var welfare = db.num(await db.query("SELECT category, COUNT(*) AS measures, SUM(beneficiaries) AS people, SUM(amount) AS amount, " +
    "SUM(status = 'provided') AS provided FROM hr_welfare WHERE YEAR(record_date) = ? AND status <> 'cancelled' GROUP BY category", [year]), ['measures', 'people', 'amount', 'provided']);
  var byCat = {};
  welfare.forEach(function (w) { byCat[w.category] = w; });
  res.json({ year: year, active: active, schemes: schemes, uninsured: uninsured,
    welfare: WELFARE.map(function (c) { return Object.assign({ category: c, measures: 0, people: 0, amount: 0, provided: 0 }, byCat[c] || {}); }),
    monthly: { employee: r2(schemes.reduce(function (a, s) { return a + s.employee_share; }, 0)), farm: r2(schemes.reduce(function (a, s) { return a + s.farm_share; }, 0)) } });
}));
router.use(registers.router('hr', REGS));

// ------------------------------------------------------------------ employee photo (a small JPEG / PNG data URL)
var PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
router.put('/employees/:id/photo', h.wrap(async function (req, res) {
  var img = String((req.body || {}).image || '');
  if (!PHOTO_RE.test(img)) throw h.fail(400, 'Photo: a JPEG, PNG or WebP image is expected');
  if (img.length > 700000) throw h.fail(400, 'Photo: the image is too large (at most about 500 KB)');
  var e = await db.one('SELECT id FROM hr_employees WHERE id = ?', [req.params.id]);
  if (!e) throw h.fail(404, 'Employee not found');
  await db.query('INSERT INTO hr_employee_photos (employee_id, image, updated_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE image = VALUES(image), updated_at = NOW()', [e.id, img]);
  realtime.publish('erp.events', 'register-changed', { area: 'hr', register: 'employees', id: e.id });
  res.json({ ok: true });
}));
router.delete('/employees/:id/photo', h.wrap(async function (req, res) {
  await db.query('DELETE FROM hr_employee_photos WHERE employee_id = ?', [req.params.id]);
  realtime.publish('erp.events', 'register-changed', { area: 'hr', register: 'employees', id: Number(req.params.id) });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ employee directory (photos as small thumbnails come with the list)
router.get('/people', h.wrap(async function (req, res) {
  var rows = db.num(await db.query('SELECT e.id, e.employee_no, e.full_name, e.position, e.status, e.employment_type, e.skill_grade, e.gender, e.birth_date, e.hire_date, ' +
    'e.phone, e.email, e.department_id, d.name AS department_name, p.image AS photo, ' +
    '(SELECT COUNT(*) FROM hr_qualifications q WHERE q.employee_id = e.id AND (q.expires_on IS NULL OR q.expires_on >= CURDATE())) AS valid_quals, ' +
    '(SELECT COUNT(*) FROM hr_qualifications q WHERE q.employee_id = e.id AND q.expires_on BETWEEN CURDATE() AND CURDATE() + INTERVAL 60 DAY) AS expiring, ' +
    '(SELECT MAX(FIELD(ed.level, ' + EDU_LEVELS.map(function (l) { return "'" + l + "'"; }).join(', ') + ')) FROM hr_education ed WHERE ed.employee_id = e.id) AS edu_rank ' +
    'FROM hr_employees e JOIN departments d ON d.id = e.department_id LEFT JOIN hr_employee_photos p ON p.employee_id = e.id ORDER BY d.sort_order, e.full_name'),
  ['skill_grade', 'valid_quals', 'expiring', 'edu_rank']);
  rows.forEach(function (r) { r.education = r.edu_rank ? EDU_LEVELS[r.edu_rank - 1] : null; delete r.edu_rank; r.birth_date = d10(r.birth_date); r.hire_date = d10(r.hire_date); });
  res.json(rows);
}));


/** from / to of a report: dates (to defaults to today, from to `back` days before), from not after to, at most 3 years */
function period(src, back) {
  var to = src.to || today(), from = src.from || dates.ymd(dates.addDays(dates.parse(to), -back));
  if (!dates.valid(to) || !dates.valid(from) || String(to).length !== 10 || String(from).length !== 10) throw h.fail(400, 'From and to: dates YYYY-MM-DD');
  if (from > to) throw h.fail(400, 'From must not be after to');
  if (dates.daysBetween(from, to) > 1100) throw h.fail(400, 'At most 3 years at a time');
  return { from: from, to: to };
}

// ------------------------------------------------------------------ worked hours from production orders
async function orderHours(from, to) {
  return db.num(await db.query("SELECT e.id AS employee_id, o.order_date, o.category, o.crop, o.department_id, w.actual_hours AS hours FROM mes_order_workers w " +
    "JOIN mes_production_orders o ON o.id = w.order_id JOIN hr_employees e ON e.user_id = w.user_id " +
    "WHERE o.status = 'completed' AND o.order_date BETWEEN ? AND ? AND w.actual_hours > 0", [from, to]), ['hours']);
}

// HR-005: derive attendance from the worked hours of completed orders; hand-kept days are left alone
router.post('/attendance/derive', h.wrap(async function (req, res) {
  var b = req.body || {};
  var rg = period(b, 6), to = rg.to, from = rg.from;
  if (from > to || to > today()) throw h.fail(400, 'Choose a past period');
  if (dates.daysBetween(from, to) > 62) throw h.fail(400, 'Derive at most two months at a time');
  var rows = await orderHours(from, to);
  var days = {};
  rows.forEach(function (r) {
    var k = r.employee_id + '|' + String(r.order_date).slice(0, 10);
    days[k] = (days[k] || 0) + r.hours;
  });
  var made = 0, kept = 0;
  await db.transaction(async function (q) {
    var keys = Object.keys(days);
    for (var i = 0; i < keys.length; i++) {
      var p = keys[i].split('|');
      var ex = (await q('SELECT id, source FROM hr_attendance WHERE employee_id = ? AND work_date = ?', [p[0], p[1]]))[0];
      if (ex && ex.source === 'manual') { kept++; continue; }
      var hrs = Math.min(16, r1(days[keys[i]]));
      if (ex) await q("UPDATE hr_attendance SET status = 'present', hours = ? WHERE id = ?", [hrs, ex.id]);
      else await q("INSERT INTO hr_attendance (employee_id, work_date, status, hours, source) VALUES (?, ?, 'present', ?, 'orders')", [p[0], p[1], hrs]);
      made++;
    }
  });
  res.json({ ok: true, from: from, to: to, derived: made, kept_manual: kept });
}));

// HR-006 / HR-007: labour allocation by unit, process and crop
router.get('/labour', h.wrap(async function (req, res) {
  var rg = period(req.query, 29), to = rg.to, from = rg.from;
  var rows = await orderHours(from, to);
  var depts = {};
  (await db.query('SELECT id, name FROM departments')).forEach(function (d) { depts[d.id] = d.name; });
  function group(key, label) {
    var m = {};
    rows.forEach(function (r) {
      var k = r[key] || 'other';
      var g = m[k] || (m[k] = { key: k, label: label ? label(k) : k, hours: 0, people: {} });
      g.hours += r.hours; g.people[r.employee_id] = 1;
    });
    return Object.keys(m).map(function (k) { var g = m[k]; return { key: g.key, label: g.label, hours: r1(g.hours), people: Object.keys(g.people).length }; })
      .sort(function (a, b) { return b.hours - a.hours; });
  }
  var byDay = {};
  rows.forEach(function (r) { var d = String(r.order_date).slice(0, 10); byDay[d] = (byDay[d] || 0) + r.hours; });
  res.json({ from: from, to: to, total_hours: r1(rows.reduce(function (a, r) { return a + r.hours; }, 0)),
    by_department: group('department_id', function (k) { return depts[k] || k; }), by_process: group('category'), by_crop: group('crop'),
    by_day: Object.keys(byDay).sort().map(function (d) { return { date: d, hours: r1(byDay[d]) }; }) });
}));

// HR-012: utilisation per employee - worked days vs available working days
router.get('/utilisation', h.wrap(async function (req, res) {
  var rg = period(req.query, 29), to = rg.to, from = rg.from;
  var hpd = await settings.num('hr.hours_per_workday', 8);
  var days = dates.daysBetween(from, to);
  var workdays = 0;
  for (var i = 0; i < days; i++) if (dates.addDays(dates.parse(from), i).getDay() !== 0) workdays++;
  var emp = await db.query("SELECT e.id, e.employee_no, e.full_name, e.department_id, d.name AS department_name, e.skill_grade, e.position FROM hr_employees e " +
    "JOIN departments d ON d.id = e.department_id WHERE e.status = 'active' ORDER BY d.sort_order, e.full_name");
  var att = {};
  db.num(await db.query("SELECT employee_id, SUM(status = 'present') AS present, SUM(status IN ('absent')) AS absent, SUM(status IN ('leave', 'sick', 'holiday')) AS excused, " +
    'SUM(hours) AS hours FROM hr_attendance WHERE work_date BETWEEN ? AND ? GROUP BY employee_id', [from, to]), ['present', 'absent', 'excused', 'hours'])
    .forEach(function (a) { att[a.employee_id] = a; });
  var rows = emp.map(function (e) {
    var a = att[e.id] || { present: 0, absent: 0, excused: 0, hours: 0 };
    var avail = Math.max(0, workdays - a.excused);
    return Object.assign(e, { present: a.present, absent: a.absent, excused: a.excused, hours: r1(a.hours), available_days: avail,
      utilisation_pct: avail ? r1(a.hours / (avail * hpd) * 100) : 0 });
  });
  var byDept = {};
  rows.forEach(function (r) {
    var d = byDept[r.department_id] || (byDept[r.department_id] = { department_id: r.department_id, department_name: r.department_name, people: 0, hours: 0, capacity: 0 });
    d.people++; d.hours += r.hours; d.capacity += r.available_days * hpd;
  });
  res.json({ from: from, to: to, workdays: workdays, hours_per_day: hpd, employees: rows,
    by_department: Object.keys(byDept).map(function (k) { var d = byDept[k]; d.hours = r1(d.hours); d.utilisation_pct = d.capacity ? r1(d.hours / d.capacity * 100) : 0; return d; }) });
}));

// ------------------------------------------------------------------ remuneration (HR-013, HR-014)
function monthRange(period) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period || '')) throw h.fail(400, 'Period: YYYY-MM');
  var y = Number(period.slice(0, 4)), m = Number(period.slice(5));
  return { from: period + '-01', to: dates.ymd(new Date(y, m, 0)) };
}
async function payCalc(period) {
  var rg = monthRange(period);
  var pv = await settings.num('hr.point_value', 1.6);
  var gf = await finance.gradeFactors();
  var emp = await db.query('SELECT e.id, e.employee_no, e.full_name, e.skill_grade, e.department_id, d.name AS department_name FROM hr_employees e ' +
    'JOIN departments d ON d.id = e.department_id ORDER BY d.sort_order, e.full_name');
  var hrs = {};
  (await orderHours(rg.from, rg.to)).forEach(function (r) {
    var x = hrs[r.employee_id] || (hrs[r.employee_id] = { hours: 0, days: {} });
    x.hours += r.hours; x.days[String(r.order_date).slice(0, 10)] = 1;
  });
  var settled = {};
  db.num(await db.query('SELECT r.*, u.full_name AS settled_by_name FROM hr_remuneration r LEFT JOIN users u ON u.id = r.settled_by WHERE r.period = ?', [period]),
    ['workdays', 'hours', 'work_points', 'point_value', 'base_amount', 'bonus', 'amount']).forEach(function (r) { settled[r.employee_id] = r; });
  var lines = emp.map(function (e) {
    if (settled[e.id]) return Object.assign({ employee_no: e.employee_no, full_name: e.full_name, department_name: e.department_name, skill_grade: e.skill_grade, settled: true }, settled[e.id]);
    var x = hrs[e.id] || { hours: 0, days: {} };
    var f = finance.factor(gf, e.skill_grade);
    var pts = r1(x.hours * f);
    return { employee_id: e.id, employee_no: e.employee_no, full_name: e.full_name, department_name: e.department_name, skill_grade: e.skill_grade, factor: f,
      workdays: Object.keys(x.days).length, hours: r1(x.hours), work_points: pts, point_value: pv, base_amount: r2(pts * pv), bonus: 0, amount: r2(pts * pv), settled: false };
  }).filter(function (l) { return l.hours > 0 || l.settled; });
  return { period: period, from: rg.from, to: rg.to, point_value: pv, grade_factors: gf, settled: lines.length > 0 && lines.every(function (l) { return l.settled; }),
    lines: lines, total: r2(lines.reduce(function (a, l) { return a + l.amount; }, 0)), hours: r1(lines.reduce(function (a, l) { return a + l.hours; }, 0)) };
}
router.get('/pay', h.wrap(async function (req, res) { res.json(await payCalc(req.query.period || today().slice(0, 7))); }));

router.post('/pay/settle', h.wrap(async function (req, res) {
  var b = req.body || {};
  var calc = await payCalc(b.period);
  if (calc.to >= today()) throw h.fail(409, 'A month is settled after it has ended', { warning: true });
  var open = calc.lines.filter(function (l) { return !l.settled; });
  if (!open.length) throw h.fail(409, calc.lines.length ? 'This month is already settled' : 'Nobody worked in this month', { warning: true });
  var bonus = b.bonuses || {};
  Object.keys(bonus).forEach(function (k) {
    var x = Number(bonus[k] || 0);
    if (!isFinite(x) || x < 0 || x >= 1e7) throw h.fail(400, 'A bonus is 0 or more and below 10,000,000');
  });
  var total = 0;
  await db.transaction(async function (q) {
    for (var i = 0; i < open.length; i++) {
      var l = open[i];
      var bo = r2(Math.max(0, Number(bonus[l.employee_id]) || 0));
      var amt = r2(l.base_amount + bo);
      total += amt;
      await q('INSERT INTO hr_remuneration (employee_id, period, workdays, hours, work_points, point_value, base_amount, bonus, amount, settled_by, settled_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())', [l.employee_id, calc.period, l.workdays, l.hours, l.work_points, l.point_value, l.base_amount, bo, amt, req.user.id]);
    }
    await finance.post(q, { date: calc.to, kind: 'expense', category: 'labour', amount: total, ref_type: 'payroll', description: 'Remuneration ' + calc.period + ', ' + open.length + ' employees',
      user_id: req.user.id });
    await bus.emit(q, 'erp.payroll.settled', { period: calc.period, employees: open.length, total: r2(total), text: 'Remuneration ' + calc.period + ' settled: ' + r2(total) },
      { user_id: req.user.id });
  });
  res.json(await payCalc(calc.period));
}));

// ------------------------------------------------------------------ overview and employee card
router.get('/overview', h.wrap(async function (req, res) {
  var from = dates.ymd(dates.addDays(new Date(), -29));
  var heads = db.num(await db.query("SELECT d.id, d.name, COUNT(e.id) AS people, SUM(e.status = 'active') AS active, AVG(e.skill_grade) AS grade FROM departments d " +
    'JOIN hr_employees e ON e.department_id = d.id GROUP BY d.id, d.name ORDER BY d.sort_order'), ['people', 'active', 'grade']);
  var grades = db.num(await db.query("SELECT skill_grade AS grade, COUNT(*) AS n FROM hr_employees WHERE status = 'active' GROUP BY skill_grade ORDER BY skill_grade"), ['n']);
  var att = db.num(await db.query("SELECT SUM(status = 'present') AS present, SUM(status = 'absent') AS absent, SUM(status <> 'holiday') AS n, SUM(hours) AS hours FROM hr_attendance WHERE work_date >= ?", [from]),
    ['present', 'absent', 'n', 'hours'])[0];
  var expiring = await db.query("SELECT q.*, e.full_name FROM hr_qualifications q JOIN hr_employees e ON e.id = q.employee_id WHERE q.expires_on IS NOT NULL AND q.expires_on <= DATE_ADD(CURDATE(), INTERVAL 60 DAY) ORDER BY q.expires_on");
  var trainings = await db.query("SELECT t.*, (SELECT COUNT(*) FROM hr_training_attendees a WHERE a.training_id = t.id) AS attendees FROM hr_trainings t WHERE t.status = 'planned' ORDER BY t.start_date LIMIT 8");
  var safety = await db.query("SELECT s.*, e.full_name FROM hr_safety_records s LEFT JOIN hr_employees e ON e.id = s.employee_id WHERE s.kind = 'incident' ORDER BY s.record_date DESC LIMIT 6");
  var hh = db.num(await db.query('SELECT COUNT(*) AS n, SUM(members) AS members, SUM(labour_capable) AS capable FROM hr_households'), ['n', 'members', 'capable'])[0];
  var active = heads.reduce(function (a, d) { return a + d.active; }, 0);
  res.json({ kpi: { employees: active, households: hh.n, labour_capable: hh.capable || 0, attendance_pct: att.n ? r1(att.present / att.n * 100) : null,
    hours_30d: r1(att.hours), expiring: expiring.length, incidents_30d: safety.filter(function (s) { return String(s.record_date).slice(0, 10) >= from; }).length },
  by_department: heads.map(function (d) { d.grade = r1(d.grade); return d; }), grades: grades, expiring: expiring, trainings: trainings, incidents: safety });
}));

router.get('/employees/:id/card', h.wrap(async function (req, res) {
  var e = await db.one('SELECT e.*, d.name AS department_name, hh.household_no, hh.head_name, u.username FROM hr_employees e JOIN departments d ON d.id = e.department_id ' +
    'LEFT JOIN hr_households hh ON hh.id = e.household_id LEFT JOIN users u ON u.id = e.user_id WHERE e.id = ?', [req.params.id]);
  if (!e) throw h.fail(404, 'Employee not found');
  e.qualifications = await db.query('SELECT * FROM hr_qualifications WHERE employee_id = ? ORDER BY issued_on DESC', [e.id]);
  e.skills = await db.query('SELECT s.*, u.full_name AS assessor_name FROM hr_skill_assessments s LEFT JOIN users u ON u.id = s.assessor_id WHERE s.employee_id = ? ORDER BY s.assessed_on DESC', [e.id]);
  e.trainings = await db.query('SELECT t.code, t.title, t.start_date, t.hours, t.status, a.result FROM hr_training_attendees a JOIN hr_trainings t ON t.id = a.training_id WHERE a.employee_id = ? ORDER BY t.start_date DESC', [e.id]);
  e.safety = await db.query('SELECT * FROM hr_safety_records WHERE employee_id = ? ORDER BY record_date DESC', [e.id]);
  e.pay = db.num(await db.query('SELECT period, workdays, hours, work_points, amount FROM hr_remuneration WHERE employee_id = ? ORDER BY period DESC LIMIT 12', [e.id]), ['workdays', 'hours', 'work_points', 'amount']);
  e.attendance = db.num(await db.query("SELECT DATE_FORMAT(work_date, '%Y-%m') AS month, SUM(status = 'present') AS present, SUM(status <> 'present') AS other, SUM(hours) AS hours " +
    'FROM hr_attendance WHERE employee_id = ? GROUP BY month ORDER BY month DESC LIMIT 12', [e.id]), ['present', 'other', 'hours']);
  var photo = await db.one('SELECT image, updated_at FROM hr_employee_photos WHERE employee_id = ?', [e.id]);
  e.photo = photo ? photo.image : null;
  e.family = await db.query('SELECT * FROM hr_family_members WHERE employee_id = ? ORDER BY FIELD(relation, ' + RELATIONS.map(function (r) { return "'" + r + "'"; }).join(', ') + '), birth_date', [e.id]);
  e.education = await db.query('SELECT * FROM hr_education WHERE employee_id = ? ORDER BY COALESCE(to_year, 9999) DESC, from_year DESC', [e.id]);
  e.career = await db.query('SELECT * FROM hr_career WHERE employee_id = ? ORDER BY to_date IS NULL DESC, from_date DESC', [e.id]);
  var tot = db.num(await db.query("SELECT SUM(status = 'present') AS days, SUM(hours) AS hours, SUM(status <> 'holiday') AS n FROM hr_attendance WHERE employee_id = ? AND work_date >= CURDATE() - INTERVAL 365 DAY", [e.id]), ['days', 'hours', 'n'])[0];
  var paid = db.num(await db.query('SELECT SUM(amount) AS amount FROM hr_remuneration WHERE employee_id = ? AND period >= DATE_FORMAT(CURDATE() - INTERVAL 12 MONTH, \'%Y-%m\')', [e.id]), ['amount'])[0];
  e.year = { days: tot.days || 0, hours: r1(tot.hours), attendance_pct: tot.n ? r1(tot.days / tot.n * 100) : null, paid: r2(paid.amount || 0) };
  e.household_members = e.household_id ? await db.query('SELECT id, employee_no, full_name, position, status FROM hr_employees WHERE household_id = ? AND id <> ? ORDER BY full_name', [e.household_id, e.id]) : [];
  e.settlement = e.household_id ? await db.one('SELECT f.name FROM hr_households hh JOIN lm_map_features f ON f.code = hh.settlement_code WHERE hh.id = ?', [e.household_id]) : null;
  e.settlement = e.settlement ? e.settlement.name : null;
  e.options = { relations: RELATIONS, education_levels: EDU_LEVELS, employment: EMPLOYMENT, marital: MARITAL, blood: BLOOD, qualification_categories: QUAL_CATS };
  res.json(e);
}));

module.exports = router;
