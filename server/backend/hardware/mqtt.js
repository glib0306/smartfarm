// MQTT 3.1.1 in plain Node (no extra package): a client for the server and a small broker for the farm LAN.
//
// Client  connect(url, opts) -> { subscribe, publish, end, connected, on('message' | 'connect' | 'close' | 'error') }
//         QoS 0 and 1 both ways, keep-alive, user name and password, reconnects with back-off (1 s .. 30 s) and then
//         subscribes again and resends unacknowledged QoS 1 messages.
// Broker  createBroker({ port, host, auth }) -> { ready, close, stats, publish }
//         clean sessions only (nothing is stored across a disconnect or a restart), QoS 0 and 1 (QoS 2 is granted as 1),
//         retained messages in memory, + and # wildcards, keep-alive, last-will messages, optional user name and password.
//         Enough for devices and gateways on the farm LAN; a site with many devices or persistent sessions uses an
//         external broker (Mosquitto) and points the server at it instead.
// TLS     mqtts://host:8883 connects over TLS. A broker with a public certificate is checked as usual; the farm's own
//         certificate (server/tools/make-cert.js) is trusted by its SHA-256 fingerprint (opts.fingerprint), as the desktop
//         apps trust the farm server. createBroker({ tls: { pfx, passphrase } }) speaks MQTT over TLS only; its stats()
//         give the fingerprint of the certificate it serves.
var net = require('net');
var tls = require('tls');
var EventEmitter = require('events').EventEmitter;

var T = { CONNECT: 1, CONNACK: 2, PUBLISH: 3, PUBACK: 4, SUBSCRIBE: 8, SUBACK: 9, UNSUBSCRIBE: 10, UNSUBACK: 11, PINGREQ: 12, PINGRESP: 13, DISCONNECT: 14 };
var MAX_PACKET = 256 * 1024;

// ------------------------------------------------------------------ packets
function str(s) { var b = Buffer.from(String(s), 'utf8'); var l = Buffer.alloc(2); l.writeUInt16BE(b.length, 0); return Buffer.concat([l, b]); }
function u16(n) { var b = Buffer.alloc(2); b.writeUInt16BE(n & 0xffff, 0); return b; }
function packet(first, body) {
  var len = body.length;
  var lb = [];
  do { var d = len % 128; len = Math.floor(len / 128); if (len > 0) d |= 128; lb.push(d); } while (len > 0);
  return Buffer.concat([Buffer.from([first].concat(lb)), body]);
}
/** Splits a byte stream into packets; calls onPacket({ type, flags, body }) */
function reader(onPacket, onError) {
  var buf = Buffer.alloc(0);
  return function (chunk) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (buf.length < 2) return;
      var mult = 1;
      var len = 0;
      var i = 1;
      var byte;
      do {
        if (i >= buf.length) return;
        byte = buf[i++];
        len += (byte & 127) * mult;
        mult *= 128;
        if (mult > 128 * 128 * 128 * 128) return onError(new Error('MQTT: malformed length'));
      } while (byte & 128);
      if (len > MAX_PACKET) return onError(new Error('MQTT: packet larger than ' + MAX_PACKET + ' bytes'));
      if (buf.length < i + len) return;
      var p = { type: buf[0] >> 4, flags: buf[0] & 15, body: buf.slice(i, i + len) };
      buf = buf.slice(i + len);
      // a packet too short for its fields (a broken or hostile peer) closes this connection only
      try { onPacket(p); } catch (e) { return onError(new Error('MQTT: malformed packet (' + e.message + ')')); }
    }
  };
}
function readStr(b, o) { var l = b.readUInt16BE(o); return { v: b.slice(o + 2, o + 2 + l).toString('utf8'), o: o + 2 + l }; }
function publishPacket(topic, payload, qos, retain, id, dup) {
  var body = [str(topic)];
  if (qos > 0) body.push(u16(id));
  body.push(Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload === undefined ? '' : payload), 'utf8'));
  return packet((T.PUBLISH << 4) | (dup ? 8 : 0) | (qos << 1) | (retain ? 1 : 0), Buffer.concat(body));
}
function parsePublish(p) {
  var qos = (p.flags >> 1) & 3;
  var t = readStr(p.body, 0);
  var o = t.o;
  var id = null;
  if (qos > 0) { id = p.body.readUInt16BE(o); o += 2; }
  return { topic: t.v, qos: qos, retain: !!(p.flags & 1), id: id, payload: p.body.slice(o) };
}

