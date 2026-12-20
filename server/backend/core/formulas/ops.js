// Enterprise (ERP) and production (MES) formulas of the Eagle reference (Eagle_ERP_MES_CPS_Mathematical_AI_Algorithms.pdf):
// §2 demand forecasting, §3 inventory and MRP, §4 transportation and supplier scoring, §5 finance, §6 OEE and flow,
// §7 dispatching and scheduling, §8 SPC and capability, §9 reliability, §11 electrical energy and lumped physical models.
// Pure functions. Zero denominators give null ("not applicable"), never zero.
'use strict';

var st = require('./stats');

// ------------------------------------------------------------------ §2 forecasting
function movingAverage(d, n) { if (d.length < n) return null; return st.mean(d.slice(-n)); }
/** simple exponential smoothing; returns the one-step-ahead fitted values and the next forecast */
function ses(d, alpha) {
  var l = d[0], fitted = [null];
  for (var t = 1; t < d.length; t++) { fitted.push(l); l = alpha * d[t] + (1 - alpha) * l; }
  return { fitted: fitted, forecast: l, level: l };
}
/** Holt's linear trend method (additive), h-step forecasts */
function holt(d, alpha, beta, h) {
  if (d.length < 2) return null;
  var l = d[0], b = d[1] - d[0], fitted = [null];
  for (var t = 1; t < d.length; t++) {
    fitted.push(l + b);
    var lp = l; l = alpha * d[t] + (1 - alpha) * (l + b); b = beta * (l - lp) + (1 - beta) * b;
  }
  var f = []; for (var k = 1; k <= (h || 1); k++) f.push(l + k * b);
  return { fitted: fitted, forecast: f, level: l, trend: b };
}
/** Croston's method with the Syntetos-Boylan approximation (SBA) for intermittent demand; per-period demand rate */
function croston(d, alpha, sba) {
  var z = null, p = null, q = 1;
  for (var t = 0; t < d.length; t++) {
    if (d[t] > 0) {
      if (z === null) { z = d[t]; p = q; } else { z = alpha * d[t] + (1 - alpha) * z; p = alpha * q + (1 - alpha) * p; }
      q = 1;
    } else q++;
  }
  if (z === null) return 0;
  return (sba === false ? 1 : 1 - alpha / 2) * z / p;
}
function seasonalNaive(d, m) { return d.length >= m ? d[d.length - m] : null; }
/**
 * ARIMA(p, d, 0): AR(p) fitted by least squares on the d-times differenced series with an intercept, forecasts
 * integrated back. (The moving-average terms of a full ARIMA are not estimated: a pure AR form is identifiable by
 * ordinary least squares and enough for short agricultural series.)
 */
function arima(y, p, dOrder, h) {
  var w = y.slice(), lastLevels = [];
  for (var k = 0; k < dOrder; k++) { lastLevels.push(w[w.length - 1]); w = w.slice(1).map(function (v, i) { return v - w[i]; }); }
  if (w.length <= p + 2) return null;
  var X = [], Y = [];
  for (var t = p; t < w.length; t++) { var row = [1]; for (var j = 1; j <= p; j++) row.push(w[t - j]); X.push(row); Y.push(w[t]); }
  var theta = st.leastSquares(X, Y, 1e-8);
  if (!theta) return null;
  var hist = w.slice(), fc = [];
  for (var s = 0; s < (h || 1); s++) {
    var v = theta[0]; for (var j2 = 1; j2 <= p; j2++) v += theta[j2] * hist[hist.length - j2];
    hist.push(v); fc.push(v);
  }
  for (var k2 = dOrder - 1; k2 >= 0; k2--) { var lvl = lastLevels[k2]; fc = fc.map(function (v) { lvl += v; return lvl; }); }
  return { forecast: fc, coefficients: theta };
}
/**
 * rolling-origin evaluation (one step ahead): for each origin from `minTrain`, forecast the next value from the past
 * only. method(history) -> number. Returns MAE, RMSE, WAPE and bias over the test points.
 */
