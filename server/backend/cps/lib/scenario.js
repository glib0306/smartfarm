// CPS production scenarios (SRS 5.5, CPS-029, CPS-031, CPS-032): yield, cost and margin of alternative production
// conditions on the current fields. Each field starts from its measured state (land grade, growth performance, weeds,
// pest pressure); a scenario sets the weather, irrigation level, nitrogen rate, pest control and weeding. A Monte-Carlo
// run (seeded, so the same scenario gives the same answer) spreads weather and field variation into P10 / P50 / P90.
// Simulated values are never written to the measured tables; a run is stored only when the user records it.
var est = require('./estimate');

var prices = require('../../core/prices'); // seed prices per tonne from the prices table (as the plan simulation)
var BASE_N = { rice: 150, wheat: 120 }; // kg N/ha of the current practice
var WEATHER = {
  normal: { label: 'Normal season', mean: 1.0, sd: 0.04, water: 1.0, pest: 1.0 },
  dry: { label: 'Dry season', mean: 0.97, sd: 0.06, water: 0.86, pest: 0.85 },
  wet: { label: 'Wet season', mean: 0.97, sd: 0.05, water: 1.04, pest: 1.35 },
  warm: { label: 'Warm season (+2 C)', mean: 0.96, sd: 0.05, water: 0.94, pest: 1.2 },
  cold: { label: 'Cold spell', mean: 0.93, sd: 0.06, water: 1.0, pest: 0.8 }
};
var IRRIGATION = { // yield factor in a normal / dry season, water m3/ha (rice x2.5), cost per m3
  deficit: { label: 'Deficit irrigation', normal: 0.97, dry: 0.86, m3: 1200 },
  normal: { label: 'Standard schedule', normal: 1.0, dry: 0.93, m3: 2000 },
  full: { label: 'Full irrigation', normal: 1.01, dry: 0.99, m3: 2800 }
};
// share of the pest loss each level of control prevents; its cost per ha is in the prices table (pest_standard_ha, ...)
var PEST = { none: { label: 'No control', keep: 0 }, standard: { label: 'Standard control', keep: 0.6 }, intensive: { label: 'Intensive control', keep: 0.85 } };

