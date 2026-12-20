// Agronomic and controlled-environment formulas of the engine reference (Smart_Farm_Agricultural_Intelligence_Engine.pdf),
// F01 - F32, plus the AquaCrop and WOFOST core relations of section 11. Units are SI as in its section 1: temperature
// °C, relative humidity %, water depth mm, volumetric water m3/m3, radiation MJ/m2/day, PPFD µmol/m2/s, DLI mol/m2/day,
// EC dS/m, pressure kPa. Pure functions; inputs that make a result meaningless return null rather than a number.
'use strict';

var SIGMA = 4.903e-9; // Stefan-Boltzmann, MJ K-4 m-2 day-1 (FAO-56 eq. 39)

// ------------------------------------------------------------------ F01 FAO-56 Penman-Monteith
/** saturation vapour pressure e°(T), kPa */
function svp(T) { return 0.6108 * Math.exp(17.27 * T / (T + 237.3)); }
/** slope of the saturation vapour pressure curve, kPa/°C */
function svpSlope(T) { return 4098 * svp(T) / Math.pow(T + 237.3, 2); }
/** atmospheric pressure from elevation z (m), kPa (FAO-56 eq. 7) */
function pressure(z) { return 101.3 * Math.pow((293 - 0.0065 * (z || 0)) / 293, 5.26); }
/** psychrometric constant, kPa/°C */
function psychrometric(P) { return 0.000665 * P; }
/** actual vapour pressure from the daily mean relative humidity (FAO-56 eq. 19) */
function actualVp(tmax, tmin, rhMean) { return rhMean / 100 * (svp(tmax) + svp(tmin)) / 2; }
/** extraterrestrial radiation Ra (MJ/m2/day) for latitude (degrees) and day of the year (FAO-56 eq. 21) */
function extraterrestrial(latDeg, doy) {
  var phi = latDeg * Math.PI / 180;
  var dr = 1 + 0.033 * Math.cos(2 * Math.PI * doy / 365);
  var dec = 0.409 * Math.sin(2 * Math.PI * doy / 365 - 1.39);
  var ws = Math.acos(Math.max(-1, Math.min(1, -Math.tan(phi) * Math.tan(dec))));
  return 24 * 60 / Math.PI * 0.0820 * dr * (ws * Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.sin(ws));
}
/** wind speed at 2 m from a reading at height z (m) */
function windAt2m(uz, z) { return z === 2 || !z ? uz : uz * 4.87 / Math.log(67.8 * z - 5.42); }
/** net radiation Rn from incoming solar Rs (MJ/m2/day), albedo 0.23 (FAO-56 eqs. 37-40) */
function netRadiation(rs, tmax, tmin, ea, ra, z) {
  var rso = (0.75 + 2e-5 * (z || 0)) * ra;
  var rns = 0.77 * rs;
  var ratio = rso > 0 ? Math.min(1, rs / rso) : 0.5;
  var rnl = SIGMA * (Math.pow(tmax + 273.16, 4) + Math.pow(tmin + 273.16, 4)) / 2 * (0.34 - 0.14 * Math.sqrt(Math.max(0, ea))) * (1.35 * ratio - 0.35);
  return rns - rnl;
}
/**
 * daily reference evapotranspiration ET0 (mm/day). Inputs: tmax, tmin (°C), rh_mean (%) or ea (kPa), u2 (m/s at 2 m),
 * rs (MJ/m2/day) or rn, lat (°), doy, elevation (m), g (soil heat flux, 0 for a day). Status 'ESTIMATED' when a missing
 * wind or radiation input was replaced (wind 2 m/s as FAO-56 recommends, radiation by Hargreaves' temperature method);
 * never silently zero.
 */
