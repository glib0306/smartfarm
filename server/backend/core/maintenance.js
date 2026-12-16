// Maintenance flag: set while a database restore runs (server/backup). The API answers 503 and the background
// loops (CPS simulator and jobs, ACS control loop, device watchdog, backup scheduler) skip their turn.
// Setting `on` tells the listeners (hardware/client.js passes it on to the hardware service process).
var flag = { on: false, reason: null };
var listeners = [];

module.exports = {
  get on() { return flag.on; },
  set on(v) {
    flag.on = !!v;
    listeners.forEach(function (fn) { try { fn(flag.on, flag.reason); } catch (e) { console.error('maintenance listener:', e.message); } });
  },
  get reason() { return flag.reason; },
  set reason(v) { flag.reason = v; },
  onChange: function (fn) { listeners.push(fn); }
};