/** true when the topic matches the filter (+ one level, # the rest) */
function matches(filter, topic) {
  var f = filter.split('/');
  var t = topic.split('/');
  for (var i = 0; i < f.length; i++) {
    if (f[i] === '#') return i < t.length || i === t.length; // "a/#" matches "a" too
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}
function validFilter(f) {
  if (!f || f.length > 200) return false;
  var parts = f.split('/');
  return parts.every(function (p, i) { return (p.indexOf('#') < 0 || (p === '#' && i === parts.length - 1)) && (p.indexOf('+') < 0 || p === '+'); });
}

// ------------------------------------------------------------------ client
function parseUrl(url) {
  var m = /^(mqtts?):\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/]+)(?::(\d+))?\/?$/i.exec(String(url || '').trim());
  if (!m) return null;
  var secure = m[1].toLowerCase() === 'mqtts';
  return { tls: secure, host: m[4], port: Number(m[5]) || (secure ? 8883 : 1883), username: m[2] ? decodeURIComponent(m[2]) : null, password: m[3] ? decodeURIComponent(m[3]) : null };
}

/** a SHA-256 fingerprint in one spelling: hex digits only, upper case */
function fingerprintOf(fp) { return String(fp || '').replace(/[^0-9a-f]/gi, '').toUpperCase(); }
function validFingerprint(fp) { return fingerprintOf(fp).length === 64;
}

