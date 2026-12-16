// Prices and unit costs from the prices table (edited in ERP Finance, "Prices & unit costs"). The ERP and MES plans and
// the CPS models read them here. Nothing has a built-in fallback: a missing row is reported, not guessed.
var db = require('./db');
var h = require('./http');

// rows the planning and the CPS models need: they can be repriced but not renamed or deleted
var PLAN_ITEMS = ['labor_md', 'machine_h'];
var SCENARIO_ITEMS = ['nitrogen_kg', 'irrigation_water_m3', 'weeding_ha', 'rice_base_cost_ha', 'wheat_base_cost_ha', 'pest_standard_ha', 'pest_intensive_ha'];
var SYSTEM_ITEMS = PLAN_ITEMS.concat(SCENARIO_ITEMS);

async function all() {
  var out = {};
  (await db.query('SELECT item, value FROM prices')).forEach(function (p) { out[p.item] = Number(p.value); });
  return out;
}

// all prices, after checking that the given items are there
async function need(items) {
  var p = await all();
  var missing = items.filter(function (k) { return !(k in p); });
  if (missing.length) throw h.fail(409, 'The prices table has no ' + missing.join(', ') + ': add them in ERP Finance, Prices & unit costs');
  return p;
}

// The value of a tonne harvested, by variety (cultivar id): its seed price x its seed recovery (the share of the harvest that
// becomes certified seed). The ERP plan, the MES plans and the CPS models all value production this way, so their revenues
// agree. A variety without a seed price or seed recovery is reported; nothing is guessed.
async function seedValues() {
  var rows = await db.query('SELECT id, name, seed_price, seed_recovery FROM cultivars');
  var bad = rows.filter(function (r) { return !(Number(r.seed_price) > 0) || !(Number(r.seed_recovery) > 0); });
  if (bad.length) {
    throw h.fail(409, 'No seed price or seed recovery for ' + bad.map(function (r) { return r.name; }).join(', ') +
      ': complete the varieties in ERP Planning, Crops & varieties');
  }
  var out = {};
  rows.forEach(function (r) { out[r.id] = Number(r.seed_price) * Number(r.seed_recovery); });
  return out;
}

// the unit costs of a CPS production scenario
async function scenarioCosts() {
  var p = await need(SCENARIO_ITEMS);
  return {
    n_per_kg: p.nitrogen_kg, water_per_m3: p.irrigation_water_m3, weeding_per_ha: p.weeding_ha,
    base_per_ha: { rice: p.rice_base_cost_ha, wheat: p.wheat_base_cost_ha },
    pest_per_ha: { none: 0, standard: p.pest_standard_ha, intensive: p.pest_intensive_ha }
  };
}

module.exports = { all: all, need: need, seedValues: seedValues, scenarioCosts: scenarioCosts, PLAN_ITEMS: PLAN_ITEMS, SCENARIO_ITEMS: SCENARIO_ITEMS,
  SYSTEM_ITEMS: SYSTEM_ITEMS };