function et0PenmanMonteith(i) {
  var notes = [];
  var tmean = (i.tmax + i.tmin) / 2;
  var ea = i.ea !== undefined && i.ea !== null ? i.ea : actualVp(i.tmax, i.tmin, i.rh_mean);
  var es = (svp(i.tmax) + svp(i.tmin)) / 2;
  var u2 = i.u2;
  if (u2 === undefined || u2 === null || !isFinite(u2)) { u2 = 2; notes.push('wind missing: 2 m/s used'); }
  var ra = extraterrestrial(i.lat, i.doy);
  var rn = i.rn;
  if (rn === undefined || rn === null) {
    var rs = i.rs;
    if (rs === undefined || rs === null || !isFinite(rs)) { rs = 0.16 * Math.sqrt(Math.max(0, i.tmax - i.tmin)) * ra; notes.push('solar radiation missing: Hargreaves estimate used'); }
    rn = netRadiation(rs, i.tmax, i.tmin, ea, ra, i.elevation);
  }
  var d = svpSlope(tmean), g = psychrometric(pressure(i.elevation));
  var et0 = (0.408 * d * (rn - (i.g || 0)) + g * 900 / (tmean + 273) * u2 * Math.max(0, es - ea)) / (d + g * (1 + 0.34 * u2));
  return { et0: Math.max(0, et0), status: notes.length ? 'ESTIMATED' : 'OK', notes: notes, rn: rn, ra: ra, es: es, ea: ea, vpd: es - ea };
}
/** Hargreaves ET0 (mm/day) from temperature and Ra: the fallback when humidity, wind and radiation are all missing */
function et0Hargreaves(tmax, tmin, ra) { return Math.max(0, 0.0023 * ((tmax + tmin) / 2 + 17.8) * Math.sqrt(Math.max(0, tmax - tmin)) * 0.408 * ra); }

// ------------------------------------------------------------------ F02 crop coefficients
function etc(kc, et0) { return kc * et0; }
function etcAdjusted(ks, kcb, ke, et0) { return (ks * kcb + ke) * et0; }
/**
 * FAO-56 single crop coefficient for the fraction of the season (0..1) from the stage table: initial, development
 * (linear), mid-season, late season (linear to the end value). Stages are fractions of the season length.
 */
var KC = {
  // FAO-56 table 12 (rice: paddy, initial with standing water), stage lengths after table 11 as shares of the season
  rice: { ini: 1.05, mid: 1.20, end: 0.90, stages: [0.17, 0.33, 0.75], root_m: [0.3, 0.5], p: 0.20 },
  wheat: { ini: 0.40, mid: 1.15, end: 0.30, stages: [0.12, 0.40, 0.80], root_m: [0.3, 1.2], p: 0.55 }
};
function kcAt(crop, fraction) {
  var c = KC[crop]; if (!c) return null;
  var f = Math.max(0, Math.min(1, fraction)), s = c.stages;
  if (f <= s[0]) return c.ini;
  if (f <= s[1]) return c.ini + (c.mid - c.ini) * (f - s[0]) / (s[1] - s[0]);
  if (f <= s[2]) return c.mid;
  return c.mid + (c.end - c.mid) * (f - s[2]) / (1 - s[2]);
}
/** effective rooting depth (m) growing linearly from the initial to the full depth over the development stage */
function rootDepth(crop, fraction) {
  var c = KC[crop]; if (!c) return null;
  var f = Math.max(0, Math.min(1, fraction));
  return c.root_m[0] + (c.root_m[1] - c.root_m[0]) * Math.min(1, f / c.stages[1]);
}

// ------------------------------------------------------------------ F03 - F05 root-zone water
function taw(thetaFc, thetaWp, zr) { return 1000 * (thetaFc - thetaWp) * zr; }
function raw(p, tawMm) { return p * tawMm; }
/** root-zone depletion from a representative measured water content, bounded to 0 .. TAW */
function depletion(thetaFc, theta, zr, tawMm) {
  var d = 1000 * (thetaFc - theta) * zr;
  return { dr: Math.max(0, Math.min(tawMm === undefined ? Infinity : tawMm, d)), excess_mm: d < 0 ? -d : 0 };
}
/**
 * one daily water-balance step (all mm): D_t = D_(t-1) - (P - RO) - I - CR + ETc_adj + DP. Runoff and deep percolation
 * are explicit: water above field capacity (D < 0) drains as DP, so storage is conserved and D stays in 0 .. TAW.
 */