function rollingOrigin(d, minTrain, method) {
  var y = [], f = [];
  for (var t = minTrain; t < d.length; t++) { var v = method(d.slice(0, t)); if (v !== null && isFinite(v)) { y.push(d[t]); f.push(v); } }
  return { n: y.length, mae: st.mae(y, f), rmse: st.rmse(y, f), wape: st.wape(y, f), bias: st.bias(y, f) };
}
/** alpha of SES with the smallest one-step squared error on the series (grid 0.05 .. 0.95) */
function bestAlpha(d) {
  var best = null;
  for (var a = 0.05; a < 0.96; a += 0.05) {
    var f = ses(d, a).fitted, e = 0;
    for (var t = 1; t < d.length; t++) e += Math.pow(d[t] - f[t], 2);
    if (!best || e < best.sse) best = { alpha: Math.round(a * 100) / 100, sse: e };
  }
  return best;
}

// ------------------------------------------------------------------ §3 inventory
function eoq(D, S, H) { return H > 0 && D >= 0 && S >= 0 ? Math.sqrt(2 * D * S / H) : null; }
function inventoryCost(D, S, H, Q) { return Q > 0 ? D * S / Q + H * Q / 2 : null; }
/** standard normal quantile (Acklam's rational approximation, |error| < 1.2e-9) */
function normInv(p) {
  if (!(p > 0 && p < 1)) return null;
  var a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  var b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155211584];
  var c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  var dd = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  var q, r;
  if (p < 0.02425) { q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((dd[0] * q + dd[1]) * q + dd[2]) * q + dd[3]) * q + 1); }
  if (p > 1 - 0.02425) { q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((dd[0] * q + dd[1]) * q + dd[2]) * q + dd[3]) * q + 1); }
  q = p - 0.5; r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
