// The formula registry (engine reference section 22 step 1 "formula registry and deterministic tests"; Eagle reference
// section 16 gate 1 "deterministic calculation library: hand-calculated fixtures, units and zero-denominator handling").
// Each entry names its source (E = Smart_Farm_Agricultural_Intelligence_Engine.pdf, G = Eagle_ERP_MES_CPS_Mathematical_
// AI_Algorithms.pdf), its inputs with units, its output and a worked example the tests recompute. GET /api/formulas lists
// them and POST /api/formulas/:id evaluates one with the caller's inputs.
'use strict';

var agro = require('./agro');
var ops = require('./ops');
var st = require('./stats');

function inp(name, unit, label, type) { return { name: name, unit: unit || '', label: label || name, type: type || 'number' }; }

var F = [
  // ---------------------------------------------------------------- engine reference
  { id: 'E-F01', source: 'E F01', area: 'weather', title: 'FAO-56 Penman-Monteith reference evapotranspiration',
    inputs: [inp('tmax', '°C'), inp('tmin', '°C'), inp('rh_mean', '%'), inp('u2', 'm/s', 'wind at 2 m'), inp('rs', 'MJ/m²/day', 'solar radiation'),
      inp('lat', '°', 'latitude'), inp('doy', 'day', 'day of the year'), inp('elevation', 'm')],
    output: 'mm/day', fn: function (i) { return agro.et0PenmanMonteith(i); },
    // FAO-56 example 18 (Brussels, 6 July): ET0 = 3.9 mm/day
    example: { inputs: { tmax: 21.5, tmin: 12.3, ea: 1.409, u2: 2.078, rs: 22.07, lat: 50.8, doy: 187, elevation: 100 }, expect: { et0: [3.9, 0.1] } } },
  { id: 'E-F02', source: 'E F02', area: 'weather', title: 'Crop evapotranspiration ETc = Kc ET0',
    inputs: [inp('kc', '-'), inp('et0', 'mm/day')], output: 'mm/day', fn: function (i) { return agro.etc(i.kc, i.et0); },
    example: { inputs: { kc: 0.85, et0: 5 }, expect: { '': [4.25, 1e-9] } } },
  { id: 'E-F02b', source: 'E F02', area: 'weather', title: 'Adjusted crop evapotranspiration (Ks Kcb + Ke) ET0',
    inputs: [inp('ks', '-'), inp('kcb', '-'), inp('ke', '-'), inp('et0', 'mm/day')], output: 'mm/day', fn: function (i) { return agro.etcAdjusted(i.ks, i.kcb, i.ke, i.et0); },
    example: { inputs: { ks: 0.8, kcb: 1.0, ke: 0.1, et0: 5 }, expect: { '': [4.5, 1e-9] } } },
  { id: 'E-F03', source: 'E F03', area: 'soil water', title: 'Total and readily available water, depletion',
    inputs: [inp('theta_fc', 'm³/m³'), inp('theta_wp', 'm³/m³'), inp('zr', 'm', 'root depth'), inp('p', '-', 'depletion fraction'), inp('theta', 'm³/m³', 'measured water content')],
    output: 'mm', fn: function (i) { var t = agro.taw(i.theta_fc, i.theta_wp, i.zr); return { taw: t, raw: agro.raw(i.p, t), dr: agro.depletion(i.theta_fc, i.theta, i.zr, t).dr }; },
    example: { inputs: { theta_fc: 0.30, theta_wp: 0.15, zr: 0.4, p: 0.5, theta: 0.24 }, expect: { taw: [60, 1e-9], raw: [30, 1e-9], dr: [24, 1e-9] } } },
  { id: 'E-F04', source: 'E F04', area: 'soil water', title: 'Daily root-zone water balance',
    inputs: [inp('dr_prev', 'mm'), inp('p', 'mm', 'rain'), inp('ro', 'mm', 'runoff'), inp('i', 'mm', 'net irrigation'), inp('cr', 'mm', 'capillary rise'), inp('etc', 'mm'), inp('taw', 'mm')],
    output: 'mm', fn: function (i) { return agro.waterBalanceStep(i); },
    example: { inputs: { dr_prev: 10, p: 25, ro: 3, i: 0, cr: 0, etc: 4, taw: 60 }, expect: { dr: [0, 1e-9], dp: [8, 1e-9] } } },
  { id: 'E-F05', source: 'E F05', area: 'soil water', title: 'Water stress coefficient Ks',
    inputs: [inp('dr', 'mm'), inp('taw', 'mm'), inp('raw', 'mm')], output: '-', fn: function (i) { return agro.ks(i.dr, i.taw, i.raw); },
    example: { inputs: { dr: 45, taw: 60, raw: 30 }, expect: { '': [0.5, 1e-9] } } },
  { id: 'E-F06', source: 'E F06', area: 'irrigation', title: 'Irrigation gross depth, volume and run time',
    inputs: [inp('inet', 'mm'), inp('eta', '-', 'application efficiency'), inp('area', 'm²'), inp('q', 'L/min', 'flow')], output: 'L, min',
    fn: function (i) { return agro.irrigationDose(i.inet, i.eta, i.area, i.q); },
    example: { inputs: { inet: 3, eta: 0.8, area: 100, q: 25 }, expect: { volume_l: [375, 1e-9], minutes: [15, 1e-9] } } },
  { id: 'E-F07', source: 'E F07', area: 'crop', title: 'Growing degree days', inputs: [inp('tmax', '°C'), inp('tmin', '°C'), inp('tb', '°C', 'base temperature')],
    output: '°C·day', fn: function (i) { return agro.gdd(i.tmax, i.tmin, i.tb); }, example: { inputs: { tmax: 28, tmin: 16, tb: 10 }, expect: { '': [12, 1e-9] } } },
  { id: 'E-F08', source: 'E F08', area: 'crop', title: 'Logistic growth curve', inputs: [inp('t', 'day'), inp('k', 'unit', 'asymptote K'), inp('r', '1/day'), inp('t50', 'day')],
    output: 'unit', fn: function (i) { return agro.logistic(i.t, i.k, i.r, i.t50); }, example: { inputs: { t: 40, k: 20, r: 0.1, t50: 40 }, expect: { '': [10, 1e-9] } } },
  { id: 'E-F09', source: 'E F09', area: 'crop', title: 'Light interception fIPAR and APAR', inputs: [inp('k', '-'), inp('lai', 'm²/m²'), inp('par', 'MJ/m²/day')],
    output: 'MJ/m²/day', fn: function (i) { var f = agro.fipar(i.k, i.lai); return { fipar: f, apar: agro.apar(i.par, f) }; },
    example: { inputs: { k: 0.5, lai: 4, par: 10 }, expect: { fipar: [0.8647, 1e-4], apar: [8.647, 1e-3] } } },
  { id: 'E-F10', source: 'E F10', area: 'crop', title: 'Radiation-use-efficiency biomass growth',
    inputs: [inp('rue', 'g/MJ'), inp('apar', 'MJ/m²/day'), inp('ft', '-'), inp('fw', '-'), inp('fn', '-')], output: 'g/m²/day',
    fn: function (i) { return agro.rueGrowth(i.rue, i.apar, i.ft, i.fw, i.fn); }, example: { inputs: { rue: 2.5, apar: 8, ft: 1, fw: 0.9, fn: 1 }, expect: { '': [18, 1e-9] } } },
  { id: 'E-F11', source: 'E F11', area: 'crop', title: 'Light-response curve (rectangular hyperbola)',
    inputs: [inp('i', 'µmol/m²/s', 'PPFD'), inp('alpha', 'mol/mol'), inp('amax', 'µmol/m²/s'), inp('rd', 'µmol/m²/s')], output: 'µmol CO₂/m²/s',
    fn: function (i) { return agro.lightResponse(i.i, i.alpha, i.amax, i.rd); }, example: { inputs: { i: 500, alpha: 0.05, amax: 25, rd: 1 }, expect: { '': [11.5, 1e-9] } } },
  { id: 'E-F12', source: 'E F12', area: 'crop', title: 'Farquhar-von Caemmerer-Berry C3 assimilation',
    inputs: [inp('vcmax', 'µmol/m²/s'), inp('j', 'µmol/m²/s'), inp('ci', 'µmol/mol'), inp('gamma_star', 'µmol/mol'), inp('kc', 'µmol/mol'), inp('ko', 'mmol/mol'), inp('o', 'mmol/mol'), inp('rd', 'µmol/m²/s')],
    output: 'µmol CO₂/m²/s', fn: function (i) { return agro.farquhar(i); },
    example: { inputs: { vcmax: 60, j: 120, ci: 250, gamma_star: 42.75, kc: 404.9, ko: 278.4, o: 210, rd: 1 }, expect: { an: [11.95, 0.01], limited_by: 'Rubisco' } } },
  { id: 'E-F13', source: 'E F13', area: 'crop', title: 'Harvest index yield, dry and fresh',
    inputs: [inp('hi', '-'), inp('biomass', 'g/m²'), inp('w', '-', 'moisture, wet basis')], output: 'g/m²',
    fn: function (i) { return agro.harvestYield(i.hi, i.biomass, i.w); }, example: { inputs: { hi: 0.4, biomass: 1200, w: 0.15 }, expect: { dry: [480, 1e-9], fresh: [564.7, 0.1] } } },
  { id: 'E-F14', source: 'E F14', area: 'crop', title: 'Relative growth rate', inputs: [inp('b1', 'g/m²'), inp('b2', 'g/m²'), inp('t1', 'day'), inp('t2', 'day')],
    output: '1/day', fn: function (i) { return agro.rgr(i.b1, i.b2, i.t1, i.t2); }, example: { inputs: { b1: 100, b2: 200, t1: 0, t2: 10 }, expect: { '': [0.0693, 1e-4] } } },
  { id: 'E-F15', source: 'E F15', area: 'nutrients', title: 'Nutrient mass balance and concentration',
    inputs: [inp('m', 'g'), inp('m_in', 'g'), inp('m_uptake', 'g'), inp('m_out', 'g'), inp('m_rxn', 'g'), inp('v', 'L')], output: 'g, mg/L',
    fn: function (i) { var m = agro.nutrientMassStep(i.m, i.m_in, i.m_uptake, i.m_out, i.m_rxn); return { mass: m, concentration: agro.concentration(m, i.v) }; },
    example: { inputs: { m: 100, m_in: 20, m_uptake: 15, m_out: 5, m_rxn: 0, v: 1000 }, expect: { mass: [100, 1e-9], concentration: [100, 1e-9] } } },
  { id: 'E-F16', source: 'E F16', area: 'nutrients', title: 'Nutrient removal with the harvest', inputs: [inp('y_dry', 'kg'), inp('c', 'kg/kg')],
    output: 'kg', fn: function (i) { return agro.nutrientRemoval(i.y_dry, i.c); }, example: { inputs: { y_dry: 6000, c: 0.012 }, expect: { '': [72, 1e-9] } } },
  { id: 'E-F17', source: 'E F17', area: 'nutrients', title: 'Michaelis-Menten nutrient uptake', inputs: [inp('umax', 'mg/day'), inp('km', 'mg/L'), inp('c', 'mg/L')],
    output: 'mg/day', fn: function (i) { return agro.michaelisMenten(i.umax, i.km, i.c); }, example: { inputs: { umax: 10, km: 5, c: 5 }, expect: { '': [5, 1e-9] } } },
  { id: 'E-F18', source: 'E F18', area: 'nutrients', title: 'EC normalised to 25 °C', inputs: [inp('ec_t', 'dS/m'), inp('beta', '1/°C'), inp('t', '°C')],
    output: 'dS/m', fn: function (i) { return agro.ec25(i.ec_t, i.beta, i.t); }, example: { inputs: { ec_t: 2.2, beta: 0.02, t: 30 }, expect: { '': [2.0, 1e-9] } } },
  { id: 'E-F19', source: 'E F19', area: 'nutrients', title: 'pH from hydrogen-ion activity', inputs: [inp('a_h', '-')], output: '-',
    fn: function (i) { return agro.ph(i.a_h); }, example: { inputs: { a_h: 1e-6 }, expect: { '': [6, 1e-9] } } },
  { id: 'E-F20', source: 'E F20', area: 'climate', title: 'Air and leaf vapour pressure deficit', inputs: [inp('t_air', '°C'), inp('rh', '%'), inp('t_leaf', '°C')],
    output: 'kPa', fn: function (i) { return { vpd_air: agro.vpdAir(i.t_air, i.rh), vpd_leaf: i.t_leaf === undefined ? null : agro.vpdLeaf(i.t_leaf, i.t_air, i.rh), dew_point: agro.dewPoint(i.t_air, i.rh) }; },
    example: { inputs: { t_air: 25, rh: 60, t_leaf: 23 }, expect: { vpd_air: [1.27, 0.005] } } },
  { id: 'E-F21', source: 'E F21', area: 'climate', title: 'Daily light integral (constant light)', inputs: [inp('ppfd', 'µmol/m²/s'), inp('hours', 'h')],
    output: 'mol/m²/day', fn: function (i) { return agro.dliConstant(i.ppfd, i.hours); }, example: { inputs: { ppfd: 250, hours: 14 }, expect: { '': [12.6, 1e-9] } } },
  { id: 'E-F22', source: 'E F22', area: 'climate', title: 'Greenhouse sensible heat balance',
    inputs: [inp('c_th', 'J/K'), inp('q_sol', 'W'), inp('q_heat', 'W'), inp('ua', 'W/K'), inp('t', '°C'), inp('t_out', '°C'), inp('vent_m3s', 'm³/s'), inp('q_cool', 'W')],
    output: 'K/s, W', fn: function (i) { return agro.greenhouseHeat(i); },
    example: { inputs: { c_th: 5e6, q_sol: 60000, q_heat: 0, ua: 2000, t: 25, t_out: 15, vent_m3s: 2, q_cool: 0 }, expect: { q_vent: [24120, 1e-6], dTdt: [0.003176, 1e-6] } } },
  { id: 'E-F23', source: 'E F23', area: 'climate', title: 'Water-use efficiency', inputs: [inp('yield', 'kg'), inp('water', 'm³')], output: 'kg/m³',
    fn: function (i) { return agro.wue(i.yield, i.water); }, example: { inputs: { yield: 6000, water: 5000 }, expect: { '': [1.2, 1e-9] } } },
  { id: 'E-F24', source: 'E F24', area: 'hydroponics', title: 'Reservoir balance and hydraulic residence time',
    inputs: [inp('v', 'L'), inp('makeup', 'L'), inp('drain', 'L'), inp('evap', 'L'), inp('plant', 'L'), inp('q', 'L/min')], output: 'L, min',
    fn: function (i) { var v = agro.reservoirStep(i.v, i.makeup, i.drain, i.evap, i.plant); return { volume: v, hrt: agro.hrt(v, i.q) }; },
    example: { inputs: { v: 1000, makeup: 50, drain: 20, evap: 10, plant: 20, q: 25 }, expect: { volume: [1000, 1e-9], hrt: [40, 1e-9] } } },
  { id: 'E-F25', source: 'E F25', area: 'hydroponics', title: 'Dissolved oxygen transfer and demand',
    inputs: [inp('c0', 'mg/L'), inp('c_sat', 'mg/L'), inp('kla', '1/h'), inp('r', 'mg/L/h'), inp('dt', 'h')], output: 'mg/L',
    fn: function (i) { return agro.dissolvedOxygen(i.c0, i.c_sat, i.kla, i.r, i.dt); }, example: { inputs: { c0: 8, c_sat: 8, kla: 2, r: 2, dt: 100 }, expect: { '': [7, 1e-6] } } },
  { id: 'E-F26', source: 'E F26', area: 'aquaponics', title: 'Aquaponic nitrogen balance (TAN, nitrite, nitrate)',
    inputs: [inp('tan', 'mg N'), inp('no2', 'mg N'), inp('no3', 'mg N'), inp('fish', 'mg N/h'), inp('r1', 'mg N/h'), inp('r2', 'mg N/h'), inp('u_plant', 'mg N/h'), inp('dt', 'h')],
    output: 'mg N', fn: function (i) { return agro.aquaponicNitrogen({ tan: i.tan, no2: i.no2, no3: i.no3 }, i, i.dt); },
    example: { inputs: { tan: 100, no2: 10, no3: 500, fish: 20, r1: 18, r2: 18, u_plant: 15, dt: 1 }, expect: { tan: [102, 1e-9], no2: [10, 1e-9], no3: [503, 1e-9] } } },
  { id: 'E-F27', source: 'E F27', area: 'remote sensing', title: 'NDVI and NDRE', inputs: [inp('nir', '-'), inp('red', '-'), inp('re', '-', 'red edge')], output: '-',
    fn: function (i) { return { ndvi: agro.ndvi(i.nir, i.red), ndre: i.re === undefined ? null : agro.ndre(i.nir, i.re) }; },
    example: { inputs: { nir: 0.5, red: 0.08, re: 0.3 }, expect: { ndvi: [0.7241, 1e-4], ndre: [0.25, 1e-9] } } },
  { id: 'E-F28', source: 'E F28', area: 'remote sensing', title: 'Soil-adjusted vegetation index', inputs: [inp('nir', '-'), inp('red', '-'), inp('l', '-')], output: '-',
    fn: function (i) { return agro.savi(i.nir, i.red, i.l); }, example: { inputs: { nir: 0.5, red: 0.08, l: 0.5 }, expect: { '': [0.5833, 1e-4] } } },
  { id: 'E-F29', source: 'E F29 / G §14', area: 'risk', title: 'Logistic event probability', inputs: [inp('b0', '-'), inp('beta', '-', 'coefficients', 'array'), inp('x', '-', 'features', 'array')],
    output: 'probability', fn: function (i) { return st.logisticProb(i.b0, i.beta, i.x); }, example: { inputs: { b0: -2, beta: [0.5, 1], x: [2, 1] }, expect: { '': [0.5, 1e-9] } } },
  { id: 'E-F30', source: 'E F30', area: 'economics', title: 'Gross margin and yield gap',
    inputs: [inp('prices', 'per t', 'prices', 'array'), inp('yields', 't', 'yields', 'array'), inp('c_variable', 'currency'), inp('benchmark', 't/ha'), inp('observed', 't/ha')],
    output: 'currency, t/ha', fn: function (i) { return { gross_margin: agro.grossMargin(i.prices, i.yields, i.c_variable), yield_gap: agro.yieldGap(i.benchmark, i.observed) }; },
    example: { inputs: { prices: [300], yields: [60], c_variable: 9000, benchmark: 8, observed: 6.5 }, expect: { gross_margin: [9000, 1e-9], yield_gap: [1.5, 1e-9] } } },
  { id: 'E-AC', source: 'E §11 AquaCrop', area: 'crop', title: 'AquaCrop water-productivity biomass and yield',
    inputs: [inp('wp', 'g/m²', 'normalised WP*'), inp('tr', 'mm', 'transpiration per day', 'array'), inp('et0', 'mm', 'ET0 per day', 'array'), inp('hi', '-')],
    output: 'g/m²', fn: function (i) { return agro.aquacropBiomass(i.wp, i.tr, i.et0, i.hi); },
    example: { inputs: { wp: 15, tr: [4, 3], et0: [5, 5], hi: 0.45 }, expect: { biomass: [21, 1e-9], yield: [9.45, 1e-9] } } },
  { id: 'E-WO', source: 'E §11 WOFOST', area: 'crop', title: 'WOFOST growth dW = Ce (A - Rm)', inputs: [inp('ce', '-'), inp('a', 'kg CH₂O/ha/day'), inp('rm', 'kg CH₂O/ha/day')],
    output: 'kg DM/ha/day', fn: function (i) { return agro.wofostGrowth(i.ce, i.a, i.rm); }, example: { inputs: { ce: 0.7, a: 300, rm: 60 }, expect: { '': [168, 1e-9] } } },
  { id: 'E-F31', source: 'E F31', area: 'calibration', title: 'Weighted calibration objective',
    inputs: [inp('series', '-', '[{weight, scale, pred[], obs[]}]', 'json')], output: '-', fn: function (i) { return agro.calibrationObjective(i.series); },
    example: { inputs: { series: [{ weight: 1, scale: 0.5, pred: [6, 7], obs: [6.5, 7] }, { weight: 2, scale: 1, pred: [3], obs: [2] }] }, expect: { '': [3, 1e-9] } } },
  { id: 'E-F32', source: 'E F32', area: 'calibration', title: 'Hybrid physics + ML residual with physical bounds',
    inputs: [inp('physics', 'unit'), inp('correction', 'unit'), inp('lo', 'unit'), inp('hi', 'unit')], output: 'unit', fn: function (i) { return agro.hybridResidual(i.physics, i.correction, i.lo, i.hi); },
    example: { inputs: { physics: 7.5, correction: 1.2, lo: 0, hi: 8.3 }, expect: { value: [8.3, 1e-9] } } },
  { id: 'E-F33', source: 'E F33 / G §14', area: 'machine learning', title: 'Ridge regression (least squares with L2 penalty)',
    inputs: [inp('x', '-', 'design rows', 'json'), inp('y', '-', 'targets', 'array'), inp('lambda', '-')], output: 'coefficients',
    fn: function (i) { return st.leastSquares(i.x, i.y, i.lambda); }, example: { inputs: { x: [[1, 0], [1, 1], [1, 2]], y: [1, 3, 5], lambda: 0 }, expect: { '0': [1, 1e-9], '1': [2, 1e-9] } } },
  { id: 'E-F35', source: 'E F35', area: 'machine learning', title: 'Softmax and cross-entropy', inputs: [inp('z', '-', 'logits', 'array'), inp('y', '-', 'one-hot', 'array')], output: '-',
    fn: function (i) { var p = st.softmax(i.z); return { p: p, loss: st.crossEntropy(i.y, p) }; }, example: { inputs: { z: [0, 0], y: [1, 0] }, expect: { loss: [0.6931, 1e-4] } } },
  { id: 'E-F36', source: 'E F36', area: 'machine learning', title: 'Quantile (pinball) loss', inputs: [inp('y', 'unit'), inp('q', 'unit'), inp('tau', '-')], output: 'unit',
    fn: function (i) { return st.quantileLoss(i.y, i.q, i.tau); }, example: { inputs: { y: 10, q: 8, tau: 0.9 }, expect: { '': [1.8, 1e-9] } } },
  { id: 'E-F37', source: 'E F37 / G §13', area: 'anomaly', title: 'z-score and reconstruction error', inputs: [inp('x', 'unit'), inp('mu', 'unit'), inp('sigma', 'unit')], output: '-',
    fn: function (i) { return st.zScore(i.x, i.mu, i.sigma); }, example: { inputs: { x: 13, mu: 10, sigma: 1.5 }, expect: { '': [2, 1e-9] } } },
  { id: 'G-13-MD', source: 'G §13', area: 'anomaly', title: 'Mahalanobis distance of a residual vector',
    inputs: [inp('r', '-', 'residual', 'array'), inp('mu', '-', 'mean', 'array'), inp('s', '-', 'covariance', 'json'), inp('ridge', '-')], output: 'D²',
    fn: function (i) { return st.mahalanobis2(i.r, i.mu, i.s, i.ridge); }, example: { inputs: { r: [2, 0], mu: [0, 0], s: [[4, 0], [0, 1]], ridge: 0 }, expect: { '': [1, 1e-9] } } },
  { id: 'E-F38', source: 'E F38 / G §2 §15', area: 'validation', title: 'MAE, RMSE, WAPE, bias, coverage',
    inputs: [inp('y', 'unit', 'actuals', 'array'), inp('yhat', 'unit', 'forecasts', 'array'), inp('lo', 'unit', 'lower bounds', 'array'), inp('hi', 'unit', 'upper bounds', 'array')], output: 'unit, %',
    fn: function (i) { return { mae: st.mae(i.y, i.yhat), rmse: st.rmse(i.y, i.yhat), wape: st.wape(i.y, i.yhat), bias: st.bias(i.y, i.yhat), coverage: i.lo ? st.coverage(i.y, i.lo, i.hi) : null }; },
    example: { inputs: { y: [10, 20], yhat: [12, 18], lo: [9, 19], hi: [13, 21] }, expect: { mae: [2, 1e-9], rmse: [2, 1e-9], wape: [13.333, 1e-3], bias: [0, 1e-9], coverage: [1, 1e-9] } } },
  { id: 'G-15-CLS', source: 'E F38 / G §15', area: 'validation', title: 'Precision, recall, F1 and Brier score',
    inputs: [inp('tp', 'count'), inp('fp', 'count'), inp('fn', 'count'), inp('tn', 'count')], output: '-', fn: function (i) { return st.classification(i.tp, i.fp, i.fn, i.tn); },
    example: { inputs: { tp: 8, fp: 2, fn: 2, tn: 88 }, expect: { precision: [0.8, 1e-9], recall: [0.8, 1e-9], f1: [0.8, 1e-9] } } },
  { id: 'G-15-PSI', source: 'G §15', area: 'validation', title: 'Population stability index (drift)',
    inputs: [inp('reference', '-', 'reference sample', 'array'), inp('current', '-', 'current sample', 'array'), inp('bins', '-')], output: '-',
    fn: function (i) { return st.psi(i.reference, i.current, i.bins); },
    example: { inputs: { reference: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], current: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], bins: 5 }, expect: { '': [0, 1e-9] } } },
  { id: 'E-A01', source: 'E A01 / G §10', area: 'estimation', title: 'Kalman filter (scalar random walk)',
    inputs: [inp('series', 'unit', 'readings (null = invalid)', 'array'), inp('q', 'unit²'), inp('r', 'unit²')], output: 'unit',
    fn: function (i) { return st.kalman1D(i.series, i.q, i.r); }, example: { inputs: { series: [10, 10, 10], q: 0.01, r: 1 }, expect: { '2.estimate': [10, 1e-9] } } },
  { id: 'E-A03', source: 'E A03', area: 'geo', title: 'Inverse distance weighting', inputs: [inp('points', '-', '[{x,y,z}]', 'json'), inp('at', '-', '{x,y}', 'json'), inp('p', '-')], output: 'unit',
    fn: function (i) { return st.idw(i.points, i.at, i.p); }, example: { inputs: { points: [{ x: 0, y: 0, z: 10 }, { x: 2, y: 0, z: 20 }], at: { x: 1, y: 0 }, p: 2 }, expect: { '': [15, 1e-9] } } },
  { id: 'E-A04', source: 'E A04 / G §12', area: 'control', title: 'Discrete PID with anti-windup and saturation',
    inputs: [inp('kp', '-'), inp('ki', '1/s'), inp('kd', 's'), inp('min', 'unit'), inp('max', 'unit'), inp('setpoint', 'unit'), inp('measurements', 'unit', 'measurements', 'array'), inp('dt', 's')],
    output: 'unit', fn: function (i) { var c = st.pid(i); return i.measurements.map(function (y) { return c.step(i.setpoint, y, i.dt); }); },
    example: { inputs: { kp: 2, ki: 0, kd: 0, min: 0, max: 100, setpoint: 20, measurements: [18, 25], dt: 1 }, expect: { '0': [4, 1e-9], '1': [0, 1e-9] } } },
  { id: 'E-A05', source: 'E A05 / G §12', area: 'control', title: 'Model predictive control (scalar linear model)',
    inputs: [inp('a', '-'), inp('b', '-'), inp('x0', 'unit'), inp('reference', 'unit', 'per step', 'array'), inp('horizon', 'steps'), inp('umin', 'unit'), inp('umax', 'unit'), inp('xmax', 'unit')],
    output: 'unit', fn: function (i) { return st.mpcScalar(i); },
    example: { inputs: { a: 1, b: 1, x0: 0, reference: [1, 1, 1], horizon: 3, umin: 0, umax: 1, w: 0 }, expect: { u0: [1, 0.02], status: 'ok' } } },

  // ---------------------------------------------------------------- Eagle reference
  { id: 'G-2-MA', source: 'G §2', area: 'forecasting', title: 'Moving average forecast', inputs: [inp('d', 'units', 'history', 'array'), inp('n', 'periods')], output: 'units',
    fn: function (i) { return ops.movingAverage(i.d, i.n); }, example: { inputs: { d: [100, 120, 110], n: 3 }, expect: { '': [110, 1e-9] } } },
  { id: 'G-2-SES', source: 'G §2', area: 'forecasting', title: 'Simple exponential smoothing', inputs: [inp('d', 'units', 'history', 'array'), inp('alpha', '-')], output: 'units',
    fn: function (i) { return ops.ses(i.d, i.alpha).forecast; }, example: { inputs: { d: [100, 120, 110], alpha: 0.5 }, expect: { '': [110, 1e-9] } } },
  { id: 'G-2-HOLT', source: 'G §2', area: 'forecasting', title: "Holt's trend method", inputs: [inp('d', 'units', 'history', 'array'), inp('alpha', '-'), inp('beta', '-'), inp('h', 'periods')], output: 'units',
    fn: function (i) { return ops.holt(i.d, i.alpha, i.beta, i.h).forecast; }, example: { inputs: { d: [10, 12, 14, 16], alpha: 0.5, beta: 0.5, h: 1 }, expect: { '0': [18, 1e-9] } } },
  { id: 'G-2-CROSTON', source: 'G §2', area: 'forecasting', title: 'Croston / SBA intermittent demand', inputs: [inp('d', 'units', 'history', 'array'), inp('alpha', '-')], output: 'units/period',
    fn: function (i) { return ops.croston(i.d, i.alpha); }, example: { inputs: { d: [0, 10, 0, 10], alpha: 0.2 }, expect: { '': [4.5, 1e-9] } } },
  { id: 'G-2-ARIMA', source: 'G §2', area: 'forecasting', title: 'ARIMA(p, d, 0) by least squares', inputs: [inp('y', 'units', 'history', 'array'), inp('p', '-'), inp('d', '-'), inp('h', 'periods')], output: 'units',
    fn: function (i) { var r = ops.arima(i.y, i.p, i.d, i.h); return r && r.forecast; }, example: { inputs: { y: [1, 2, 3, 4, 5, 6, 7, 8], p: 1, d: 1, h: 2 }, expect: { '0': [9, 1e-6], '1': [10, 1e-6] } } },
  { id: 'G-3-EOQ', source: 'G §3', area: 'inventory', title: 'Economic order quantity and cost', inputs: [inp('d', 'units/year'), inp('s', 'per order'), inp('h', 'per unit-year')], output: 'units',
    fn: function (i) { var q = ops.eoq(i.d, i.s, i.h); return { eoq: q, total_cost: ops.inventoryCost(i.d, i.s, i.h, q) }; },
    example: { inputs: { d: 12000, s: 40, h: 3 }, expect: { eoq: [565.7, 0.1] } } },
  { id: 'G-3-SS', source: 'G §3', area: 'inventory', title: 'Safety stock and reorder point',
    inputs: [inp('mu', 'units/day'), inp('sigma', 'units/day'), inp('l', 'days', 'lead time'), inp('z', '-', 'service quantile'), inp('sd_l', 'days', 'lead time SD')], output: 'units',
    fn: function (i) { var ss = ops.safetyStock(i.z, i.sigma, i.l, i.mu, i.sd_l); return { safety_stock: ss, reorder_point: ops.reorderPoint(i.mu, i.l, Math.ceil(ss)) }; },
    example: { inputs: { mu: 40, sigma: 8, l: 5, z: 1.645 }, expect: { safety_stock: [29.43, 0.01], reorder_point: [230, 1e-9] } } },
  { id: 'G-3-NR', source: 'G §3', area: 'inventory', title: 'Inventory position and net requirement',
    inputs: [inp('on_hand', 'units'), inp('on_order', 'units'), inp('backorders', 'units'), inp('gross', 'units'), inp('ss', 'units'), inp('scheduled', 'units')], output: 'units',
    fn: function (i) { return { position: ops.inventoryPosition(i.on_hand, i.on_order, i.backorders), net: ops.netRequirement(i.gross, i.ss, i.on_hand, i.scheduled) }; },
    example: { inputs: { on_hand: 50, on_order: 30, backorders: 5, gross: 100, ss: 10, scheduled: 20 }, expect: { position: [75, 1e-9], net: [40, 1e-9] } } },
  { id: 'G-3-MRP', source: 'G §3', area: 'inventory', title: 'MRP explosion (BOM, netting, lead-time offset)',
    inputs: [inp('items', '-', '{id: {lead_time, on_hand, safety_stock, lot}}', 'json'), inp('bom', '-', '[{parent, child, qty, scrap}]', 'json'), inp('demand', '-', '{id: [gross per period]}', 'json'), inp('periods', '-')],
    output: 'plan', fn: function (i) { return ops.mrp(i.items, i.bom, i.demand, i.periods); },
    example: { inputs: { items: { A: { lead_time: 1, on_hand: 0 }, B: { lead_time: 1, on_hand: 10 } }, bom: [{ parent: 'A', child: 'B', qty: 2 }], demand: { A: [0, 0, 10] }, periods: 3 },
      expect: { 'A.releases.1': [10, 1e-9], 'B.releases.0': [10, 1e-9] } } },
  { id: 'G-3-WW', source: 'G §3', area: 'inventory', title: 'Wagner-Whitin dynamic lot sizing', inputs: [inp('d', 'units', 'demand per period', 'array'), inp('setup', 'per order'), inp('hold', 'per unit-period')],
    output: 'plan', fn: function (i) { return ops.wagnerWhitin(i.d, i.setup, i.hold); }, example: { inputs: { d: [10, 10, 10], setup: 15, hold: 1 }, expect: { cost: [40, 1e-9] } } },
  { id: 'G-3-NV', source: 'G §3', area: 'inventory', title: 'Newsvendor quantity for perishables', inputs: [inp('mu', 'units'), inp('sigma', 'units'), inp('cu', 'per unit', 'underage cost'), inp('co', 'per unit', 'overage cost')],
    output: 'units', fn: function (i) { return ops.newsvendor(i.mu, i.sigma, i.cu, i.co); }, example: { inputs: { mu: 100, sigma: 20, cu: 1, co: 1 }, expect: { quantity: [100, 1e-6] } } },
  { id: 'G-4-TP', source: 'G §4', area: 'supply chain', title: 'Minimum-cost transportation with explicit shortage',
    inputs: [inp('supply', 'units', 'per source', 'array'), inp('demand', 'units', 'per destination', 'array'), inp('cost', 'per unit', 'matrix', 'json'), inp('shortage_penalty', 'per unit')],
    output: 'flows', fn: function (i) { return ops.transportation(i.supply, i.demand, i.cost, i.shortage_penalty); },
    example: { inputs: { supply: [20, 30], demand: [10, 25, 15], cost: [[8, 6, 10], [9, 12, 13]] }, expect: { cost: [465, 1e-9], unmet: [0, 1e-9] } } },
  { id: 'G-4-SUP', source: 'G §4', area: 'supply chain', title: 'Weighted supplier score',
    inputs: [inp('criteria', '-', '[{key, weight, higher_is_better}]', 'json'), inp('suppliers', '-', '[{id, eligible, values}]', 'json')], output: '0..1',
    fn: function (i) { return ops.supplierScores(i.criteria, i.suppliers); },
    example: { inputs: { criteria: [{ key: 'q', weight: 1 }, { key: 'days', weight: 1, higher_is_better: false }], suppliers: [{ id: 'a', values: { q: 5, days: 10 } }, { id: 'b', values: { q: 3, days: 20 } }] },
      expect: { '0.score': [1, 1e-9], '1.score': [0, 1e-9] } } },
  { id: 'G-5-GP', source: 'G §5', area: 'finance', title: 'Gross profit, margin, contribution and break-even',
    inputs: [inp('revenue', 'currency'), inp('cogs', 'currency'), inp('price', 'per unit'), inp('variable', 'per unit'), inp('fixed', 'currency')], output: 'currency, %, units',
    fn: function (i) { return { gross_profit: ops.grossProfit(i.revenue, i.cogs), gross_margin_pct: ops.grossMarginPct(i.revenue, i.cogs), contribution: ops.contributionMargin(i.price, i.variable), break_even: ops.breakEven(i.fixed, i.price, i.variable) }; },
    example: { inputs: { revenue: 1000, cogs: 600, price: 50, variable: 30, fixed: 2000 }, expect: { gross_profit: [400, 1e-9], gross_margin_pct: [40, 1e-9], break_even: [100, 1e-9] } } },
  { id: 'G-5-WC', source: 'G §5', area: 'finance', title: 'Weighted average cost, turnover and cash conversion cycle',
    inputs: [inp('lots', '-', '[{qty, cost}]', 'json'), inp('cogs', 'currency'), inp('avg_inventory', 'currency'), inp('days', 'days'), inp('avg_receivables', 'currency'), inp('credit_sales', 'currency'), inp('avg_payables', 'currency'), inp('credit_purchases', 'currency')],
    output: 'currency, days', fn: function (i) {
      var t = ops.inventoryTurnover(i.cogs, i.avg_inventory), a = ops.dio(i.days, t), b = ops.dso(i.avg_receivables, i.credit_sales, i.days), c = ops.dpo(i.avg_payables, i.credit_purchases, i.days);
      return { average_cost: i.lots ? ops.weightedAverageCost(i.lots) : null, turnover: t, dio: a, dso: b, dpo: c, ccc: ops.cashConversionCycle(a, b, c) };
    },
    example: { inputs: { lots: [{ qty: 10, cost: 2 }, { qty: 30, cost: 4 }], cogs: 3650, avg_inventory: 365, days: 365, avg_receivables: 100, credit_sales: 730, avg_payables: 50, credit_purchases: 365 },
      expect: { average_cost: [3.5, 1e-9], dio: [36.5, 1e-9], dso: [50, 1e-9], dpo: [50, 1e-9], ccc: [36.5, 1e-9] } } },
  { id: 'G-5-NPV', source: 'G §5', area: 'finance', title: 'NPV, IRR and ROI',
    inputs: [inp('rate', '-'), inp('investment', 'currency'), inp('flows', 'currency', 'per period', 'array'), inp('benefit', 'currency'), inp('cost', 'currency')], output: 'currency, %',
    fn: function (i) { return { npv: ops.npv(i.rate, i.investment, i.flows), irr: ops.irr(i.investment, i.flows), roi: i.cost === undefined ? null : ops.roi(i.benefit, i.cost) }; },
    example: { inputs: { rate: 0.1, investment: 100, flows: [110], benefit: 150, cost: 100 }, expect: { npv: [0, 1e-9], irr: [0.1, 1e-6], roi: [50, 1e-9] } } },
  { id: 'G-5-JRN', source: 'G §5', area: 'finance', title: 'Journal balance check (debits = credits)', inputs: [inp('lines', '-', '[{debit, credit}]', 'json')], output: '-',
    fn: function (i) { return ops.journalBalanced(i.lines); }, example: { inputs: { lines: [{ debit: 100.1 }, { credit: 60.05 }, { credit: 40.05 }] }, expect: { balanced: true } } },
  { id: 'G-6-OEE', source: 'G §6', area: 'production', title: 'Overall equipment effectiveness',
    inputs: [inp('ppt', 'min', 'planned production time'), inp('rt', 'min', 'run time'), inp('ict', 'min/unit', 'ideal cycle time'), inp('n', 'units', 'total count'), inp('g', 'units', 'good count')],
    output: '%', fn: function (i) { return ops.oee(i.ppt, i.rt, i.ict, i.n, i.g); },
    example: { inputs: { ppt: 480, rt: 420, ict: 0.5, n: 780, g: 760 }, expect: { availability: [0.875, 1e-9], performance: [0.92857, 1e-5], quality: [0.97436, 1e-5], oee: [0.79167, 1e-5] } } },
  { id: 'G-6-FLOW', source: 'G §6', area: 'production', title: "Little's law, takt, utilisation, first-pass and rolled yield",
    inputs: [inp('throughput', 'units/h'), inp('cycle_time', 'h'), inp('available', 'min'), inp('demand', 'units'), inp('busy', 'min'), inp('yields', '-', 'step yields', 'array')], output: 'mixed',
    fn: function (i) { return { wip: ops.littleWip(i.throughput, i.cycle_time), takt: ops.takt(i.available, i.demand), utilization: ops.utilization(i.busy, i.available), rty: ops.rty(i.yields || []) }; },
    example: { inputs: { throughput: 10, cycle_time: 2, available: 480, demand: 240, busy: 360, yields: [0.9, 0.95] }, expect: { wip: [20, 1e-9], takt: [2, 1e-9], utilization: [0.75, 1e-9], rty: [0.855, 1e-9] } } },
  { id: 'G-7-DISP', source: 'G §7', area: 'scheduling', title: 'Dispatching rules FIFO, SPT, EDD, critical ratio',
    inputs: [inp('jobs', '-', '[{id, arrival, p, due, weight}]', 'json'), inp('rule', '-', 'FIFO | SPT | EDD | CR', 'string')], output: 'schedule',
    fn: function (i) { return ops.dispatch(i.jobs, i.rule); },
    example: { inputs: { jobs: [{ id: 'a', p: 4, due: 10 }, { id: 'b', p: 2, due: 3 }, { id: 'c', p: 3, due: 6 }], rule: 'EDD' }, expect: { makespan: [9, 1e-9], late: [0, 1e-9] } } },
  { id: 'G-7-JS', source: 'G §7', area: 'scheduling', title: 'Job-shop list schedule with feasibility check',
    inputs: [inp('jobs', '-', '[{id, due, ops: [{machine, p}]}]', 'json'), inp('rule', '-', 'EDD | SPT | MWKR', 'string')], output: 'schedule',
    fn: function (i) { var s = ops.jobShop(i.jobs, i.rule); s.check = ops.validateSchedule(s.operations); return s; },
    example: { inputs: { jobs: [{ id: 'j1', due: 10, ops: [{ machine: 'M1', p: 3 }, { machine: 'M2', p: 2 }] }, { id: 'j2', due: 10, ops: [{ machine: 'M2', p: 2 }, { machine: 'M1', p: 4 }] }], rule: 'EDD' },
      expect: { makespan: [7, 1e-9], 'check.feasible': true } } },
  { id: 'G-8-SPC', source: 'G §8', area: 'quality', title: 'Control limits of subgroup means', inputs: [inp('mu', 'unit'), inp('sigma', 'unit'), inp('n', '-')], output: 'unit',
    fn: function (i) { return ops.xbarLimits(i.mu, i.sigma, i.n); }, example: { inputs: { mu: 10, sigma: 0.2, n: 4 }, expect: { ucl: [10.3, 1e-9], lcl: [9.7, 1e-9] } } },
  { id: 'G-8-CAP', source: 'G §8', area: 'quality', title: 'Process capability Cp and Cpk', inputs: [inp('mu', 'unit'), inp('sigma', 'unit'), inp('lsl', 'unit'), inp('usl', 'unit')], output: '-',
    fn: function (i) { return ops.capability(i.mu, i.sigma, i.lsl, i.usl); }, example: { inputs: { mu: 10.02, sigma: 0.02, lsl: 9.9, usl: 10.1 }, expect: { cp: [1.667, 1e-3], cpk: [1.333, 1e-3] } } },
  { id: 'G-8-DPMO', source: 'G §8', area: 'quality', title: 'Defects per million opportunities', inputs: [inp('defects', 'count'), inp('units', 'count'), inp('opportunities', 'per unit')], output: 'ppm',
    fn: function (i) { return ops.dpmo(i.defects, i.units, i.opportunities); }, example: { inputs: { defects: 12, units: 1000, opportunities: 4 }, expect: { '': [3000, 1e-9] } } },
  { id: 'G-9-REL', source: 'G §9', area: 'maintenance', title: 'MTBF, MTTR and inherent availability', inputs: [inp('uptime', 'h'), inp('repair', 'h'), inp('failures', 'count')], output: 'h, -',
    fn: function (i) { var a = ops.mtbf(i.uptime, i.failures), b = ops.mttr(i.repair, i.failures); return { mtbf: a, mttr: b, availability: ops.inherentAvailability(a, b) }; },
    example: { inputs: { uptime: 1000, repair: 40, failures: 4 }, expect: { mtbf: [250, 1e-9], mttr: [10, 1e-9], availability: [0.96154, 1e-5] } } },
  { id: 'G-9-WEI', source: 'G §9', area: 'maintenance', title: 'Weibull reliability, hazard and failure risk over a horizon',
    inputs: [inp('t', 'h', 'age'), inp('beta', '-'), inp('eta', 'h'), inp('h', 'h', 'horizon'), inp('consequence', 'currency')], output: '-',
    fn: function (i) { var p = ops.weibullConditionalFailure(i.t, i.h, i.beta, i.eta); return { reliability: ops.weibullR(i.t, i.beta, i.eta), hazard: ops.weibullHazard(i.t, i.beta, i.eta), p_fail: p, expected_loss: i.consequence === undefined ? null : ops.expectedLoss(p, i.consequence) }; },
    example: { inputs: { t: 1000, beta: 1, eta: 1000, h: 100, consequence: 5000 }, expect: { reliability: [0.36788, 1e-5], hazard: [0.001, 1e-9], p_fail: [0.09516, 1e-5] } } },
  { id: 'G-10-SIG', source: 'G §10', area: 'signals', title: 'RMS, spectrum and low-pass filter', inputs: [inp('x', 'unit', 'samples', 'array'), inp('fs', 'Hz'), inp('alpha', '-')], output: 'unit',
    fn: function (i) { return { rms: st.rms(i.x), spectrum: st.dft(i.x, i.fs), filtered: st.ewma(i.x, i.alpha) }; },
    example: { inputs: { x: [1, -1, 1, -1], fs: 4, alpha: 0.5 }, expect: { rms: [1, 1e-9], 'spectrum.2.magnitude': [4, 1e-9] } } },
  { id: 'G-11-PWR', source: 'G §11', area: 'energy', title: 'Three-phase power, energy, specific energy',
    inputs: [inp('v', 'V', 'line-to-line'), inp('i', 'A'), inp('pf', '-'), inp('hours', 'h'), inp('production', 'units')], output: 'W, kWh, kWh/unit',
    fn: function (i) { var p = ops.threePhasePower(i.v, i.i, i.pf), e = p * i.hours / 1000; return { power_w: p, energy_kwh: e, sec: ops.specificEnergy(e, i.production) }; },
    example: { inputs: { v: 400, i: 10, pf: 0.85, hours: 2, production: 10 }, expect: { power_w: [5888.97, 0.01], energy_kwh: [11.778, 1e-3] } } },
  { id: 'G-11-THM', source: 'G §11', area: 'physical models', title: 'Lumped thermal model and tank level',
    inputs: [inp('t', '°C'), inp('ta', '°C'), inp('p', 'W'), inp('r', 'K/W'), inp('c', 'J/K'), inp('dt', 's')], output: '°C',
    fn: function (i) { return ops.thermalStep(i.t, i.ta, i.p, i.r, i.c, i.dt); }, example: { inputs: { t: 20, ta: 20, p: 1000, r: 0.01, c: 1e5, dt: 1e7 }, expect: { '': [30, 1e-6] } } },
  { id: 'G-13-DES', source: 'G §13', area: 'simulation', title: 'Discrete-event queue simulation',
    inputs: [inp('arrival_rate', '1/h'), inp('service_time', 'h'), inp('servers', 'count'), inp('horizon', 'h'), inp('replications', 'count'), inp('seed', '-')], output: 'h, -',
    fn: function (i) { return st.desQueue(i); }, example: { inputs: { arrival_rate: 1, service_time: 0.5, servers: 1, horizon: 5000, replications: 3, seed: 1 }, expect: { 'utilisation.mean': [0.5, 0.03] } } }
];