function connect(url, opts) {
  opts = opts || {};
  var target = parseUrl(url);
  if (!target) throw new Error('MQTT: the broker address must look like mqtt://host:1883 or mqtts://host:8883');
  var c = new EventEmitter();
  var sock = null;
  var nextId = 1;
  var subs = {};     // filter -> qos
  var pending = {};  // id -> { packet, resolve, reject } (QoS 1 publish, SUBSCRIBE)
  var closed = false;
  var delay = 1000;
  var ping = null;
  var lastIn = 0;
  var keepalive = opts.keepalive === undefined ? 30 : opts.keepalive;
  var reconnect = opts.reconnect !== false;
  c.connected = false;
  c.lastError = null;

  function id() { nextId = (nextId % 65535) + 1; return nextId; }
  function send(b) { if (sock && c.connected) sock.write(b); }

  function open() {
    if (target.tls) {
      // with a fingerprint the certificate chain is not checked, the fingerprint is (a farm certificate signs itself)
      sock = tls.connect({ host: target.host, port: target.port, servername: net.isIP(target.host) ? undefined : target.host,
        rejectUnauthorized: !opts.fingerprint, ca: opts.ca || undefined });
    } else sock = net.connect({ host: target.host, port: target.port });
    sock.setNoDelay(true);
    var read = reader(onPacket, function (e) { c.lastError = e.message; sock.destroy(); });
    sock.on(target.tls ? 'secureConnect' : 'connect', function () {
      if (target.tls && opts.fingerprint) {
        var got = fingerprintOf((sock.getPeerCertificate() || {}).fingerprint256);
        if (got !== fingerprintOf(opts.fingerprint)) {
          c.lastError = 'the broker\'s certificate (SHA-256 ' + (got || 'none') + ') is not the trusted one';
          closed = !reconnect ? true : closed;
          sock.destroy();
          if (c.listenerCount('error')) c.emit('error', new Error('MQTT: ' + c.lastError));
          return;
        }
      }
      var user = opts.username || target.username;
      var pass = opts.password || target.password;
      var flags = 2; // clean session
      var payload = [str(opts.clientId || 'smartfarm-' + process.pid + '-' + Math.floor(Math.random() * 1e6))];
      if (opts.will) { flags |= 4 | ((opts.will.qos || 0) << 3) | (opts.will.retain ? 32 : 0); payload.push(str(opts.will.topic), str(opts.will.payload || '')); }
      if (user) { flags |= 128; payload.push(str(user)); }
      if (user && pass) { flags |= 64; payload.push(str(pass)); }
      sock.write(packet(T.CONNECT << 4, Buffer.concat([str('MQTT'), Buffer.from([4, flags]), u16(keepalive)].concat(payload))));
    });
    sock.on('data', function (d) { lastIn = Date.now(); read(d); });
    sock.on('error', function (e) { c.lastError = e.code === 'ECONNREFUSED' ? target.host + ':' + target.port + ' refused the connection' : e.message; });
    sock.on('close', function () {
      var was = c.connected;
      c.connected = false;
      if (ping) clearInterval(ping);
      ping = null;
      if (was) c.emit('close');
      if (closed || !reconnect) {
        Object.keys(pending).forEach(function (k) { pending[k].reject(new Error('MQTT: connection closed')); });
        pending = {};
        return;
      }
      setTimeout(function () { if (!closed) open(); }, delay);
      delay = Math.min(30000, delay * 2);
    });
  }

  function onPacket(p) {
    if (p.type === T.CONNACK) {
      if (p.body[1] !== 0) {
        c.lastError = 'the broker refused the connection (' + ({ 4: 'wrong user name or password', 5: 'not authorised' }[p.body[1]] || 'code ' + p.body[1]) + ')';
        c.emit('error', new Error('MQTT: ' + c.lastError));
        closed = !reconnect ? true : closed;
        sock.destroy();
        return;
      }
      c.connected = true;
      c.lastError = null;
      delay = 1000;
      if (keepalive > 0) {
        ping = setInterval(function () { send(packet(T.PINGREQ << 4, Buffer.alloc(0))); if (Date.now() - lastIn > keepalive * 1500) sock.destroy(); }, keepalive * 500);
        if (ping.unref) ping.unref();
      }
      // subscribe again and resend unacknowledged messages
      var filters = Object.keys(subs);
      if (filters.length) {
        var sid = id();
        sock.write(packet((T.SUBSCRIBE << 4) | 2, Buffer.concat([u16(sid)].concat(filters.map(function (f) { return Buffer.concat([str(f), Buffer.from([subs[f]])]); })))));
      }
      Object.keys(pending).forEach(function (k) { if (pending[k].resend) sock.write(pending[k].resend); });
      c.emit('connect');
    } else if (p.type === T.PUBLISH) {
      var m = parsePublish(p);
      if (m.qos > 0) send(packet(T.PUBACK << 4, u16(m.id)));
      c.emit('message', m.topic, m.payload, m);
    } else if (p.type === T.PUBACK || p.type === T.SUBACK || p.type === T.UNSUBACK) {
      var k = p.body.readUInt16BE(0);
      if (pending[k]) {
        var w = pending[k];
        delete pending[k];
        if (p.type === T.SUBACK && p.body.slice(2).some(function (rc) { return rc === 0x80; })) w.reject(new Error('MQTT: the broker refused the subscription'));
        else w.resolve(p.type === T.SUBACK ? Array.prototype.slice.call(p.body.slice(2)) : true);
      }
    }
  }

  function waitFor(k, resend) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { if (pending[k]) { delete pending[k]; reject(new Error('MQTT: no acknowledgement from the broker (timeout)')); } }, opts.ackTimeoutMs || 10000);
      pending[k] = { resend: resend, resolve: function (v) { clearTimeout(t); resolve(v); }, reject: function (e) { clearTimeout(t); reject(e); } };
    });
  }

  c.subscribe = function (filter, qos) {
    if (!validFilter(filter)) return Promise.reject(new Error('MQTT: invalid topic filter ' + filter));
    subs[filter] = Math.min(1, qos || 0);
    if (!c.connected) return Promise.resolve(null); // subscribed on connect
    var k = id();
    var w = waitFor(k, null);
    send(packet((T.SUBSCRIBE << 4) | 2, Buffer.concat([u16(k), str(filter), Buffer.from([subs[filter]])])));
    return w;
  };
  c.unsubscribe = function (filter) {
    delete subs[filter];
    if (!c.connected) return Promise.resolve(null);
    var k = id();
    var w = waitFor(k, null);
    send(packet((T.UNSUBSCRIBE << 4) | 2, Buffer.concat([u16(k), str(filter)])));
    return w;
  };
  c.publish = function (topic, payload, o) {
    o = o || {};
    var qos = Math.min(1, o.qos || 0);
    if (!topic || /[+#]/.test(topic)) return Promise.reject(new Error('MQTT: invalid topic ' + topic));
    if (qos === 0) {
      if (!c.connected) return Promise.reject(new Error('MQTT: not connected to the broker' + (c.lastError ? ': ' + c.lastError : '')));
      send(publishPacket(topic, payload, 0, o.retain));
      return Promise.resolve(true);
    }
    var k = id();
    var w = waitFor(k, publishPacket(topic, payload, 1, o.retain, k, true));
    if (c.connected) sock.write(publishPacket(topic, payload, 1, o.retain, k, false));
    return w;
  };
  c.end = function () {
    closed = true;
    if (sock) { if (c.connected) sock.write(packet(T.DISCONNECT << 4, Buffer.alloc(0))); sock.end(); sock.destroy(); }
    if (ping) clearInterval(ping);
  };
  /** resolves once connected, or rejects after timeoutMs */
  c.ready = function (timeoutMs) {
    if (c.connected) return Promise.resolve(c);
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { c.removeListener('connect', ok); reject(new Error('MQTT: no connection to ' + target.host + ':' + target.port + (c.lastError ? ' (' + c.lastError + ')' : ''))); }, timeoutMs || 5000);
      function ok() { clearTimeout(t); resolve(c); }
      c.once('connect', ok);
    });
  };
  open();
  return c;
}