function normCdf(x) { // Abramowitz-Stegun 7.1.26 via erf
  var t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  var y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
/** safety stock z sigma sqrt(L); with a random lead time (sdL > 0) z sqrt(L sigma^2 + mu^2 sdL^2) */
function safetyStock(z, sigma, L, mu, sdL) {
  if (sdL) return z * Math.sqrt(L * sigma * sigma + mu * mu * sdL * sdL);
  return z * sigma * Math.sqrt(L);
}
function reorderPoint(mu, L, ss) { return mu * L + ss; }
function inventoryPosition(onHand, onOrder, backorders) { return onHand + onOrder - (backorders || 0); }
function projectedBalance(prev, sr, por, gr) { return prev + sr + por - gr; }
function netRequirement(gr, ss, prevBalance, sr) { return Math.max(0, gr + ss - prevBalance - sr); }
/**
 * ABC by annual usage value (A: the items making the first `a` share of the value, B up to `b`) and XYZ by the
 * coefficient of variation of the period demand (X <= x, Y <= y, Z above). items: [{id, value, cv}]
 */
function abcXyz(items, a, b, x, y) {
  a = a || 0.8; b = b || 0.95; x = x || 0.5; y = y || 1.0;
  var total = st.sum(items.map(function (i) { return i.value; }));
  var cum = 0, out = {};
  items.slice().sort(function (p, q) { return q.value - p.value; }).forEach(function (i) {
    var before = cum; cum += i.value;
    var abc = total > 0 ? (before / total < a ? 'A' : before / total < b ? 'B' : 'C') : 'C';
    out[i.id] = { abc: abc, xyz: i.cv === null || i.cv === undefined ? null : i.cv <= x ? 'X' : i.cv <= y ? 'Y' : 'Z', share: total > 0 ? i.value / total : null };
  });
  return out;
}
/** newsvendor: order the critical-ratio quantile cu / (cu + co) of normal demand */
function newsvendor(mu, sigma, cu, co) { var cr = cu / (cu + co); return { critical_ratio: cr, quantity: mu + normInv(cr) * sigma }; }
/** Wagner-Whitin dynamic lot sizing: minimum setup + holding cost plan for period demands d */
function wagnerWhitin(d, setup, hold) {
  var n = d.length, F = [0], last = [0];
  for (var t = 1; t <= n; t++) {
    F[t] = Infinity;
    for (var j = 1; j <= t; j++) {
      var c = F[j - 1] + (d.slice(j - 1, t).some(function (v) { return v > 0; }) ? setup : 0);
      for (var k = j; k <= t; k++) c += hold * (k - j) * d[k - 1];
      if (c < F[t]) { F[t] = c; last[t] = j; }
    }
  }
  var orders = new Array(n).fill(0), t2 = n;
  while (t2 > 0) { var j2 = last[t2]; orders[j2 - 1] = st.sum(d.slice(j2 - 1, t2)); t2 = j2 - 1; }
  return { cost: F[n], orders: orders };
}
/**
 * MRP explosion. items: {id: {lead_time, on_hand, safety_stock, lot (min lot, 0 = lot for lot), scheduled: [per period]}}
 * bom: [{parent, child, qty, scrap (fraction)}]; demand: {id: [gross per period]}. Rejects a cyclic BOM.
 * Returns per item: gross, scheduled, projected, net, planned receipts and releases, low-level code and pegging.
 */
function mrp(items, bom, demand, periods) {
  var ids = Object.keys(items);
  var children = {}; bom.forEach(function (b) { (children[b.parent] = children[b.parent] || []).push(b); });
  var llc = {};
  function level(id, depth, seen) {
    if (seen[id]) throw new Error('The bill of materials has a cycle through ' + id);
    seen[id] = true;
    llc[id] = Math.max(llc[id] || 0, depth);
    (children[id] || []).forEach(function (b) { level(b.child, depth + 1, Object.assign({}, seen)); });
  }
  ids.forEach(function (id) { level(id, 0, {}); });
  var order = ids.slice().sort(function (a, b) { return llc[a] - llc[b]; });
  var gross = {}, out = {};
  ids.forEach(function (id) { gross[id] = (demand[id] || []).slice(0, periods); while (gross[id].length < periods) gross[id].push(0); });
  var peg = {}; ids.forEach(function (id) { peg[id] = []; });
  order.forEach(function (id) {
    var it = items[id], prev = it.on_hand || 0, sched = it.scheduled || [];
    var r = { gross: gross[id], scheduled: [], projected: [], net: [], receipts: [], releases: new Array(periods).fill(0), llc: llc[id], pegging: peg[id], past_due: 0 };
    for (var t = 0; t < periods; t++) {
      var sr = sched[t] || 0, net = netRequirement(r.gross[t], it.safety_stock || 0, prev, sr);
      var por = net > 0 ? Math.max(net, it.lot || 0) : 0;
      r.scheduled.push(sr); r.net.push(net); r.receipts.push(por);
      prev = projectedBalance(prev, sr, por, r.gross[t]); r.projected.push(prev);
      if (por > 0) {
        var rel = t - (it.lead_time || 0);
        if (rel < 0) r.past_due += por; else r.releases[rel] += por;
        (children[id] || []).forEach(function (b) {
          var q = por * b.qty / (1 - (b.scrap || 0)), at = Math.max(0, rel);
          gross[b.child][at] += q;
          peg[b.child].push({ parent: id, period: at, qty: q });
        });
      }
    }
    out[id] = r;
  });
  return out;
}

// ------------------------------------------------------------------ §4 transportation and supplier scoring
/**
 * minimum-cost transportation by successive shortest paths (Bellman-Ford on the residual network). supply[i],
 * demand[j], cost[i][j]. A shortage source with `shortage_penalty` per unit keeps the problem feasible and reports
 * the unmet demand explicitly instead of silently relaxing it.
 */
function transportation(supply, demand, cost, shortagePenalty) {
  var m = supply.length, n = demand.length, big = shortagePenalty === undefined ? 1e6 : shortagePenalty;
  // nodes: 0 source, 1..m suppliers, m+1 shortage, m+2..m+1+n destinations, m+n+2 sink
  var N = m + n + 3, src = 0, short = m + 1, sink = m + n + 2, g = [];
  for (var v = 0; v < N; v++) g.push([]);
  function edge(a, b, cap, c) { g[a].push({ to: b, cap: cap, cost: c, rev: g[b].length }); g[b].push({ to: a, cap: 0, cost: -c, rev: g[a].length - 1 }); return g[a][g[a].length - 1]; }
  var total = st.sum(demand), arcs = [];
  for (var i = 0; i < m; i++) edge(src, 1 + i, supply[i], 0);
  edge(src, short, total, 0);
  for (var i2 = 0; i2 < m; i2++) { arcs.push([]); for (var j = 0; j < n; j++) arcs[i2].push(edge(1 + i2, m + 2 + j, Infinity, cost[i2][j])); }
  var sArcs = []; for (var j2 = 0; j2 < n; j2++) sArcs.push(edge(short, m + 2 + j2, Infinity, big));
  for (var j3 = 0; j3 < n; j3++) edge(m + 2 + j3, sink, demand[j3], 0);
  var flow = 0;
  while (flow < total - 1e-9) {
    var dist = new Array(N).fill(Infinity), pv = new Array(N).fill(-1), pe = new Array(N).fill(-1), inq = new Array(N).fill(false), q = [src];
    dist[src] = 0;
    while (q.length) { // SPFA (Bellman-Ford with a queue): residual costs may be negative
      var u = q.shift(); inq[u] = false;
      g[u].forEach(function (e, k) {
        if (e.cap > 1e-9 && dist[u] + e.cost < dist[e.to] - 1e-12) { dist[e.to] = dist[u] + e.cost; pv[e.to] = u; pe[e.to] = k; if (!inq[e.to]) { inq[e.to] = true; q.push(e.to); } }
      });
    }
    if (dist[sink] === Infinity) break;
    var f = Infinity;
    for (var x = sink; x !== src; x = pv[x]) f = Math.min(f, g[pv[x]][pe[x]].cap);
    for (var y = sink; y !== src; y = pv[y]) { var e = g[pv[y]][pe[y]]; e.cap -= f; g[y][e.rev].cap += f; }
    flow += f;
  }
  var flows = arcs.map(function (row) { return row.map(function (e) { return g[e.to][e.rev].cap; }); });
  var shortage = sArcs.map(function (e) { return g[e.to][e.rev].cap; });
  var c = 0;
  for (var a = 0; a < m; a++) for (var b = 0; b < n; b++) c += flows[a][b] * cost[a][b];
  return { flows: flows, shortage: shortage, cost: c, unmet: st.sum(shortage) };
}
/**
 * weighted supplier score S_j = sum w_k v_jk with criteria normalised to 0..1 and oriented higher-is-better.
 * criteria: [{key, weight, higher_is_better}]; suppliers: [{id, eligible, values: {key: number}}]. An ineligible
 * supplier (a non-negotiable qualification failed) gets no score.
 */
function supplierScores(criteria, suppliers) {
  var wsum = st.sum(criteria.map(function (c) { return c.weight; }));
  var range = {};
  criteria.forEach(function (c) {
    var v = suppliers.map(function (s) { return s.values[c.key]; }).filter(function (x) { return isFinite(x); });
    range[c.key] = [Math.min.apply(null, v), Math.max.apply(null, v)];
  });
  return suppliers.map(function (s) {
    if (s.eligible === false) return { id: s.id, score: null, reason: 'not eligible' };
    var score = 0;
    criteria.forEach(function (c) {
      var lo = range[c.key][0], hi = range[c.key][1], v = s.values[c.key];
      var norm = hi > lo ? (v - lo) / (hi - lo) : 1;
      score += (c.weight / wsum) * (c.higher_is_better === false ? 1 - norm : norm);
    });
    return { id: s.id, score: score };
  }).sort(function (a, b) { return (b.score === null ? -1 : b.score) - (a.score === null ? -1 : a.score); });
}

// ------------------------------------------------------------------ §5 finance
function grossProfit(revenue, cogs) { return revenue - cogs; }
function grossMarginPct(revenue, cogs) { return st.div(revenue - cogs, revenue) === null ? null : 100 * (revenue - cogs) / revenue; }
function contributionMargin(price, variableCost) { return price - variableCost; }
function breakEven(fixed, price, variableCost) { return price - variableCost > 0 ? fixed / (price - variableCost) : null; }
function weightedAverageCost(lots) {
  var q = st.sum(lots.map(function (l) { return l.qty; }));
  return q > 0 ? st.sum(lots.map(function (l) { return l.qty * l.cost; })) / q : null;
}
function inventoryTurnover(cogs, avgInventoryValue) { return st.div(cogs, avgInventoryValue); }
function dio(days, turnover) { return turnover ? days / turnover : null; }
function dso(avgReceivables, creditSales, days) { var r = st.div(avgReceivables, creditSales); return r === null ? null : r * days; }
function dpo(avgPayables, creditPurchases, days) { var r = st.div(avgPayables, creditPurchases); return r === null ? null : r * days; }
function cashConversionCycle(dioV, dsoV, dpoV) { return dioV === null || dsoV === null || dpoV === null ? null : dioV + dsoV - dpoV; }
function npv(rate, investment, flows) { return -investment + flows.reduce(function (s, cf, t) { return s + cf / Math.pow(1 + rate, t + 1); }, 0); }
function roi(benefit, cost) { return cost ? 100 * (benefit - cost) / cost : null; }
/** internal rate of return by bisection on NPV(r) = 0 between -99 % and 1000 %; null when NPV does not change sign */
function irr(investment, flows) {
  var lo = -0.99, hi = 10, flo = npv(lo, investment, flows), fhi = npv(hi, investment, flows);
  if (flo * fhi > 0) return null;
  for (var i = 0; i < 200; i++) { var mid = (lo + hi) / 2, fm = npv(mid, investment, flows); if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; } }
  return (lo + hi) / 2;
}
/** a journal balances when its debits equal its credits (to the cent) */
function journalBalanced(lines) {
  var d = 0, c = 0;
  lines.forEach(function (l) { d += Math.round((l.debit || 0) * 100); c += Math.round((l.credit || 0) * 100); });
  return { balanced: d === c, debit: d / 100, credit: c / 100, difference: (d - c) / 100 };
}