function waterBalanceStep(s) {
  var d = s.dr_prev - ((s.p || 0) - (s.ro || 0)) - (s.i || 0) - (s.cr || 0) + (s.etc || 0);
  var dp = 0, deficitCap = 0;
  if (d < 0) { dp = -d; d = 0; }
  if (s.taw !== undefined && d > s.taw) { deficitCap = d - s.taw; d = s.taw; } // the crop cannot extract below wilting point
  return { dr: d, dp: dp, unmet_et_mm: deficitCap };
}
/** water stress coefficient Ks (FAO-56 eq. 84), 0 .. 1 */
function ks(dr, tawMm, rawMm) {
  if (!(tawMm > 0)) return null;
  if (dr <= rawMm) return 1;
  if (dr >= tawMm) return 0;
  return (tawMm - dr) / (tawMm - rawMm);
}
/** USDA-SCS curve-number runoff from rain P (mm) */
function runoffCN(p, cn) { var s = 25400 / cn - 254, ia = 0.2 * s; return p > ia ? Math.pow(p - ia, 2) / (p + 0.8 * s) : 0; }

// ------------------------------------------------------------------ F06 irrigation dose
/** gross depth I_g = I_net / eta (mm), volume V_g = I_g A (L, with A in m2), run time t = V_g / Q (min, Q in L/min) */
function irrigationDose(inet, eta, areaM2, qLmin) {
  if (!(eta > 0 && eta <= 1)) return null;
  var ig = inet / eta, vg = ig * areaM2;
  return { gross_mm: ig, volume_l: vg, volume_m3: vg / 1000, minutes: qLmin > 0 ? vg / qLmin : null };
}

// ------------------------------------------------------------------ F07 - F10 development and canopy growth
/** daily degree days; options: cap Tmax / Tmin (upper threshold method) */
function gdd(tmax, tmin, tb, tcap) {
  var hi = tcap !== undefined ? Math.min(tmax, tcap) : tmax, lo = tcap !== undefined ? Math.min(tmin, tcap) : tmin;
  return Math.max(0, (hi + lo) / 2 - tb);
}
function logistic(t, K, r, t50) { return K / (1 + Math.exp(-r * (t - t50))); }
function lai(leafArea, groundArea) { return groundArea > 0 ? leafArea / groundArea : null; }
function fipar(k, laiV) { return 1 - Math.exp(-k * laiV); }
function apar(par, f) { return par * f; }
/** daily biomass increment (g/m2) = RUE (g/MJ APAR) x APAR x stress factors */
function rueGrowth(rue, aparV, fT, fW, fN) { return rue * aparV * (fT === undefined ? 1 : fT) * (fW === undefined ? 1 : fW) * (fN === undefined ? 1 : fN); }

// ------------------------------------------------------------------ F11 - F14 photosynthesis and yield
function lightResponse(I, alpha, amax, rd) { return alpha * I * amax / (alpha * I + amax) - rd; }
/** Farquhar-von Caemmerer-Berry C3 net assimilation (µmol CO2/m2/s), compatible units for Ci, O, Gamma*, Kc, Ko */
function farquhar(p) {
  var ac = p.vcmax * (p.ci - p.gamma_star) / (p.ci + p.kc * (1 + p.o / p.ko));
  var aj = p.j * (p.ci - p.gamma_star) / (4 * (p.ci + 2 * p.gamma_star));
  return { an: Math.min(ac, aj) - p.rd, ac: ac, aj: aj, limited_by: ac < aj ? 'Rubisco' : 'electron transport' };
}
/** harvest index yield, dry and fresh at moisture w (wet basis) */
function harvestYield(hi, biomassDry, w) { var yd = hi * biomassDry; return { dry: yd, fresh: w >= 0 && w < 1 ? yd / (1 - w) : null }; }
function rgr(b1, b2, t1, t2) { return b1 > 0 && b2 > 0 && t2 !== t1 ? (Math.log(b2) - Math.log(b1)) / (t2 - t1) : null; }

