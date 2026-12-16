// CPS background work started with the server: the hardware simulator and device watchdog (simulator.js), a daily
// prediction run with reconciliation of measured outcomes (predictions.js), the recommendation refresh (advice.js) and the
// daily weather record from the weather station (weatherDaily.js).
// Set CPS_JOBS=0 to start the server without them.
var simulator = require('./simulator');
var predictions = require('./predictions');
var advice = require('./advice');
var weatherDaily = require('./weatherDaily');
var maintenance = require('../../core/maintenance');

var ADVICE_MS = 15 * 60000;
var PREDICT_MS = 60 * 60000;
var WEATHER_MS = 30 * 60000;
// for the server console: whether the jobs run and when each last ran
var state = { running: false, started_at: null, last: {} };

function safe(name, fn) {
  return function () {
    if (maintenance.on) return Promise.resolve();
    state.last[name] = new Date().toISOString();
    return Promise.resolve().then(fn).catch(function (e) { console.error('CPS ' + name + ':', e.message); });
  };
}

function start() {
  if (process.env.CPS_JOBS === '0') return;
  state.running = true;
  state.started_at = new Date().toISOString();
  var daily = safe('predictions', predictions.daily);
  var refresh = safe('recommendations', advice.refresh);
  simulator.start(function () { return daily().then(refresh); }).catch(function (e) { console.error('CPS jobs:', e.message); });
  setInterval(refresh, ADVICE_MS);
  setInterval(daily, PREDICT_MS);
  // the daily weather record from the weather station (weatherDaily.js): at the start and every half hour
  var weather = safe('daily weather', function () { return weatherDaily.update(3); });
  setTimeout(weather, 60000);
  setInterval(weather, WEATHER_MS);
}

module.exports = { start: start, state: state };
