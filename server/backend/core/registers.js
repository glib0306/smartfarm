// Register engine for the ERP areas: one definition per register (table, columns, rules) drives the list, read,
// create, update and delete endpoints and, through GET /meta, the generic register screens of the front end.
// Business logic stays in each area's own endpoints and in the `validate` / `after` hooks of a definition.
//
// column: { key, label, type, required, options, ref, min, max, def, list, form, hint, wide }
//   type: text | textarea | int | num | money | date | select | ref | bool
//   ref:  a key of REFS (a list of { value, label } the column must point into)
//   list: false hides the column in the table; form: false hides it in the form (set by the server)
// register: { key, table, label, columns, order, number: { col, prefix }, create, edit, remove, uses, validate, after }
var express = require('express');
var db = require('./db');
var h = require('./http');
var realtime = require('../realtime');

// option lists referenced by columns: SQL returning value / label (+ optional group)
var REFS = {
  departments: "SELECT id AS value, name AS label FROM departments WHERE status = 'active' ORDER BY sort_order, id",
  teams: "SELECT id AS value, name AS label FROM departments WHERE level = 3 AND status = 'active' ORDER BY sort_order, id",
  users: "SELECT id AS value, CONCAT(full_name, ' (', username, ')') AS label FROM users WHERE active = 1 AND approved = 1 ORDER BY full_name",
  employees: "SELECT id AS value, CONCAT(full_name, ' · ', employee_no) AS label, department_id AS grp FROM hr_employees ORDER BY full_name",
  households: "SELECT id AS value, CONCAT(household_no, ' · ', head_name) AS label FROM hr_households ORDER BY household_no",
  trainings: "SELECT id AS value, CONCAT(code, ' · ', title) AS label FROM hr_trainings ORDER BY start_date DESC",
  fields: "SELECT id AS value, CONCAT(soil_no, ' · ', crop, ' · ', area_ha, ' ha') AS label FROM fields ORDER BY id",
  cultivars: "SELECT id AS value, name AS label FROM cultivars ORDER BY crop, id",
  features: "SELECT code AS value, name AS label FROM lm_map_features WHERE kind <> 'parcel' ORDER BY name",
  settlements: "SELECT code AS value, name AS label FROM lm_map_features WHERE kind = 'settlement' ORDER BY name",
  equipment: "SELECT id AS value, CONCAT(designation, ' · ', equipment_no) AS label FROM equipment ORDER BY type, id",
  equipment_types: 'SELECT type AS value, type AS label FROM machine_types ORDER BY type',
  materials: "SELECT id AS value, CONCAT(name, ' (', unit, ')') AS label, category AS grp FROM sfm_materials ORDER BY category, name",
  warehouses: "SELECT id AS value, CONCAT(code, ' · ', name) AS label FROM sfm_warehouses ORDER BY code",
  suppliers: "SELECT id AS value, name AS label FROM sfm_suppliers ORDER BY name",
  batches: "SELECT id AS value, batch_no AS label FROM sfm_seed_batches ORDER BY produced_on DESC, id DESC",
  tm_plans: "SELECT id AS value, CONCAT(plan_no, ' · ', title) AS label FROM tm_plans ORDER BY year DESC, plan_no",
  tm_projects: "SELECT id AS value, CONCAT(code, ' · ', title) AS label FROM tm_projects ORDER BY code",
  tm_documents: "SELECT id AS value, CONCAT(code, ' v', version, ' · ', title) AS label FROM tm_documents ORDER BY code",
  water_sources: "SELECT id AS value, CONCAT(code, ' · ', name) AS label FROM wm_sources ORDER BY code",
  pumps: 'SELECT id AS value, name AS label FROM irrigation_pumps ORDER BY id',
  canals: 'SELECT id AS value, name AS label FROM irrigation_canals ORDER BY id',
  standards: "SELECT id AS value, CONCAT(code, ' · ', title) AS label, subject_type AS grp FROM qm_standards ORDER BY code",
  deviations: "SELECT id AS value, CONCAT(dev_no, ' · ', LEFT(description, 50)) AS label FROM qm_deviations ORDER BY id DESC",
  maintenance_plans: "SELECT p.id AS value, CONCAT(e.designation, ' · ', p.task) AS label FROM fem_maintenance_plans p JOIN equipment e ON e.id = p.equipment_id ORDER BY e.id, p.id",
  processes: "SELECT id AS value, CONCAT(code, ' · ', name) AS label FROM po_processes ORDER BY code",
  orders: "SELECT id AS value, CONCAT(order_no, ' · ', process) AS label FROM mes_production_orders ORDER BY id DESC LIMIT 300",
  harvests: "SELECT h.id AS value, CONCAT(h.harvest_no, ' · ', f.soil_no) AS label FROM pm_harvests h JOIN fields f ON f.id = h.field_id ORDER BY h.id DESC",
  greenhouses: "SELECT id AS value, CONCAT(code, ' · ', name) AS label FROM cps_greenhouses ORDER BY code",
  sensors: "SELECT id AS value, CONCAT(sensor_no, ' · ', name) AS label, kind AS grp FROM cps_sensors ORDER BY sensor_no",
  device_groups: "SELECT id AS value, CONCAT(code, ' · ', name) AS label FROM iot_device_groups ORDER BY code",
  facilities: "SELECT id AS value, CONCAT(code, ' · ', name) AS label FROM wm_facilities ORDER BY code",
  controllers: "SELECT id AS value, CONCAT(code, ' · ', name) AS label FROM acs_controllers ORDER BY code",
  animals: "SELECT id AS value, CONCAT(tag_no, ' · ', species, IF(name IS NULL, '', CONCAT(' ', name))) AS label FROM fem_draught_animals ORDER BY tag_no"
};
// table and key of each ref, for the existence check on save
var REF_TABLE = {
  departments: ['departments', 'id'], teams: ['departments', 'id'], users: ['users', 'id'], employees: ['hr_employees', 'id'],
  households: ['hr_households', 'id'], trainings: ['hr_trainings', 'id'], fields: ['fields', 'id'], cultivars: ['cultivars', 'id'],
  features: ['lm_map_features', 'code'], settlements: ['lm_map_features', 'code'], equipment: ['equipment', 'id'],
  equipment_types: ['machine_types', 'type'], materials: ['sfm_materials', 'id'], warehouses: ['sfm_warehouses', 'id'],
  suppliers: ['sfm_suppliers', 'id'], batches: ['sfm_seed_batches', 'id'], tm_plans: ['tm_plans', 'id'], tm_projects: ['tm_projects', 'id'],
  tm_documents: ['tm_documents', 'id'], water_sources: ['wm_sources', 'id'], pumps: ['irrigation_pumps', 'id'], canals: ['irrigation_canals', 'id'],
  standards: ['qm_standards', 'id'], deviations: ['qm_deviations', 'id'], maintenance_plans: ['fem_maintenance_plans', 'id'],
  processes: ['po_processes', 'id'], orders: ['mes_production_orders', 'id'], harvests: ['pm_harvests', 'id'],
  greenhouses: ['cps_greenhouses', 'id'], sensors: ['cps_sensors', 'id'], device_groups: ['iot_device_groups', 'id'], facilities: ['wm_facilities', 'id'],
  controllers: ['acs_controllers', 'id'], animals: ['fem_draught_animals', 'id']
};