// ------------------------------------------------------------------ §6 OEE and flow
function oee(ppt, rt, ict, total, good) {
  var A = st.div(rt, ppt), P = st.div(ict * total, rt), Q = st.div(good, total);
  return { availability: A, performance: P, quality: Q, oee: A === null || P === null || Q === null ? null : A * P * Q, over_100: (P || 0) > 1 };
}
function littleWip(throughput, cycleTime) { return throughput * cycleTime; }
function takt(availableTime, demand) { return st.div(availableTime, demand); }
function utilization(busy, available) { return st.div(busy, available); }
function fpy(firstPassGood, entering) { return st.div(firstPassGood, entering); }
function rty(yields) { return yields.some(function (y) { return y === null; }) ? null : yields.reduce(function (p, y) { return p * y; }, 1); }

// ------------------------------------------------------------------ §7 dispatching and scheduling
function criticalRatio(due, now, remaining) { return remaining > 0 ? (due - now) / remaining : null; }
/**
 * single-resource dispatching by a rule (FIFO, SPT, EDD, CR). jobs: [{id, arrival, p (processing), due, weight}].
 * Returns the sequence with start/end, tardiness, makespan, total weighted tardiness and the late jobs.
 */
function dispatch(jobs, rule, start) {
  var t = start || 0, left = jobs.slice(), seq = [];
  while (left.length) {
    var ready = left.filter(function (j) { return (j.arrival || 0) <= t; });
    if (!ready.length) { t = Math.min.apply(null, left.map(function (j) { return j.arrival || 0; })); continue; }
    var key = {
      FIFO: function (j) { return j.arrival || 0; }, SPT: function (j) { return j.p; }, EDD: function (j) { return j.due; },
      CR: function (j) { var cr = criticalRatio(j.due, t, j.p); return cr === null ? -Infinity : cr; }
    }[rule] || function (j) { return j.arrival || 0; };
    ready.sort(function (a, b) { return key(a) - key(b) || (a.arrival || 0) - (b.arrival || 0); });
    var j = ready[0];
    left.splice(left.indexOf(j), 1);
    var s = t, e = t + j.p; t = e;
    seq.push({ id: j.id, start: s, end: e, due: j.due, tardiness: Math.max(0, e - j.due), late: e > j.due });
  }
  var wt = st.sum(seq.map(function (s, i) { var job = jobs.filter(function (j) { return j.id === s.id; })[0]; return (job.weight || 1) * s.tardiness; }));
  return { rule: rule, sequence: seq, makespan: seq.length ? seq[seq.length - 1].end - (start || 0) : 0, weighted_tardiness: wt, late: seq.filter(function (s) { return s.late; }).length };
}
/**
 * job-shop list scheduling (Giffler-Thompson active schedule with a priority rule): jobs: [{id, due, ops: [{machine, p}]}].
 * Precedence within a job and no overlap per machine are enforced; returns operations with start/end per machine,
 * makespan Cmax and tardiness. A heuristic, checked by validateSchedule().
 */
