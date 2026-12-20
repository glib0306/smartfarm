// Statistics, machine-learning mathematics, signals, estimation and control.
// Engine reference (Smart_Farm_Agricultural_Intelligence_Engine.pdf): §1 data quality, F33-F38, A01, A03-A05.
// Eagle reference (Eagle_ERP_MES_CPS_Mathematical_AI_Algorithms.pdf): §10 signals and Kalman filter, §11 system
// identification, §12 PID / MPC, §13 anomaly scores and discrete-event simulation, §14 logistic regression, §15 metrics.
// Pure functions, no database. A ratio whose denominator is zero is returned as null ("undefined, not zero").
'use strict';

function num(v) { return typeof v === 'number' ? v : Number(v); }
function finite(a) { return (a || []).map(num).filter(function (v) { return isFinite(v); }); }
function sum(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; }
function mean(a) { a = finite(a); return a.length ? sum(a) / a.length : null; }
/** sample standard deviation (n - 1); null for fewer than two values */
function sd(a) {
  a = finite(a);
  if (a.length < 2) return null;
  var m = sum(a) / a.length;
  return Math.sqrt(a.reduce(function (s, v) { return s + (v - m) * (v - m); }, 0) / (a.length - 1));
}
function median(a) {
  a = finite(a).sort(function (x, y) { return x - y; });
  if (!a.length) return null;
  var k = a.length >> 1;
  return a.length % 2 ? a[k] : (a[k - 1] + a[k]) / 2;
}
/** empirical quantile, linear interpolation between order statistics (type 7) */
function quantile(a, p) {
  a = finite(a).sort(function (x, y) { return x - y; });
  if (!a.length) return null;
  var h = (a.length - 1) * p, lo = Math.floor(h), hi = Math.ceil(h);
  return a[lo] + (a[hi] - a[lo]) * (h - lo);
}
function div(a, b) { return b === 0 || !isFinite(b) || !isFinite(a) ? null : a / b; }

// ------------------------------------------------------------------ §1 data quality
/** linear calibration x_cal = a x_raw + b */
function calibrate(raw, a, b) { return a * raw + b; }
/** rolling median of the last `w` values at each position (robust to isolated spikes) */
function rollingMedian(a, w) {
  var out = [];
  for (var i = 0; i < a.length; i++) out.push(median(a.slice(Math.max(0, i - w + 1), i + 1)));
  return out;
}
/**
 * flat-line (stuck sensor) test: the last `minCount` readings all within `tolerance` of each other.
 * A sensor that reports the very same value for a long time is suspect even when the value is plausible.
 */
function flatline(values, minCount, tolerance) {
  var v = finite(values);
  if (v.length < minCount) return { flat: false, run: v.length, reason: 'too few readings' };
  var tail = v.slice(-minCount);
  var span = Math.max.apply(null, tail) - Math.min.apply(null, tail);
  var run = 1;
  for (var i = v.length - 2; i >= 0 && Math.abs(v[i] - v[v.length - 1]) <= tolerance; i--) run++;
  return { flat: span <= tolerance, run: run, span: span };
}

// ------------------------------------------------------------------ F35 softmax / cross-entropy, F36 quantile loss
function softmax(z) {
  var m = Math.max.apply(null, z);
  var e = z.map(function (v) { return Math.exp(v - m); }); // stable: subtract the largest logit
  var s = sum(e);
  return e.map(function (v) { return v / s; });
}
function crossEntropy(yOneHot, p) {
  return -yOneHot.reduce(function (s, y, k) { return s + (y ? y * Math.log(Math.max(1e-15, p[k])) : 0); }, 0);
}
/** pinball loss L_tau(y, q) = max(tau (y - q), (tau - 1)(y - q)) */
function quantileLoss(y, q, tau) { var e = y - q; return Math.max(tau * e, (tau - 1) * e); }

