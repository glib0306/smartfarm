// Helpers of the screen summaries (ERP and MES overviews and dashboards): numbers, labels, monthly series, breakdowns
// for donuts, shares for bars, and rows with dates as text.
var db = require('./db');
var dates = require('./dates');

function n(v) { return Number(v || 0); }
function r1(v) { return Math.round(n(v) * 10) / 10; }
function pct(a, b) { return b ? Math.round((n(a) / n(b)) * 1000) / 10 : 0; }
function d10(v) { return v ? (v instanceof Date ? dates.ymd(v) : String(v).slice(0, 10)) : null; }
function label(s) { s = String(s === null || s === undefined || s === '' ? 'Other' : s).replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); }
function yearOf(req) { var y = parseInt(req.query.year, 10); return y >= 2000 && y <= 2100 ? y : new Date().getFullYear(); }

// rows {m, v} -> 12 monthly values
async function monthly(sql, params) {
  var out = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  (await db.query(sql, params)).forEach(function (r) { if (r.m >= 1 && r.m <= 12) out[r.m - 1] = r1(r.v); });
  return out;
}
// rows {k, v} -> donut items, largest first; past `max` items the rest are folded into "Other"
async function breakdown(sql, params, max) {
  var rows = (await db.query(sql, params)).map(function (r) { return { label: label(r.k), value: r1(r.v) }; })
    .filter(function (r) { return r.value > 0; }).sort(function (a, b) { return b.value - a.value; });
  max = max || 6;
  if (rows.length > max) {
    var rest = rows.slice(max - 1).reduce(function (s, r) { return s + r.value; }, 0);
    rows = rows.slice(0, max - 1).concat([{ label: 'Other', value: r1(rest) }]);
  }
  return rows;
}
// counts {k, v} -> bars with the share of the total
async function shares(sql, params) {
  var rows = await db.query(sql, params);
  var total = rows.reduce(function (s, r) { return s + n(r.v); }, 0);
  return rows.map(function (r) { return { label: label(r.k), value: r1(r.v), pct: pct(r.v, total) }; });
}
function rows(list) {
  return list.map(function (r) {
    var o = {};
    Object.keys(r).forEach(function (k) { o[k] = r[k] instanceof Date ? (k.slice(-3) === '_at' ? r[k].toISOString() : dates.ymd(r[k])) : r[k]; });
    return o;
  });
}

module.exports = { n: n, r1: r1, pct: pct, d10: d10, label: label, yearOf: yearOf, monthly: monthly, breakdown: breakdown, shares: shares, rows: rows };