function jobShop(jobs, rule) {
  var next = jobs.map(function () { return 0; }), jobReady = jobs.map(function () { return 0; }), mach = {}, ops = [];
  var total = st.sum(jobs.map(function (j) { return j.ops.length; }));
  while (ops.length < total) {
    var cands = [];
    jobs.forEach(function (j, k) {
      if (next[k] >= j.ops.length) return;
      var o = j.ops[next[k]], s = Math.max(jobReady[k], mach[o.machine] || 0);
      cands.push({ k: k, o: o, s: s, e: s + o.p });
    });
    var minE = Math.min.apply(null, cands.map(function (c) { return c.e; }));
    var star = cands.filter(function (c) { return c.e === minE; })[0];
    var conflict = cands.filter(function (c) { return c.o.machine === star.o.machine && c.s < minE; });
    var remaining = function (c) { return st.sum(jobs[c.k].ops.slice(next[c.k]).map(function (o) { return o.p; })); };
    var pick = conflict.sort(function (a, b) {
      if (rule === 'SPT') return a.o.p - b.o.p;
      if (rule === 'MWKR') return remaining(b) - remaining(a);
      return (jobs[a.k].due || 0) - (jobs[b.k].due || 0); // EDD
    })[0];
    var s = Math.max(jobReady[pick.k], mach[pick.o.machine] || 0), e = s + pick.o.p;
    ops.push({ job: jobs[pick.k].id, step: next[pick.k], machine: pick.o.machine, start: s, end: e });
    jobReady[pick.k] = e; mach[pick.o.machine] = e; next[pick.k]++;
  }
  var C = jobs.map(function (j, k) { return jobReady[k]; });
  return { operations: ops, makespan: Math.max.apply(null, C), tardiness: jobs.map(function (j, k) { return { job: j.id, completion: C[k], tardiness: Math.max(0, C[k] - (j.due || Infinity)) }; }) };
}
/** independent feasibility check of a schedule: precedence and machine no-overlap */
function validateSchedule(ops) {
  var problems = [], byM = {}, byJ = {};
  ops.forEach(function (o) { (byM[o.machine] = byM[o.machine] || []).push(o); (byJ[o.job] = byJ[o.job] || []).push(o); });
  Object.keys(byM).forEach(function (m) {
    var a = byM[m].slice().sort(function (x, y) { return x.start - y.start; });
    for (var i = 1; i < a.length; i++) if (a[i].start < a[i - 1].end - 1e-9) problems.push('overlap on ' + m);
  });
  Object.keys(byJ).forEach(function (j) {
    var a = byJ[j].slice().sort(function (x, y) { return x.step - y.step; });
    for (var i = 1; i < a.length; i++) if (a[i].start < a[i - 1].end - 1e-9) problems.push('precedence broken in ' + j);
  });
  return { feasible: !problems.length, problems: problems };
}

