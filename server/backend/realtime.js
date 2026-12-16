// Real-time channel hub (NFR-011): WebSocket server at /ws on the same port as the REST API.
// Clients connect with ws://<server>/ws?token=<login token>, then send {"type":"subscribe","channels":[...]}.
// Every message to a client is {"channel", "event", "data", "at"}.
var WebSocket = require('ws');
var url = require('url');
var auth = require('./core/auth');

var CHANNELS = {
  'erp.events': 'ERP data & operation events',
  'mes.events': 'MES execution & field events',
  'cps.events': 'CPS simulation & analysis events',
  'acs.devices': 'ACS / field device real-time data',
  'system.alerts': 'System alerts & notifications',
  'broadcast': 'General messages (all clients)'
};
var RECENT_MAX = 100;
// live data streams go to the screens but not into the recent list of the notification bell: sensor readings arrive every few
// seconds and would push the alarms and other events out of it
function isStream(channel, event) { return channel === 'acs.devices' || event === 'readings'; }

var wss = null;
var recent = [];
var counters = { connections_total: 0, messages_sent: 0, started_at: new Date().toISOString() };

function publish(channel, event, data) {
  var msg = { channel: channel, event: event, data: data || {}, at: new Date().toISOString() };
  if (!isStream(channel, event)) {
    recent.unshift(msg);
    if (recent.length > RECENT_MAX) recent.length = RECENT_MAX;
  }
  if (!wss) return msg;
  var text = JSON.stringify(msg);
  wss.clients.forEach(function (c) {
    if (c.readyState === WebSocket.OPEN && c.ok && (channel === 'broadcast' || c.channels.has(channel))) {
      c.send(text);
      counters.messages_sent++;
    }
  });
  return msg;
}

function attach(httpServer) {
  wss = new WebSocket.Server({ server: httpServer, path: '/ws' });
  wss.on('connection', function (ws, req) {
    var query = url.parse(req.url, true).query;
    var token = query.token;
    var p = auth.verifyToken(token);
    if (!p) { ws.close(4401, 'Login required'); return; }
    ws.userId = p.uid;
    // nothing is sent or taken until the account passes the same checks as an API request (approved, active, password)
    ws.ok = false;
    auth.userFromToken(token).then(function (r) {
      if (r.error) { ws.close(4401, r.error); return; }
      ws.ok = true;
      ws.channels.add('broadcast'); ws.channels.add('system.alerts');
      ws.early.splice(0).forEach(handle); // what the app sent while it was being checked (its subscriptions)
    }, function () { ws.close(1011, 'Server error'); });
    ws.early = [];
    ws.app = ['erp', 'mes', 'cps', 'server'].indexOf(query.app) >= 0 ? query.app : 'other';
    ws.channels = new Set();
    ws.isAlive = true;
    ws.connectedAt = new Date().toISOString();
    ws.ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    counters.connections_total++;
    ws.on('pong', function () { ws.isAlive = true; });
    ws.on('message', function (raw) {
      if (ws.ok) handle(raw);
      else if (ws.early.length < 20) ws.early.push(raw);
    });
    function handle(raw) {
      var m;
      try { m = JSON.parse(raw); } catch (e) { return; }
      if (m.type === 'subscribe' && Array.isArray(m.channels)) {
        m.channels.forEach(function (c) { if (CHANNELS[c]) ws.channels.add(c); });
        ws.send(JSON.stringify({ channel: 'broadcast', event: 'subscribed', data: { channels: Array.from(ws.channels) }, at: new Date().toISOString() }));
      } else if (m.type === 'unsubscribe' && Array.isArray(m.channels)) {
        m.channels.forEach(function (c) { ws.channels.delete(c); });
      } else if (m.type === 'ping') {
        ws.send(JSON.stringify({ channel: 'broadcast', event: 'pong', data: {}, at: new Date().toISOString() }));
      }
    }
  });
  // drop connections that stopped answering (cable pulled, client crashed)
  var timer = setInterval(function () {
    wss.clients.forEach(function (ws) {
      if (!ws.isAlive) return ws.terminate();
      ws.isAlive = false;
      ws.ping();
    });
  }, 30000);
  wss.on('close', function () { clearInterval(timer); });
  return wss;
}

function stats() {
  var subs = {};
  Object.keys(CHANNELS).forEach(function (c) { subs[c] = 0; });
  var clients = [];
  if (wss) {
    wss.clients.forEach(function (c) {
      if (!c.channels) return;
      c.channels.forEach(function (ch) { subs[ch] = (subs[ch] || 0) + 1; });
      clients.push({ user_id: c.userId, app: c.app || 'other', ip: c.ip, connected_at: c.connectedAt, channels: Array.from(c.channels) });
    });
  }
  return {
    running: !!wss, path: '/ws', active_connections: clients.length, clients: clients,
    channels: Object.keys(CHANNELS).map(function (c) { return { channel: c, description: CHANNELS[c], subscribers: subs[c] }; }),
    connections_total: counters.connections_total, messages_sent: counters.messages_sent, started_at: counters.started_at
  };
}

function recentEvents(channels, limit) {
  return recent.filter(function (m) { return !channels || channels.indexOf(m.channel) >= 0; }).slice(0, limit || 30);
}

module.exports = { CHANNELS: CHANNELS, attach: attach, publish: publish, stats: stats, recentEvents: recentEvents };