// ------------------------------------------------------------------ F37 / Eagle §13 anomaly scores
function zScore(x, mu, sigma) { return sigma > 0 ? (x - mu) / sigma : null; }
/** robust z-score with the median and the median absolute deviation (scaled to sigma by 1.4826) */
function robustZ(x, values) {
  var m = median(values);
  var mad = median(finite(values).map(function (v) { return Math.abs(v - m); }));
  return mad > 0 ? (x - m) / (1.4826 * mad) : null;
}
/** squared Mahalanobis distance (r - mu)' S^-1 (r - mu); `ridge` regularises an ill-conditioned covariance */
function mahalanobis2(r, mu, S, ridge) {
  var d = r.map(function (v, i) { return v - mu[i]; });
  var Sr = S.map(function (row, i) { return row.map(function (v, j) { return v + (i === j ? (ridge || 0) : 0); }); });
  var x = solve(Sr, d);
  return x === null ? null : d.reduce(function (s, v, i) { return s + v * x[i]; }, 0);
}
/** covariance matrix of rows (observations) */
function covariance(rows) {
  var n = rows.length, p = rows[0].length;
  var mu = []; for (var j = 0; j < p; j++) mu.push(mean(rows.map(function (r) { return r[j]; })));
  var S = zeros(p, p);
  rows.forEach(function (r) { for (var a = 0; a < p; a++) for (var b = 0; b < p; b++) S[a][b] += (r[a] - mu[a]) * (r[b] - mu[b]) / (n - 1); });
  return { mu: mu, S: S };
}
/** autoencoder reconstruction error a(x) = ||x - x~||^2 / d */
function reconstructionError(x, xr) { return x.reduce(function (s, v, i) { return s + (v - xr[i]) * (v - xr[i]); }, 0) / x.length; }

// ------------------------------------------------------------------ F38 / Eagle §2 §15 metrics
function pairs(y, yh) {
  var out = [];
  for (var i = 0; i < Math.min(y.length, yh.length); i++) if (isFinite(num(y[i])) && isFinite(num(yh[i]))) out.push([num(y[i]), num(yh[i])]);
  return out;
}
function mae(y, yh) { var p = pairs(y, yh); return p.length ? sum(p.map(function (q) { return Math.abs(q[0] - q[1]); })) / p.length : null; }
function rmse(y, yh) { var p = pairs(y, yh); return p.length ? Math.sqrt(sum(p.map(function (q) { return (q[0] - q[1]) * (q[0] - q[1]); })) / p.length) : null; }
/** weighted absolute percentage error, % (undefined when the actual total is zero) */
function wape(y, yh) {
  var p = pairs(y, yh);
  var d = sum(p.map(function (q) { return Math.abs(q[0]); }));
  return d > 0 ? 100 * sum(p.map(function (q) { return Math.abs(q[0] - q[1]); })) / d : null;
}
/** mean signed actual - forecast: positive = under-forecasting */
function bias(y, yh) { var p = pairs(y, yh); return p.length ? sum(p.map(function (q) { return q[0] - q[1]; })) / p.length : null; }
function classification(tp, fp, fn, tn) {
  var precision = div(tp, tp + fp), recall = div(tp, tp + fn);
  var f1 = precision === null || recall === null ? null : div(2 * precision * recall, precision + recall);
  return { precision: precision, recall: recall, f1: f1, false_alarm_rate: tn === undefined ? null : div(fp, fp + tn) };
}
function brier(p, y) { var q = pairs(p, y); return q.length ? sum(q.map(function (r) { return (r[0] - r[1]) * (r[0] - r[1]); })) / q.length : null; }
/** share of actual values inside their [lower, upper] interval */
function coverage(y, lo, hi) {
  var n = 0, k = 0;
  for (var i = 0; i < y.length; i++) {
    if (!isFinite(num(y[i])) || !isFinite(num(lo[i])) || !isFinite(num(hi[i]))) continue;
    n++; if (num(y[i]) >= num(lo[i]) && num(y[i]) <= num(hi[i])) k++;
  }
  return n ? k / n : null;
}
/**
 * population stability index between a reference and a current sample. Bins from the reference quantiles, at most one
 * per 10 current values; additive (+0.5) smoothing of empty bins (declared smoothing). < 0.1 stable, 0.1-0.25 moderate
 * shift, > 0.25 major shift (convention).
 */