// ------------------------------------------------------------------ §8 SPC and capability
var D2 = { 2: 1.128, 3: 1.693, 4: 2.059, 5: 2.326 }; // bias constants of the range
/** control limits of subgroup means: mu +- 3 sigma / sqrt(n) */
function xbarLimits(mu, sigma, n) { var h = 3 * sigma / Math.sqrt(n || 1); return { center: mu, ucl: mu + h, lcl: mu - h }; }
/**
 * individuals (I-MR) chart for single measurements in time order: sigma estimated from the mean moving range / d2.
 * Flags points beyond 3 sigma and runs of 8 on one side of the centre (Western Electric rules 1 and 4).
 */
function individualsChart(x) {
  x = x.map(Number);
  if (x.length < 2) return null;
  var mr = []; for (var i = 1; i < x.length; i++) mr.push(Math.abs(x[i] - x[i - 1]));
  var mu = st.mean(x), sigma = st.mean(mr) / D2[2];
  var lim = { center: mu, ucl: mu + 3 * sigma, lcl: mu - 3 * sigma, sigma: sigma, mr_bar: st.mean(mr), mr_ucl: 3.267 * st.mean(mr) };
  var signals = [];
  x.forEach(function (v, k) { if (v > lim.ucl || v < lim.lcl) signals.push({ index: k, rule: 'beyond 3 sigma', value: v }); });
  var run = 0, side = 0;
  x.forEach(function (v, k) {
    var s = v > mu ? 1 : v < mu ? -1 : 0;
    run = s !== 0 && s === side ? run + 1 : 1; side = s;
    if (run === 8) signals.push({ index: k, rule: '8 points on one side', value: v });
  });
  lim.signals = signals; lim.in_control = !signals.length;
  return lim;
}
function pChart(pBar, n) { var h = 3 * Math.sqrt(pBar * (1 - pBar) / n); return { center: pBar, ucl: Math.min(1, pBar + h), lcl: Math.max(0, pBar - h) }; }
/** Cp, Cpk; with one specification limit only the one-sided index (Cpu or Cpl) is defined and Cp is null */
function capability(mu, sigma, lsl, usl) {
  if (!(sigma > 0)) return { cp: null, cpk: null, cpu: null, cpl: null };
  var hasL = lsl !== null && lsl !== undefined && isFinite(lsl), hasU = usl !== null && usl !== undefined && isFinite(usl);
  var cpu = hasU ? (usl - mu) / (3 * sigma) : null, cpl = hasL ? (mu - lsl) / (3 * sigma) : null;
  return { cp: hasL && hasU ? (usl - lsl) / (6 * sigma) : null, cpk: hasL && hasU ? Math.min(cpu, cpl) : cpu !== null ? cpu : cpl, cpu: cpu, cpl: cpl };
}
function dpmo(defects, units, opportunities) { return units > 0 && opportunities > 0 ? defects / (units * opportunities) * 1e6 : null; }

