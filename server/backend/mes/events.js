// What MES does when another module reports something (core/events.js).
//   cps.recommendation.decided   an accepted CPS recommendation is shown to the people who plan the work (mes.events,
//                                "cps-recommendation"); CPS itself does not switch equipment or write MES records
var events = require('../core/events');
var realtime = require('../realtime');

var FRESH_MS = 10 * 60 * 1000; // a notice delivered late (server down, retries) is no longer worth showing

events.after('cps.recommendation.decided', 'mes.recommendation-notice', function (ev) {
  var p = ev.payload || {};
  if (p.status !== 'accepted') return;
  if (ev.created_at && Date.now() - new Date(ev.created_at).getTime() > FRESH_MS) return;
  realtime.publish('mes.events', 'cps-recommendation', { id: p.id, rec_no: p.rec_no, title: p.title, action: p.action, priority: p.priority, field_id: p.field_id,
    event_id: ev.id, text: 'CPS recommendation ' + p.rec_no + ' accepted: ' + p.title });
});