function rng(seed) { var s = seed >>> 0 || 1; return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function gauss(rand) { var u = Math.max(1e-9, rand()); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); }
function hash(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function pct(v, p) { var s = v.slice().sort(function (a, b) { return a - b; }); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }
function r(v, n) { var f = Math.pow(10, n === undefined ? 1 : n); return Math.round(v * f) / f; }
function nCurve(n) { return 1 - 0.32 * Math.exp(-n / 85); } // diminishing nitrogen response

function normalise(sc, i) {
  return {
    name: String(sc.name || 'Scenario ' + (i + 1)).slice(0, 60),
    weather: WEATHER[sc.weather] ? sc.weather : 'normal',
    irrigation: IRRIGATION[sc.irrigation] ? sc.irrigation : 'normal',
    n_rate: sc.n_rate === undefined || sc.n_rate === null || sc.n_rate === '' ? -1 : Math.max(0, Math.min(300, Number(sc.n_rate) || 0)), // -1 = current practice
    pest_control: PEST[sc.pest_control] ? sc.pest_control : 'standard',
    weeding: sc.weeding === undefined ? true : !!sc.weeding
  };
}

async function simulate(body) {
  var VALUE = await prices.seedValues(); // per tonne, by variety: as the ERP plan and the MES plans value it
  var COST = await prices.scenarioCosts(); // unit costs from the prices table
  var crop = body.crop === 'wheat' ? 'wheat' : body.crop === 'all' ? 'all' : 'rice';
  var runs = Math.max(50, Math.min(1000, Number(body.runs) || 300));
  var list = (Array.isArray(body.scenarios) && body.scenarios.length ? body.scenarios : [{ name: 'Current practice' }]).slice(0, 6).map(normalise);
  var ctx = await est.context();
  var fields = est.fieldStates(ctx).filter(function (f) {
    return (crop === 'all' || f.crop === crop) && (!body.cultivar_id || Number(body.cultivar_id) === f.cultivar_id) &&
      (!body.field_ids || !body.field_ids.length || body.field_ids.map(Number).indexOf(f.id) >= 0);
  });
  if (!fields.length) return { crop: crop, runs: runs, fields: 0, scenarios: [] };
  var area = fields.reduce(function (a, f) { return a + f.area_ha; }, 0);
  var results = list.map(function (sc) {
    var w = WEATHER[sc.weather];
    var ir = IRRIGATION[sc.irrigation];
    var pc = PEST[sc.pest_control];
    var rand = rng(hash(JSON.stringify(sc) + crop + fields.length));
    var prod = [];
    var perField = fields.map(function () { return 0; });
    var water = 0;
    var cost = 0;
    fields.forEach(function (f) {
      var nRate = sc.n_rate >= 0 ? sc.n_rate : BASE_N[f.crop];
      var m3 = ir.m3 * (f.crop === 'rice' ? 2.5 : 1) * (sc.weather === 'dry' ? 1.25 : sc.weather === 'wet' ? 0.7 : 1);
      water += m3 * f.area_ha;
      cost += f.area_ha * (COST.base_per_ha[f.crop] + nRate * COST.n_per_kg + m3 * COST.water_per_m3 + COST.pest_per_ha[sc.pest_control] + (sc.weeding ? COST.weeding_per_ha : 0));
    });
    for (var k = 0; k < runs; k++) {
      var season = w.mean + w.sd * gauss(rand);
      var total = 0;
      fields.forEach(function (f, i) {
        var nRate = sc.n_rate >= 0 ? sc.n_rate : BASE_N[f.crop];
        var fac = f.yield.factors;
        var pressure = Math.min(0.3, ((f.pest_risk ? f.pest_risk.score : 20) / 100 * 0.18 + (1 - fac.pests)) * w.pest);
        var weedLoss = 1 - fac.weeds;
        var y = f.yield.potential * fac.land_grade * fac.growth * fac.weather *
          (sc.weather === 'dry' ? ir.dry : ir.normal) * (sc.weather === 'wet' && sc.irrigation === 'full' ? 0.98 : 1) *
          nCurve(nRate) / nCurve(BASE_N[f.crop]) * (1 - pressure * (1 - pc.keep)) * (1 - weedLoss * (sc.weeding ? 0.2 : 1)) *
          season * (1 + 0.03 * gauss(rand));
        perField[i] += y;
        total += y * f.area_ha;
      });
      prod.push(total);
    }
    var mean = prod.reduce(function (a, b) { return a + b; }, 0) / runs;
    var revenue = fields.reduce(function (a, f, i) { return a + perField[i] / runs * f.area_ha * VALUE[f.cultivar_id]; }, 0);
    return {
      name: sc.name, settings: sc, labels: { weather: w.label, irrigation: ir.label, pest_control: pc.label },
      production_t: { p10: r(pct(prod, 0.1)), p50: r(pct(prod, 0.5)), p90: r(pct(prod, 0.9)), mean: r(mean) },
      yield_t_ha: r(mean / area, 2), water_m3: Math.round(water), revenue: Math.round(revenue), cost: Math.round(cost), margin: Math.round(revenue - cost),
      margin_per_ha: Math.round((revenue - cost) / area),
      fields: fields.map(function (f, i) { return { id: f.id, soil_no: f.soil_no, yield_t_ha: r(perField[i] / runs, 2) }; })
    };
  });
  var base = results[0];
  results.forEach(function (x) {
    x.vs_first = { production_pct: r((x.production_t.mean / base.production_t.mean - 1) * 100), margin: x.margin - base.margin };
  });
  var best = results.slice().sort(function (a, b) { return b.margin - a.margin; })[0];
  return { crop: crop, runs: runs, fields: fields.length, area_ha: r(area, 2), scenarios: results, best: best.name, basis: 'simulated',
    options: { weather: WEATHER, irrigation: IRRIGATION, pest_control: PEST } };
}

module.exports = { simulate: simulate, WEATHER: WEATHER, IRRIGATION: IRRIGATION, PEST: PEST };