function psi(reference, current, bins) {
  var ref = finite(reference), cur = finite(current);
  bins = Math.max(2, Math.min(bins || 10, Math.floor(cur.length / 10)));
  if (ref.length < bins || cur.length < 5) return null;
  var edges = [];
  for (var b = 1; b < bins; b++) { var e = quantile(ref, b / bins); if (!edges.length || e > edges[edges.length - 1]) edges.push(e); }
  var k = edges.length + 1;
  function hist(a) {
    var h = new Array(k).fill(0);
    a.forEach(function (v) { var i = 0; while (i < edges.length && v > edges[i]) i++; h[i]++; });
    return h.map(function (c) { return (c + 0.5) / (a.length + 0.5 * k); });
  }
  var p = hist(ref), q = hist(cur);
  return sum(p.map(function (pb, i) { return (q[i] - pb) * Math.log(q[i] / pb); }));
}
/** PSI expected from sampling alone, (k - 1)(1/n + 1/N): judge a shift on psi - noise */
function psiNoise(bins, n, N) { return (bins - 1) * (1 / n + 1 / N); }
function psiLevel(v) { return v === null ? 'no data' : v < 0.1 ? 'stable' : v < 0.25 ? 'moderate shift' : 'major shift'; }

// ------------------------------------------------------------------ linear algebra (small dense matrices)
function zeros(n, m) { var a = []; for (var i = 0; i < n; i++) a.push(new Array(m).fill(0)); return a; }
function eye(n) { var a = zeros(n, n); for (var i = 0; i < n; i++) a[i][i] = 1; return a; }
function transpose(A) { return A[0].map(function (_, j) { return A.map(function (r) { return r[j]; }); }); }
function matmul(A, B) {
  return A.map(function (r) { return B[0].map(function (_, j) { var s = 0; for (var k = 0; k < r.length; k++) s += r[k] * B[k][j]; return s; }); });
}
function matvec(A, x) { return A.map(function (r) { var s = 0; for (var k = 0; k < r.length; k++) s += r[k] * x[k]; return s; }); }
function add(A, B, sgn) { var s = sgn === undefined ? 1 : sgn; return A.map(function (r, i) { return r.map(function (v, j) { return v + s * B[i][j]; }); }); }
/** solves A x = b by Gaussian elimination with partial pivoting; null when singular */
function solve(A, b) {
  var n = A.length, M = A.map(function (r, i) { return r.slice().concat([b[i]]); });
  for (var c = 0; c < n; c++) {
    var p = c;
    for (var r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    var t = M[c]; M[c] = M[p]; M[p] = t;
    for (var r2 = 0; r2 < n; r2++) {
      if (r2 === c) continue;
      var f = M[r2][c] / M[c][c];
      for (var k = c; k <= n; k++) M[r2][k] -= f * M[c][k];
    }
  }
  return M.map(function (r, i) { return r[n] / r[i]; });
}
function inverse(A) {
  var n = A.length, cols = [];
  for (var j = 0; j < n; j++) { var e = new Array(n).fill(0); e[j] = 1; var x = solve(A, e); if (!x) return null; cols.push(x); }
  return transpose(cols);
}
/** least squares theta = argmin ||y - X theta||^2 + lambda ||theta||^2 (Eagle §11 system identification, F33 without intercept) */
function leastSquares(X, y, lambda) {
  var Xt = transpose(X);
  var A = matmul(Xt, X);
  if (lambda) for (var i = 0; i < A.length; i++) A[i][i] += lambda;
  return solve(A, matvec(Xt, y));
}

// ------------------------------------------------------------------ Eagle §14 / F29 logistic regression
function sigmoid(z) { return z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)); }
function logisticProb(b0, beta, x) { return sigmoid(b0 + beta.reduce(function (s, b, j) { return s + b * x[j]; }, 0)); }
/** fits b0, beta by L2-penalised log-loss with Newton steps on standardised features (reproducible, no seed needed) */
function logisticFit(X, y, lambda) {
  lambda = lambda === undefined ? 1e-3 : lambda;
  var p = X[0].length, n = X.length;
  var mu = [], s = [];
  for (var j = 0; j < p; j++) { var col = X.map(function (r) { return r[j]; }); mu.push(mean(col)); s.push(sd(col) || 1); }
  var Z = X.map(function (r) { return [1].concat(r.map(function (v, j) { return (v - mu[j]) / s[j]; })); });
  var w = new Array(p + 1).fill(0);
  for (var it = 0; it < 50; it++) {
    var g = new Array(p + 1).fill(0), H = zeros(p + 1, p + 1);
    for (var i = 0; i < n; i++) {
      var pi = sigmoid(Z[i].reduce(function (a, v, k) { return a + v * w[k]; }, 0));
      for (var a = 0; a <= p; a++) {
        g[a] += (pi - y[i]) * Z[i][a] / n;
        for (var b = 0; b <= p; b++) H[a][b] += pi * (1 - pi) * Z[i][a] * Z[i][b] / n;
      }
    }
    for (var k = 1; k <= p; k++) { g[k] += lambda * w[k]; H[k][k] += lambda; }
    var step = solve(H, g);
    if (!step) break;
    var big = 0;
    for (var q = 0; q <= p; q++) { w[q] -= step[q]; big = Math.max(big, Math.abs(step[q])); }
    if (big < 1e-8) break;
  }
  // back to the original feature scale
  var beta = w.slice(1).map(function (v, j) { return v / s[j]; });
  var b0 = w[0] - beta.reduce(function (acc, b, j) { return acc + b * mu[j]; }, 0);
  return { b0: b0, beta: beta };
}