// ------------------------------------------------------------------ §9 reliability
function mtbf(uptime, failures) { return failures > 0 ? uptime / failures : null; }
function mttr(repairTime, failures) { return failures > 0 ? repairTime / failures : null; }
function inherentAvailability(mtbfV, mttrV) { return mtbfV === null || mttrV === null ? null : mtbfV / (mtbfV + mttrV); }
function weibullR(t, beta, eta) { return Math.exp(-Math.pow(t / eta, beta)); }
function weibullHazard(t, beta, eta) { return beta / eta * Math.pow(t / eta, beta - 1); }
/** probability of failing within the next h given survival to age t */
function weibullConditionalFailure(t, h, beta, eta) { return 1 - weibullR(t + h, beta, eta) / weibullR(t, beta, eta); }
/**
 * Weibull fit by median-rank regression with censoring (Johnson's adjusted ranks, Benard's approximation).
 * data: [{t, failed: true|false}]. Needs at least 3 failures. Returns beta, eta and the regression r^2.
 */
function weibullFit(data) {
  var d = data.filter(function (x) { return x.t > 0; }).sort(function (a, b) { return a.t - b.t; });
  var n = d.length, prevRank = 0, pts = [];
  d.forEach(function (x, i) {
    if (!x.failed) return;
    var reverse = n - i;
    var rank = prevRank + (n + 1 - prevRank) / (1 + reverse);
    prevRank = rank;
    var F = (rank - 0.3) / (n + 0.4);
    pts.push([Math.log(x.t), Math.log(-Math.log(1 - F))]);
  });
  if (pts.length < 3) return null;
  var mx = st.mean(pts.map(function (p) { return p[0]; })), my = st.mean(pts.map(function (p) { return p[1]; }));
  var sxy = st.sum(pts.map(function (p) { return (p[0] - mx) * (p[1] - my); })), sxx = st.sum(pts.map(function (p) { return Math.pow(p[0] - mx, 2); }));
  var syy = st.sum(pts.map(function (p) { return Math.pow(p[1] - my, 2); }));
  if (!(sxx > 0)) return null;
  var beta = sxy / sxx, eta = Math.exp(mx - my / beta);
  return { beta: beta, eta: eta, r2: syy > 0 ? sxy * sxy / (sxx * syy) : null, failures: pts.length, censored: n - pts.length,
    hazard_trend: beta > 1.1 ? 'increasing (wear-out)' : beta < 0.9 ? 'decreasing (early failures)' : 'about constant (random)' };
}
function expectedLoss(pFail, consequence) { return pFail * consequence; }