async function options(keys) {
  var out = {};
  for (var i = 0; i < keys.length; i++) out[keys[i]] = await db.query(REFS[keys[i]]);
  return out;
}

function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }

// next document number PREFIX-YYYY-NNNN (per prefix and year)
async function nextNo(q, table, col, prefix, day) {
  var key = prefix + '-' + String(day || new Date().toISOString()).slice(0, 4) + '-';
  // a locking read: two transactions numbering the same register at once wait for each other, and the second sees the
  // number the first took (a plain read gave both the same number)
  var r = await q('SELECT ' + col + ' AS n FROM ' + table + ' WHERE ' + col + ' LIKE ? ORDER BY ' + col + ' DESC LIMIT 1 FOR UPDATE', [key + '%']);
  return key + pad(r.length ? parseInt(String(r[0].n).slice(key.length), 10) + 1 : 1, 4);
}

// a real calendar date: the database (non-strict sql_mode) would store 2026-02-30 as 0000-00-00, outside every period
function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && require('./dates').valid(s); }

// coerce and check one submitted value against its column
async function coerce(c, raw, q) {
  var v = raw;
  if (v === '' || v === undefined) v = null;
  if (v === null) {
    if (c.required) throw h.fail(400, c.label + ' is required');
    return null;
  }
  switch (c.type) {
    case 'int': case 'num': case 'money':
      v = Number(v);
      if (!isFinite(v)) throw h.fail(400, c.label + ' must be a number');
      if (c.type === 'int') v = Math.round(v);
      if (c.min !== undefined && v < c.min) throw h.fail(400, c.label + ' must be at least ' + c.min);
      if (c.max !== undefined && v > c.max) throw h.fail(400, c.label + ' must be at most ' + c.max);
      return v;
    case 'date':
      v = String(v).slice(0, 10);
      if (!isDate(v)) throw h.fail(400, c.label + ' must be a date');
      return v;
    case 'bool': return v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0;
    case 'select':
      if (c.options.indexOf(v) < 0) throw h.fail(400, c.label + ': choose one of ' + c.options.join(', '));
      return v;
    case 'ref': {
      var t = REF_TABLE[c.ref];
      if (!(await q('SELECT 1 AS x FROM ' + t[0] + ' WHERE ' + t[1] + ' = ?', [v])).length) throw h.fail(400, c.label + ': not found');
      return t[1] === 'id' ? Number(v) : v;
    }
    default:
      v = String(v).trim();
      if (c.required && !v) throw h.fail(400, c.label + ' is required');
      if (c.maxLength && v.length > c.maxLength) throw h.fail(400, c.label + ' is too long (max ' + c.maxLength + ')');
      return v;
  }
}