// ------------------------------------------------------------------ Eagle §10 signals
function rms(x) { x = finite(x); return x.length ? Math.sqrt(sum(x.map(function (v) { return v * v; })) / x.length) : null; }
/** discrete Fourier transform magnitudes |X_m| and frequencies f_m = m fs / N for m = 0 .. N/2 */
function dft(x, fs) {
  var N = x.length, out = [];
  for (var m = 0; m <= N / 2; m++) {
    var re = 0, im = 0;
    for (var k = 0; k < N; k++) { var a = -2 * Math.PI * m * k / N; re += x[k] * Math.cos(a); im += x[k] * Math.sin(a); }
    out.push({ f: m * fs / N, magnitude: Math.sqrt(re * re + im * im) });
  }
  return out;
}
/** first-order low-pass (EWMA) z_k = alpha x_k + (1 - alpha) z_(k-1) */
function ewma(x, alpha) {
  var out = [], z = null;
  x.forEach(function (v) { if (!isFinite(num(v))) { out.push(z); return; } z = z === null ? num(v) : alpha * num(v) + (1 - alpha) * z; out.push(z); });
  return out;
}

// ------------------------------------------------------------------ A01 / Eagle §10 Kalman filter
/**
 * one predict + update step. x, P: prior state and covariance; u: input (or null); z: observation (null = invalid,
 * the update is skipped). Joseph form for P keeps it symmetric and positive semi-definite.
 */
function kalmanStep(m, x, P, u, z) {
  var xp = matvec(m.A, x);
  if (m.B && u) xp = xp.map(function (v, i) { return v + matvec(m.B, u)[i]; });
  var Pp = add(matmul(matmul(m.A, P), transpose(m.A)), m.Q);
  if (z === null || z === undefined) return { x: xp, P: Pp, K: null, innovation: null };
  var C = m.C || m.H, Ct = transpose(C);
  var Sm = add(matmul(matmul(C, Pp), Ct), m.R);
  var Si = inverse(Sm);
  if (!Si) return { x: xp, P: Pp, K: null, innovation: null };
  var K = matmul(matmul(Pp, Ct), Si);
  var innov = z.map(function (v, i) { return v - matvec(C, xp)[i]; });
  var xn = xp.map(function (v, i) { return v + matvec(K, innov)[i]; });
  var IKC = add(eye(x.length), matmul(K, C), -1);
  var Pn = add(matmul(matmul(IKC, Pp), transpose(IKC)), matmul(matmul(K, m.R), transpose(K)));
  return { x: xn, P: Pn, K: K, innovation: innov };
}
/** scalar random-walk Kalman smoother of a sensor series (q process, r measurement variance); null readings skip the update */
function kalman1D(series, q, r, x0, p0) {
  var m = { A: [[1]], Q: [[q]], C: [[1]], R: [[r]] };
  var x = [x0 === undefined ? num(finite(series)[0]) : x0], P = [[p0 === undefined ? r : p0]];
  return series.map(function (z) {
    var s = kalmanStep(m, x, P, null, isFinite(num(z)) && z !== null ? [num(z)] : null);
    x = s.x; P = s.P;
    return { estimate: x[0], variance: P[0][0] };
  });
}