// ------------------------------------------------------------------ §11 energy and lumped physical models
function threePhasePower(vLL, iLine, pf) { return Math.sqrt(3) * vLL * iLine * pf; }
/** energy (kWh) from power samples [{w, t_s}] by the trapezoid rule */
function energyTrapz(samples) {
  var ws = 0;
  for (var i = 1; i < samples.length; i++) ws += (samples[i].w + samples[i - 1].w) / 2 * (samples[i].t_s - samples[i - 1].t_s);
  return ws / 3.6e6;
}
function specificEnergy(kwh, goodProduction) { return st.div(kwh, goodProduction); }
function efficiency(useful, input) { return st.div(useful, input); }
/** lumped thermal model step: C dT/dt = P - (T - Ta)/R (exact for constant P and Ta) */
function thermalStep(T, Ta, P, R, C, dt) { var Teq = Ta + P * R; return Teq + (T - Teq) * Math.exp(-dt / (R * C)); }
/** tank level step: A dh/dt = q_in - q_out, never below empty */
function tankStep(h, area, qin, qout, dt) { return Math.max(0, h + (qin - qout) * dt / area); }
/** mass-spring-damper m x'' + b x' + k x = F, semi-implicit Euler */
function massSpringStep(s, m, b, k, F, dt) { var a = (F - b * s.v - k * s.x) / m; var v = s.v + a * dt; return { x: s.x + v * dt, v: v }; }
/** rotating equipment J w' = tau_m - tau_L - b_r w */
function rotorStep(w, J, tauM, tauL, br, dt) { return w + (tauM - tauL - br * w) / J * dt; }

module.exports = {
  movingAverage: movingAverage, ses: ses, holt: holt, croston: croston, seasonalNaive: seasonalNaive, arima: arima, rollingOrigin: rollingOrigin, bestAlpha: bestAlpha,
  eoq: eoq, inventoryCost: inventoryCost, normInv: normInv, normCdf: normCdf, safetyStock: safetyStock, reorderPoint: reorderPoint,
  inventoryPosition: inventoryPosition, projectedBalance: projectedBalance, netRequirement: netRequirement, abcXyz: abcXyz, newsvendor: newsvendor,
  wagnerWhitin: wagnerWhitin, mrp: mrp, transportation: transportation, supplierScores: supplierScores,
  grossProfit: grossProfit, grossMarginPct: grossMarginPct, contributionMargin: contributionMargin, breakEven: breakEven,
  weightedAverageCost: weightedAverageCost, inventoryTurnover: inventoryTurnover, dio: dio, dso: dso, dpo: dpo, cashConversionCycle: cashConversionCycle,
  npv: npv, roi: roi, irr: irr, journalBalanced: journalBalanced,
  oee: oee, littleWip: littleWip, takt: takt, utilization: utilization, fpy: fpy, rty: rty,
  criticalRatio: criticalRatio, dispatch: dispatch, jobShop: jobShop, validateSchedule: validateSchedule,
  xbarLimits: xbarLimits, individualsChart: individualsChart, pChart: pChart, capability: capability, dpmo: dpmo,
  mtbf: mtbf, mttr: mttr, inherentAvailability: inherentAvailability, weibullR: weibullR, weibullHazard: weibullHazard,
  weibullConditionalFailure: weibullConditionalFailure, weibullFit: weibullFit, expectedLoss: expectedLoss,
  threePhasePower: threePhasePower, energyTrapz: energyTrapz, specificEnergy: specificEnergy, efficiency: efficiency,
  thermalStep: thermalStep, tankStep: tankStep, massSpringStep: massSpringStep, rotorStep: rotorStep
};