function clientColumns(reg) {
  return reg.columns.map(function (c) {
    var o = { key: c.key, label: c.label, type: c.type || 'text' };
    ['required', 'options', 'ref', 'min', 'max', 'def', 'hint', 'wide', 'unit'].forEach(function (k) { if (c[k] !== undefined) o[k] = c[k]; });
    o.list = c.list !== false;
    o.form = c.form !== false && !(reg.number && reg.number.col === c.key);
    return o;
  });
}

// Express router for one area's registers. Mount it after the area's permission check.
function router(area, regs) {
  var r = express.Router();
  var byKey = {};
  regs.forEach(function (g) { byKey[g.key] = g; });
  var refKeys = [];
  regs.forEach(function (g) { g.columns.forEach(function (c) { if (c.type === 'ref' && refKeys.indexOf(c.ref) < 0) refKeys.push(c.ref); }); (g.refs || []).forEach(function (k) { if (refKeys.indexOf(k) < 0) refKeys.push(k); }); });

  function reg(req) {
    var g = byKey[req.params.reg];
    if (!g) throw h.fail(404, 'Unknown register');
    return g;
  }
  function numCols(g) { return g.columns.filter(function (c) { return ['num', 'money', 'int'].indexOf(c.type) >= 0; }).map(function (c) { return c.key; }); }

  r.get('/meta', h.wrap(async function (req, res) {
    var out = {};
    regs.forEach(function (g) {
      out[g.key] = { label: g.label, columns: clientColumns(g), create: g.create !== false, edit: g.edit !== false, remove: g.remove !== false, note: g.note || null,
        dateCol: g.dateCol || null };
    });
    res.json({ area: area, registers: out, options: await options(refKeys) });
  }));

  r.get('/r/:reg', h.wrap(async function (req, res) {
    var g = reg(req);
    var where = [];
    var params = [];
    g.columns.forEach(function (c) {
      if (req.query[c.key] !== undefined && req.query[c.key] !== '') { where.push('`' + c.key + '` = ?'); params.push(req.query[c.key]); }
    });
    if ((req.query.from && !isDate(req.query.from)) || (req.query.to && !isDate(req.query.to))) throw h.fail(400, 'From and to: dates YYYY-MM-DD');
    if (req.query.from && g.dateCol) { where.push('`' + g.dateCol + '` >= ?'); params.push(req.query.from); }
    if (req.query.to && g.dateCol) { where.push('`' + g.dateCol + '` <= ?'); params.push(req.query.to); }
    if (req.query.q) {
      var texts = g.columns.filter(function (c) { return !c.type || c.type === 'text' || c.type === 'textarea'; });
      if (texts.length) { where.push('(' + texts.map(function (c) { return '`' + c.key + '` LIKE ?'; }).join(' OR ') + ')'); texts.forEach(function () { params.push('%' + req.query.q + '%'); }); }
    }
    var rows = await db.query('SELECT * FROM ' + g.table + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY ' + (g.order || 'id DESC') +
      ' LIMIT ' + Math.max(1, Math.min(5000, Math.floor(Number(req.query.limit)) || 2000)), params);
    rows = db.num(rows, numCols(g));
    if (g.decorate) rows = await g.decorate(rows);
    res.json(rows);
  }));

  r.get('/r/:reg/:id', h.wrap(async function (req, res) {
    var g = reg(req);
    var row = await db.one('SELECT * FROM ' + g.table + ' WHERE id = ?', [req.params.id]);
    if (!row) throw h.fail(404, g.label + ': record not found');
    res.json(db.num([row], numCols(g))[0]);
  }));

  async function save(req, res, isNew) {
    var g = reg(req);
    if (isNew ? g.create === false : g.edit === false) throw h.fail(405, g.label + ' records are ' + (isNew ? 'created' : 'changed') + ' by their own workflow, not here');
    var b = req.body || {};
    var ctx = { user: req.user, area: area };
    var id = await db.transaction(async function (q) {
      var old = null;
      if (!isNew) {
        old = (await q('SELECT * FROM ' + g.table + ' WHERE id = ? FOR UPDATE', [req.params.id]))[0];
        if (!old) throw h.fail(404, g.label + ': record not found');
        if (g.locked && g.locked(old)) throw h.fail(409, g.locked(old), { warning: true });
      }
      var v = {};
      for (var i = 0; i < g.columns.length; i++) {
        var c = g.columns[i];
        if (c.form === false || (g.number && g.number.col === c.key)) continue;
        if (!isNew && b[c.key] === undefined) continue;
        var raw = b[c.key] === undefined ? c.def : b[c.key];
        v[c.key] = await coerce(c, raw, q);
      }
      if (g.validate) await g.validate(v, old, ctx, q);
      if (isNew && g.number) v[g.number.col] = await nextNo(q, g.table, g.number.col, g.number.prefix, v[g.number.dateCol] || null);
      if (isNew && g.stamp) Object.assign(v, g.stamp(ctx));
      var cols = Object.keys(v);
      var rid;
      try {
        if (isNew) {
          rid = (await q('INSERT INTO ' + g.table + ' (' + cols.map(function (k) { return '`' + k + '`'; }).join(', ') + ') VALUES (' +
            cols.map(function () { return '?'; }).join(', ') + ')', cols.map(function (k) { return v[k]; }))).insertId;
        } else {
          rid = old.id;
          if (cols.length) await q('UPDATE ' + g.table + ' SET ' + cols.map(function (k) { return '`' + k + '` = ?'; }).join(', ') + ' WHERE id = ?', cols.map(function (k) { return v[k]; }).concat([rid]));
        }
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') throw h.fail(409, g.label + ': a record with this code or number already exists');
        throw e;
      }
      if (g.after) await g.after(q, Object.assign({}, old || {}, v, { id: rid }), old, ctx);
      return rid;
    });
    realtime.publish('erp.events', 'register-changed', { area: area, register: g.key, id: id });
    var row = await db.one('SELECT * FROM ' + g.table + ' WHERE id = ?', [id]);
    res.json(db.num([row], numCols(g))[0]);
  }

  r.post('/r/:reg', h.wrap(function (req, res) { return save(req, res, true); }));
  r.put('/r/:reg/:id', h.wrap(function (req, res) { return save(req, res, false); }));

  r.delete('/r/:reg/:id', h.wrap(async function (req, res) {
    var g = reg(req);
    if (g.remove === false) throw h.fail(405, g.label + ' records are kept as history and cannot be deleted');
    var row = await db.one('SELECT * FROM ' + g.table + ' WHERE id = ?', [req.params.id]);
    if (!row) throw h.fail(404, g.label + ': record not found');
    if (g.locked && g.locked(row)) throw h.fail(409, g.locked(row), { warning: true });
    var uses = g.uses || [];
    for (var i = 0; i < uses.length; i++) {
      var u = uses[i];
      var n = await db.one('SELECT COUNT(*) AS n FROM ' + u[0] + ' WHERE ' + u[1] + ' = ?', [row.id]);
      if (Number(n.n)) throw h.fail(409, 'Still used by ' + n.n + ' ' + u[2] + '; it cannot be deleted', { warning: true });
    }
    await db.transaction(async function (q) {
      if (g.beforeDelete) await g.beforeDelete(q, row, { user: req.user });
      await q('DELETE FROM ' + g.table + ' WHERE id = ?', [row.id]);
    });
    realtime.publish('erp.events', 'register-changed', { area: area, register: g.key, id: row.id, deleted: true });
    res.json({ ok: true });
  }));
  return r;
}

module.exports = { router: router, nextNo: nextNo, options: options, REFS: REFS, isDate: isDate };
