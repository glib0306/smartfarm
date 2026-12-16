// Builds the input of the Python pest / disease spread model (MES damage prediction, CPS infestation simulation).
var db = require('./db');
var gi = require('./growthInput');

async function build(days, controlled) {
  var fields = await db.query('SELECT id AS field_id, soil_no, crop, area_ha, x, y, block_code, grid_row, grid_col FROM fields ORDER BY id');
  // Neighbourhood for the spread model: fields traced on the farm photo carry their block and the row / column inside
  // the block; every block gets its own row range, so pests spread between adjacent fields of one block only.
  // Fields without a block (databases from before migration 001) fall back to rows / columns derived from x / y.
  var blocks = Array.from(new Set(fields.map(function (f) { return f.block_code; }).filter(Boolean))).sort();
  var xs = Array.from(new Set(fields.map(function (f) { return f.x; }))).sort(function (a, b) { return a - b; });
  var ys = Array.from(new Set(fields.map(function (f) { return f.y; }))).sort(function (a, b) { return a - b; });
  fields.forEach(function (f) {
    if (f.block_code && f.grid_row !== null) {
      f.row = (blocks.indexOf(f.block_code) + 1) * 1000 + f.grid_row;
      f.col = f.grid_col;
    } else {
      f.col = xs.indexOf(f.x); f.row = ys.indexOf(f.y);
    }
    f.area_ha = Number(f.area_ha);
    delete f.block_code; delete f.grid_row; delete f.grid_col;
  });
  var inf = await db.query('SELECT p.field_id, p.pest_name, p.category, p.individuals, p.damaged_area_m2, c.growth_rate, c.spread_prob, c.optimum_temp ' +
    'FROM pests p JOIN pest_catalog c ON c.name = p.pest_name WHERE p.occurred_on >= CURDATE() - INTERVAL 30 DAY');
  db.num(inf, ['damaged_area_m2', 'growth_rate', 'spread_prob', 'optimum_temp']);
  return { fields: fields, infestations: inf, days: days, temps: await gi.futureTemps(days), controlled: controlled || [] };
}

module.exports = { build: build };