// ------------------------------------------------------------------ F15 - F19 nutrients and solution chemistry
function nutrientMassStep(m, mIn, mUptake, mOut, mRxn) { return m + mIn - mUptake - mOut + (mRxn || 0); }
function concentration(massG, volumeL) { return volumeL > 0 ? 1000 * massG / volumeL : null; }
function nutrientRemoval(yDryKg, cKgPerKg) { return yDryKg * cKgPerKg; }
function michaelisMenten(umax, km, c) { return umax * c / (km + c); }
/** EC normalised to 25 °C; beta about 0.019-0.021 /°C for nutrient solutions (use the probe's own coefficient) */
function ec25(ecT, beta, T) { return ecT / (1 + beta * (T - 25)); }
function ph(aH) { return aH > 0 ? -Math.log10(aH) : null; }

// ------------------------------------------------------------------ F20 - F23 climate, light, energy
function vpdAir(tair, rh) { var e = svp(tair); return e - e * rh / 100; }
function vpdLeaf(tleaf, tair, rh) { return svp(tleaf) - svp(tair) * rh / 100; }
/** dew point (°C) from air temperature and RH (Magnus form consistent with svp) */
function dewPoint(tair, rh) { var g = Math.log(Math.max(1e-6, rh) / 100) + 17.27 * tair / (tair + 237.3); return 237.3 * g / (17.27 - g); }
/** DLI (mol/m2/day) from PPFD samples [{ppfd, dt_s}] */
function dli(samples) { return 1e-6 * samples.reduce(function (s, x) { return s + x.ppfd * x.dt_s; }, 0); }
function dliConstant(ppfd, hours) { return 0.0036 * ppfd * hours; }
/** PPFD from illuminance; 0.0185 µmol/m2/s per lux for daylight (about 0.014-0.020 for LED / HPS). An estimate. */
function luxToPpfd(lux, factor) { return lux * (factor || 0.0185); }
/** lumped greenhouse sensible heat balance: dT/dt (K/s) and the ventilation heat loss (W) */
function greenhouseHeat(p) {
  var qvent = (p.rho || 1.2) * (p.cp || 1005) * p.vent_m3s * (p.t - p.t_out);
  var dTdt = (p.q_sol + (p.q_heat || 0) - p.ua * (p.t - p.t_out) - qvent - (p.q_cool || 0)) / p.c_th;
  return { dTdt: dTdt, q_vent: qvent };
}
function energyKwh(samples) { return samples.reduce(function (s, x) { return s + x.kw * x.hours; }, 0); }
function wue(yieldKg, waterM3) { return waterM3 > 0 ? yieldKg / waterM3 : null; }

// ------------------------------------------------------------------ F24 - F26 reservoirs and aquaponics
function reservoirStep(v, makeup, drain, evap, plant) { return v + makeup - drain - evap - plant; }
function hrt(volume, flow) { return flow > 0 ? volume / flow : null; }
/** dissolved oxygen after dt hours: dC/dt = kLa (C* - C) - r (exact solution for constant kLa and r) */
function dissolvedOxygen(c0, cSat, kla, r, dtH) {
  if (!(kla > 0)) return c0 - r * dtH;
  var ceq = cSat - r / kla;
  return ceq + (c0 - ceq) * Math.exp(-kla * dtH);
}
/** one Euler step of the TAN -> NO2-N -> NO3-N balance (mg N, rates mg N/h) */
function aquaponicNitrogen(s, r, dtH) {
  return {
    tan: s.tan + (r.fish - r.r1 - (r.l_tan || 0)) * dtH,
    no2: s.no2 + (r.r1 - r.r2 - (r.l_no2 || 0)) * dtH,
    no3: s.no3 + (r.r2 - (r.u_plant || 0) - (r.l_no3 || 0)) * dtH
  };
}
/** un-ionised ammonia fraction (Emerson et al. 1975, freshwater) */
function nh3Fraction(phV, tC) { var pka = 0.09018 + 2729.92 / (tC + 273.15); return 1 / (1 + Math.pow(10, pka - phV)); }

