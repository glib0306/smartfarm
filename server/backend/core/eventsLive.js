// Feeds the WebSocket channels from the internal event bus (SAD 12): every committed domain event is published once,
// right after its commit, on the channel of the module that emitted it. An event whose transaction rolls back is never sent.
//
//   mes.order.progress {id, ...}  ->  channel mes.events, event "order-progress", data {id, ..., event_id, type}
//
// The WebSocket event name is the type without its module, with "." and "_" as "-", which keeps the names the screens
// already listen for (order-progress, orders-issued, plan-created ...). High-rate telemetry (readings, device and
// controller states) and system alerts are not domain events and are still published directly by their owners.
var events = require('./events');
var realtime = require('../realtime');

var CHANNEL = { erp: 'erp.events', mes: 'mes.events', cps: 'cps.events', hardware: 'acs.devices', backup: 'system.alerts', platform: 'system.alerts' };

/** The WebSocket channel and event name of a bus event type */
function route(type) {
  var parts = String(type).split('.');
  return { channel: CHANNEL[parts[0]] || 'system.alerts', event: parts.slice(1).join('-').replace(/_/g, '-') };
}

function message(ev) {
  var r = route(ev.type);
  var p = ev.payload;
  var data = p && typeof p === 'object' && !Array.isArray(p) ? Object.assign({}, p) : { value: p };
  data.event_id = ev.id;
  data.type = ev.type;
  return { channel: r.channel, event: r.event, data: data };
}

var started = false;
function start() {
  if (started) return;
  started = true;
  events.live(function (ev) {
    var m = message(ev);
    realtime.publish(m.channel, m.event, m.data);
  });
}

module.exports = { start: start, route: route, message: message, CHANNEL: CHANNEL };