// ------------------------------------------------------------------ broker
function createBroker(o) {
  o = o || {};
  var clients = new Set();
  var retained = {};
  var stats = { connections: 0, refused: 0, messages_in: 0, messages_out: 0, started_at: new Date().toISOString(), tls: !!o.tls, tls_errors: 0, tls_fingerprint: null };
  function onSocket(sock) {
    var cl = { sock: sock, id: null, subs: {}, nextId: 1, will: null, alive: false, lastIn: Date.now(), keepalive: 0, user: null };
    var read = reader(function (p) { cl.lastIn = Date.now(); onPacket(cl, p); }, function () { sock.destroy(); });
    sock.setNoDelay(true);
    sock.on('data', read);
    sock.on('error', function () { /* the client went away */ });
    sock.on('close', function () {
      clients.delete(cl);
      if (cl.will) route(cl.will.topic, cl.will.payload, cl.will.qos, cl.will.retain);
    });
    setTimeout(function () { if (!cl.alive) sock.destroy(); }, 10000); // CONNECT must come first and soon
  }
  var server = o.tls ? tls.createServer({ pfx: o.tls.pfx, passphrase: o.tls.passphrase || undefined }, onSocket) : net.createServer(onSocket);
  if (o.tls) server.on('tlsClientError', function () { stats.tls_errors++; });
  // every accepted socket, also while its TLS handshake or CONNECT is still pending: close() ends them all
  var sockets = new Set();
  server.on('connection', function (raw) { sockets.add(raw); raw.on('close', function () { sockets.delete(raw); }); });
  var sweep = setInterval(function () {
    clients.forEach(function (cl) { if (cl.keepalive && Date.now() - cl.lastIn > cl.keepalive * 1500) cl.sock.destroy(); });
  }, 5000);
  if (sweep.unref) sweep.unref();

  function out(cl, topic, payload, qos, retain) {
    var id = 0;
    if (qos > 0) { cl.nextId = (cl.nextId % 65535) + 1; id = cl.nextId; }
    cl.sock.write(publishPacket(topic, payload, qos, retain, id));
    stats.messages_out++;
  }
  function route(topic, payload, qos, retain) {
    if (retain) { if (payload.length) retained[topic] = { payload: payload, qos: qos }; else delete retained[topic]; }
    clients.forEach(function (cl) {
      if (!cl.alive) return;
      var best = -1;
      Object.keys(cl.subs).forEach(function (f) { if (matches(f, topic)) best = Math.max(best, cl.subs[f]); });
      if (best >= 0) out(cl, topic, payload, Math.min(qos, best), false);
    });
  }

  function onPacket(cl, p) {
    var s = cl.sock;
    if (!cl.alive && p.type !== T.CONNECT) return s.destroy();
    switch (p.type) {
      case T.CONNECT: {
        if (cl.alive) return s.destroy();
        var b = p.body;
        var name = readStr(b, 0);
        var level = b[name.o];
        var flags = b[name.o + 1];
        cl.keepalive = b.readUInt16BE(name.o + 2);
        var off = name.o + 4;
        if (name.v !== 'MQTT' || level !== 4) { s.end(packet(T.CONNACK << 4, Buffer.from([0, 1]))); return; }
        var cid = readStr(b, off); off = cid.o;
        var will = null;
        if (flags & 4) {
          var wt = readStr(b, off); off = wt.o;
          var wl = b.readUInt16BE(off);
          will = { topic: wt.v, payload: b.slice(off + 2, off + 2 + wl), qos: Math.min(1, (flags >> 3) & 3), retain: !!(flags & 32) };
          off += 2 + wl;
        }
        var user = null;
        var pass = null;
        if (flags & 128) { var u = readStr(b, off); user = u.v; off = u.o; }
        if (flags & 64) { var pw = readStr(b, off); pass = pw.v; off = pw.o; }
        if (o.auth && !o.auth(user, pass)) { stats.refused++; s.end(packet(T.CONNACK << 4, Buffer.from([0, user ? 4 : 5]))); return; }
        if (clients.size >= (o.maxClients || 500)) { stats.refused++; s.end(packet(T.CONNACK << 4, Buffer.from([0, 3]))); return; }
        // a second connection with the same client ID replaces the first
        clients.forEach(function (other) { if (other.id && other.id === cid.v) { other.will = null; other.sock.destroy(); } });
        cl.id = cid.v || 'anon-' + Math.random().toString(36).slice(2);
        cl.will = will;
        cl.user = user;
        cl.alive = true;
        clients.add(cl);
        stats.connections++;
        s.write(packet(T.CONNACK << 4, Buffer.from([0, 0])));
        return;
      }
      case T.PUBLISH: {
        var m = parsePublish(p);
        stats.messages_in++;
        if (!m.topic || /[+#]/.test(m.topic)) return s.destroy();
        if (m.qos > 0) s.write(packet(T.PUBACK << 4, u16(m.id)));
        route(m.topic, m.payload, Math.min(1, m.qos), m.retain);
        if (o.onPublish) { try { o.onPublish(m.topic, m.payload, cl.id); } catch (e) { /* observer only */ } }
        return;
      }
      case T.SUBSCRIBE: {
        var sid = p.body.readUInt16BE(0);
        var at = 2;
        var codes = [];
        var added = [];
        while (at < p.body.length) {
          var f = readStr(p.body, at); at = f.o;
          var q = Math.min(1, p.body[at++]);
          if (!validFilter(f.v)) { codes.push(0x80); continue; }
          cl.subs[f.v] = q;
          codes.push(q);
          added.push(f.v);
        }
        s.write(packet(T.SUBACK << 4, Buffer.concat([u16(sid), Buffer.from(codes)])));
        Object.keys(retained).forEach(function (t) {
          if (added.some(function (fv) { return matches(fv, t); })) out(cl, t, retained[t].payload, Math.min(retained[t].qos, cl.subs[added.filter(function (fv) { return matches(fv, t); })[0]]), true);
        });
        return;
      }
      case T.UNSUBSCRIBE: {
        var uid = p.body.readUInt16BE(0);
        var ua = 2;
        while (ua < p.body.length) { var uf = readStr(p.body, ua); ua = uf.o; delete cl.subs[uf.v]; }
        s.write(packet(T.UNSUBACK << 4, u16(uid)));
        return;
      }
      case T.PINGREQ: s.write(packet(T.PINGRESP << 4, Buffer.alloc(0))); return;
      case T.DISCONNECT: cl.will = null; s.end(); return;
      case T.PUBACK: return;
      default: s.destroy();
    }
  }

  var ready = new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(o.port || (o.tls ? 8883 : 1883), o.host || undefined, function () {
      server.removeListener('error', reject);
      var port = server.address().port;
      if (!o.tls) return resolve(port);
      // the fingerprint of the certificate as clients see it: one look at it over a local connection
      var s = tls.connect({ host: '127.0.0.1', port: port, rejectUnauthorized: false }, function () {
        stats.tls_fingerprint = fingerprintOf((s.getPeerCertificate() || {}).fingerprint256).replace(/(..)(?!$)/g, '$1:');
        s.destroy();
        resolve(port);
      });
      s.on('error', function () { resolve(port); });
    });
  });
  return {
    ready: ready,
    publish: function (topic, payload, qos, retain) { route(topic, Buffer.from(String(payload)), Math.min(1, qos || 0), !!retain); },
    stats: function () { return Object.assign({ clients: clients.size, retained: Object.keys(retained).length }, stats); },
    close: function () {
      clearInterval(sweep);
      clients.forEach(function (cl) { cl.will = null; cl.sock.destroy(); });
      sockets.forEach(function (raw) { raw.destroy(); });
      return new Promise(function (resolve) { server.close(function () { resolve(); }); });
    }
  };
}

module.exports = { connect: connect, createBroker: createBroker, matches: matches, validFilter: validFilter, parseUrl: parseUrl,
  fingerprintOf: fingerprintOf, validFingerprint: validFingerprint };