var byId = {};
F.forEach(function (f) { byId[f.id] = f; });

/** value at a dotted path ('' = the value itself) */
function pick(v, path) {
  if (path === '') return v;
  return path.split('.').reduce(function (o, k) { return o === null || o === undefined ? undefined : o[k]; }, v);
}

/** checks inputs against the declared types; returns an error message or null */
function validate(f, inputs) {
  for (var k = 0; k < f.inputs.length; k++) {
    var d = f.inputs[k], v = inputs[d.name];
    if (v === undefined || v === null || v === '') continue; // optional unless the formula needs it (it then returns null)
    if (d.type === 'number' && !isFinite(Number(v))) return d.name + ' must be a number (' + d.unit + ')';
    if (d.type === 'array' && !Array.isArray(v)) return d.name + ' must be a list';
  }
  return null;
}

function evaluate(id, inputs) {
  var f = byId[id];
  if (!f) return { error: 'Unknown formula ' + id };
  var bad = validate(f, inputs || {});
  if (bad) return { error: bad };
  var x = {};
  Object.keys(inputs || {}).forEach(function (k) {
    var d = f.inputs.filter(function (i) { return i.name === k; })[0];
    x[k] = d && d.type === 'number' && inputs[k] !== '' && inputs[k] !== null ? Number(inputs[k]) : inputs[k];
  });
  try { return { id: f.id, result: f.fn(x), output: f.output }; } catch (e) { return { error: e.message }; }
}

/** recomputes every worked example; returns the failures */
function selfTest() {
  var fails = [];
  F.forEach(function (f) {
    var r;
    try { r = f.fn(JSON.parse(JSON.stringify(f.example.inputs))); } catch (e) { fails.push(f.id + ': ' + e.message); return; }
    Object.keys(f.example.expect).forEach(function (path) {
      var want = f.example.expect[path], got = pick(r, path);
      if (Array.isArray(want)) { if (!(typeof got === 'number' && Math.abs(got - want[0]) <= want[1])) fails.push(f.id + ' ' + (path || 'value') + ': ' + got + ' != ' + want[0]); }
      else if (got !== want) fails.push(f.id + ' ' + path + ': ' + got + ' != ' + want);
    });
  });
  return fails;
}

function list() {
  return F.map(function (f) { return { id: f.id, source: f.source, area: f.area, title: f.title, inputs: f.inputs, output: f.output, example: f.example.inputs }; });
}

module.exports = { list: list, evaluate: evaluate, selfTest: selfTest, agro: agro, ops: ops, stats: st, count: F.length };