// ------------------------------------------------------------------ F27 - F30 remote sensing, risk, economics
function nd(a, b) { var d = a + b; return Math.abs(d) < 1e-9 ? null : (a - b) / d; }
function ndvi(nir, red) { return nd(nir, red); }
function ndre(nir, re) { return nd(nir, re); }
function savi(nir, red, L) { L = L === undefined ? 0.5 : L; var d = nir + red + L; return Math.abs(d) < 1e-9 ? null : (1 + L) * (nir - red) / d; }
function grossMargin(prices, yields, cVariable) { return prices.reduce(function (s, p, i) { return s + p * yields[i]; }, 0) - cVariable; }
function yieldGap(benchmark, observed) { return benchmark - observed; }

// ------------------------------------------------------------------ section 11: AquaCrop, WOFOST, F31, F32
/** AquaCrop normalised water productivity: B = WP* sum(Tr / ET0), Y = HI B (days with ET0 near zero are skipped) */
function aquacropBiomass(wpStar, tr, et0, hi) {
  var s = 0;
  for (var i = 0; i < tr.length; i++) if (et0[i] > 0.1) s += tr[i] / et0[i];
  var b = wpStar * s;
  return { biomass: b, yield: hi === undefined ? null : hi * b };
}
/** WOFOST growth: dW = Ce (A - Rm), never negative growth from conversion */
function wofostGrowth(ce, a, rm) { return ce * Math.max(0, a - rm); }
/** F31 weighted, scaled calibration objective sum_v w_v sum_t ((yhat - y) / s_v)^2 */
function calibrationObjective(series) {
  return series.reduce(function (s, v) {
    return s + v.weight * v.pred.reduce(function (a, p, t) { return isFinite(v.obs[t]) ? a + Math.pow((p - v.obs[t]) / v.scale, 2) : a; }, 0);
  }, 0);
}
/** F32 hybrid physics + ML: yhat = physics + residual correction, clipped to hard physical bounds with the reason */
function hybridResidual(physics, correction, lo, hi) {
  var y = physics + correction, reason = null;
  if (lo !== undefined && y < lo) { y = lo; reason = 'below the physical lower bound'; }
  if (hi !== undefined && y > hi) { y = hi; reason = 'above the physical upper bound'; }
  return { value: y, physics: physics, correction: correction, clipped: reason };
}

module.exports = {
  svp: svp, svpSlope: svpSlope, pressure: pressure, psychrometric: psychrometric, actualVp: actualVp, extraterrestrial: extraterrestrial,
  windAt2m: windAt2m, netRadiation: netRadiation, et0PenmanMonteith: et0PenmanMonteith, et0Hargreaves: et0Hargreaves,
  etc: etc, etcAdjusted: etcAdjusted, KC: KC, kcAt: kcAt, rootDepth: rootDepth,
  taw: taw, raw: raw, depletion: depletion, waterBalanceStep: waterBalanceStep, ks: ks, runoffCN: runoffCN, irrigationDose: irrigationDose,
  gdd: gdd, logistic: logistic, lai: lai, fipar: fipar, apar: apar, rueGrowth: rueGrowth,
  lightResponse: lightResponse, farquhar: farquhar, harvestYield: harvestYield, rgr: rgr,
  nutrientMassStep: nutrientMassStep, concentration: concentration, nutrientRemoval: nutrientRemoval, michaelisMenten: michaelisMenten, ec25: ec25, ph: ph,
  vpdAir: vpdAir, vpdLeaf: vpdLeaf, dewPoint: dewPoint, dli: dli, dliConstant: dliConstant, luxToPpfd: luxToPpfd, greenhouseHeat: greenhouseHeat,
  energyKwh: energyKwh, wue: wue, reservoirStep: reservoirStep, hrt: hrt, dissolvedOxygen: dissolvedOxygen, aquaponicNitrogen: aquaponicNitrogen,
  nh3Fraction: nh3Fraction, ndvi: ndvi, ndre: ndre, savi: savi, grossMargin: grossMargin, yieldGap: yieldGap,
  aquacropBiomass: aquacropBiomass, wofostGrowth: wofostGrowth, calibrationObjective: calibrationObjective, hybridResidual: hybridResidual
};