// ------------------------------------------------------------------ A03 inverse distance weighting
/** z(s) = sum d^-p z_i / sum d^-p; an exact match returns the sample value; null without samples */
function idw(points, at, power) {
  power = power || 2;
  var nu = 0, de = 0;
  for (var i = 0; i < points.length; i++) {
    var d = Math.hypot(points[i].x - at.x, points[i].y - at.y);
    if (d < 1e-9) return points[i].z;
    var w = Math.pow(d, -power); nu += w * points[i].z; de += w;
  }
  return de ? nu / de : null;
}

// ------------------------------------------------------------------ A04 / Eagle §12 discrete PID
/**
 * PID with derivative on the measurement (filtered), anti-windup by conditional integration, output saturation and a
 * deadband. Returns a controller object: step(setpoint, measurement, dt) -> output. For study and simulation; the
 * equipment's own controller and interlocks stay the authority.
 */
function pid(cfg) {
  var kp = cfg.kp, ki = cfg.ki || 0, kd = cfg.kd || 0;
  var lo = cfg.min === undefined ? -Infinity : cfg.min, hi = cfg.max === undefined ? Infinity : cfg.max;
  var band = cfg.deadband || 0, tf = cfg.derivative_filter || 0.1;
  var I = 0, prevY = null, D = 0;
  return {
    step: function (r, y, dt) {
      var e = r - y;
      if (Math.abs(e) < band) e = 0;
      if (prevY !== null && dt > 0) D = D + (dt / (tf + dt)) * (-(y - prevY) / dt - D);
      prevY = y;
      var u = kp * e + I + kd * D;
      var sat = Math.max(lo, Math.min(hi, u));
      if (sat === u || (u > hi && e < 0) || (u < lo && e > 0)) I += ki * e * dt; // integrate only when it does not wind up
      return Math.max(lo, Math.min(hi, kp * e + I + kd * D));
    },
    reset: function () { I = 0; prevY = null; D = 0; }
  };
}

// ------------------------------------------------------------------ A05 / Eagle §12 model predictive control
/**
 * scalar linear MPC: x_(k+1) = a x_k + b u_k + d_k. Minimises sum q (x_k - r_k)^2 + w (du_k)^2 + c_k e u_k over
 * H steps subject to umin <= u <= umax and xmin <= x <= xmax (soft, heavily penalised), by projected gradient on u.
 * Returns the first move only (receding horizon) and the predicted trajectory; status 'infeasible' when the state
 * bound cannot be kept, so the caller falls back to its rule-based control.
 */
function mpcScalar(p) {
  var H = p.horizon, u = new Array(H).fill(p.u_prev || 0);
  var d = p.disturbance || new Array(H).fill(0), r = p.reference, price = p.price || new Array(H).fill(0);
  var q = p.q === undefined ? 1 : p.q, w = p.w === undefined ? 0.1 : p.w, e = p.energy_per_u || 0, soft = 1e4;
  function sim(uu) { var x = p.x0, xs = []; for (var k = 0; k < H; k++) { x = p.a * x + p.b * uu[k] + (d[k] || 0); xs.push(x); } return xs; }
  function cost(uu) {
    var xs = sim(uu), J = 0, prev = p.u_prev || 0;
    for (var k = 0; k < H; k++) {
      J += q * Math.pow(xs[k] - r[k], 2) + w * Math.pow(uu[k] - prev, 2) + price[k] * e * uu[k];
      if (p.xmax !== undefined && xs[k] > p.xmax) J += soft * Math.pow(xs[k] - p.xmax, 2);
      if (p.xmin !== undefined && xs[k] < p.xmin) J += soft * Math.pow(p.xmin - xs[k], 2);
      prev = uu[k];
    }
    return J;
  }
  var step = p.step || 0.05;
  for (var it = 0; it < (p.iterations || 400); it++) {
    var J0 = cost(u), g = [];
    for (var k = 0; k < H; k++) { var uu = u.slice(); uu[k] += 1e-4; g.push((cost(uu) - J0) / 1e-4); }
    var nu = u.map(function (v, i) { return Math.max(p.umin, Math.min(p.umax, v - step * g[i])); });
    if (cost(nu) < J0) u = nu; else step /= 2;
    if (step < 1e-9) break;
  }
  var xs = sim(u);
  var viol = xs.some(function (x) { return (p.xmax !== undefined && x > p.xmax + 1e-3) || (p.xmin !== undefined && x < p.xmin - 1e-3); });
  return { status: viol ? 'infeasible' : 'ok', u0: u[0], u: u, x: xs, cost: cost(u) };
}

// ------------------------------------------------------------------ Eagle §13 discrete-event simulation
function mulberry32(seed) {
  var a = seed >>> 0;
  return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/**
 * multi-server queue (e.g. trucks at a grain dryer, machines at a workshop): exponential arrivals (rate per hour),
 * exponential or fixed service, c servers, seeded; independent replications. Event list = priority queue by time.
 * Returns mean wait, mean number in system (time average), utilisation and throughput with their spread.
 */
function desQueue(p) {
  var reps = [];
  for (var rep = 0; rep < (p.replications || 5); rep++) {
    var rnd = mulberry32((p.seed || 1) + rep * 7919);
    var exp = function (rate) { return -Math.log(1 - rnd()) / rate; };
    var events = [{ t: exp(p.arrival_rate), kind: 'arrive' }];
    var busy = 0, queue = [], t = 0, area = 0, busyArea = 0, inSys = 0, done = 0, waits = [];
    while (events.length) {
      events.sort(function (a, b) { return a.t - b.t; });
      var ev = events.shift();
      if (ev.t > p.horizon) { area += inSys * (p.horizon - t); busyArea += busy * (p.horizon - t); break; }
      area += inSys * (ev.t - t); busyArea += busy * (ev.t - t); t = ev.t;
      var service = function () { return p.service_fixed ? p.service_time : exp(1 / p.service_time); };
      if (ev.kind === 'arrive') {
        inSys++;
        events.push({ t: t + exp(p.arrival_rate), kind: 'arrive' });
        if (busy < p.servers) { busy++; waits.push(0); events.push({ t: t + service(), kind: 'leave' }); } else queue.push(t);
      } else {
        inSys--; done++;
        if (queue.length) { waits.push(t - queue.shift()); events.push({ t: t + service(), kind: 'leave' }); } else busy--;
      }
    }
    reps.push({ wait: mean(waits) || 0, wip: area / p.horizon, utilisation: busyArea / (p.horizon * p.servers), throughput: done / p.horizon });
  }
  function agg(k) { var v = reps.map(function (r) { return r[k]; }); return { mean: mean(v), sd: sd(v) }; }
  return { replications: reps.length, wait: agg('wait'), wip: agg('wip'), utilisation: agg('utilisation'), throughput: agg('throughput') };
}

module.exports = {
  sum: sum, mean: mean, sd: sd, median: median, quantile: quantile, div: div,
  calibrate: calibrate, rollingMedian: rollingMedian, flatline: flatline,
  softmax: softmax, crossEntropy: crossEntropy, quantileLoss: quantileLoss,
  zScore: zScore, robustZ: robustZ, mahalanobis2: mahalanobis2, covariance: covariance, reconstructionError: reconstructionError,
  mae: mae, rmse: rmse, wape: wape, bias: bias, classification: classification, brier: brier, coverage: coverage, psi: psi, psiNoise: psiNoise, psiLevel: psiLevel,
  zeros: zeros, eye: eye, transpose: transpose, matmul: matmul, matvec: matvec, solve: solve, inverse: inverse, leastSquares: leastSquares,
  sigmoid: sigmoid, logisticProb: logisticProb, logisticFit: logisticFit,
  rms: rms, dft: dft, ewma: ewma, kalmanStep: kalmanStep, kalman1D: kalman1D, idw: idw, pid: pid, mpcScalar: mpcScalar,
  mulberry32: mulberry32, desQueue: desQueue
};
