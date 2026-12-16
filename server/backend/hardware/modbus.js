// Modbus master in plain Node (no extra package), for two transports:
//   tcp      Modbus TCP (MBAP header), one connection per request
//   rtu      Modbus RTU frames (unit, PDU, CRC-16) over a serial-to-Ethernet gateway in transparent mode ("RTU over TCP").
//            The RS-485 bus is half-duplex, so requests to one gateway are queued and sent one at a time.
// A COM port of this computer is not opened directly: that needs a native serial-port module, which this offline build does
// not include. Farm RS-485 buses are connected through such a gateway (drivers.js says so for a device set up otherwise).
// Function codes: 1 read coils, 3 read holding registers, 4 read input registers, 5 write coil, 6 write register.
var net = require('net');

// ------------------------------------------------------------------ PDUs
function readPdu(fc, addr, count) { return Buffer.from([fc, (addr >> 8) & 0xff, addr & 0xff, (count >> 8) & 0xff, count & 0xff]); }
function writeCoilPdu(addr, on) { return Buffer.from([5, (addr >> 8) & 0xff, addr & 0xff, on ? 0xff : 0, 0]); }
function writeRegPdu(addr, value) {
  var v = Math.max(0, Math.min(65535, Math.round(value)));
  return Buffer.from([6, (addr >> 8) & 0xff, addr & 0xff, (v >> 8) & 0xff, v & 0xff]);
}
function words(pdu) { var out = []; for (var i = 0; i < pdu[1] / 2; i++) out.push(pdu.readUInt16BE(2 + i * 2)); return out; }
function bits(pdu, count) { var out = []; for (var i = 0; i < count; i++) out.push((pdu[2 + (i >> 3)] >> (i & 7)) & 1); return out; }
function exception(res) { return res[0] & 0x80 ? new Error('Modbus exception ' + res[1] + ' for function ' + (res[0] & 0x7f)) : null; }

// ------------------------------------------------------------------ RTU framing
/** CRC-16/Modbus (polynomial 0xA001, initial 0xFFFF); sent low byte first */
function crc16(buf) {
  var crc = 0xffff;
  for (var i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (var b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}
function rtuFrame(unit, pdu) {
  var body = Buffer.concat([Buffer.from([unit & 0xff]), pdu]);
  var c = crc16(body);
  return Buffer.concat([body, Buffer.from([c & 0xff, (c >> 8) & 0xff])]);
}
/** length of the complete answer frame once its first bytes are in, or 0 when not known yet */
function rtuLength(buf) {
  if (buf.length < 3) return 0;
  var fc = buf[1];
  if (fc & 0x80) return 5;
  if (fc === 1 || fc === 2 || fc === 3 || fc === 4) return 5 + buf[2];
  if (fc === 5 || fc === 6 || fc === 15 || fc === 16) return 8;
  return -1;
}
/** checks an answer frame: { unit, pdu } or throws */
function rtuParse(frame) {
  var c = crc16(frame.slice(0, frame.length - 2));
  if (frame[frame.length - 2] !== (c & 0xff) || frame[frame.length - 1] !== ((c >> 8) & 0xff)) throw new Error('Modbus RTU: CRC error in the answer');
  return { unit: frame[0], pdu: frame.slice(1, frame.length - 2) };
}

// ------------------------------------------------------------------ transports
var tid = 1;
function tcpRequest(host, port, unit, pdu, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var t0 = Date.now();
    var id = tid = (tid + 1) & 0xffff;
    var head = Buffer.alloc(7);
    head.writeUInt16BE(id, 0);
    head.writeUInt16BE(0, 2);
    head.writeUInt16BE(pdu.length + 1, 4);
    head.writeUInt8(unit & 0xff, 6);
    var s = net.connect({ host: host, port: port });
    var buf = Buffer.alloc(0);
    var done = false;
    function end(err, res) {
      if (done) return;
      done = true;
      s.destroy();
      if (err) reject(err); else resolve({ pdu: res, latency_ms: Date.now() - t0 });
    }
    s.setTimeout(timeoutMs || 3000, function () { end(new Error('Modbus TCP ' + host + ':' + port + ': no answer (timeout)')); });
    s.on('connect', function () { s.write(Buffer.concat([head, pdu])); });
    s.on('error', function (e) { end(new Error('Modbus TCP ' + host + ':' + port + ': ' + (e.code === 'ECONNREFUSED' ? 'connection refused' : e.message))); });
    s.on('data', function (d) {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 7) return;
      var len = buf.readUInt16BE(4);
      if (buf.length < 6 + len) return;
      if (buf.readUInt16BE(0) !== id) return end(new Error('Modbus TCP: answer to another transaction'));
      var res = buf.slice(7, 6 + len);
      end(exception(res), res);
    });
  });
}

var queues = {}; // gateway "host:port" -> promise of the last request
function rtuRequest(host, port, unit, pdu, timeoutMs) {
  var key = host + ':' + port;
  var run = function () {
    return new Promise(function (resolve, reject) {
      var t0 = Date.now();
      var s = net.connect({ host: host, port: port });
      var buf = Buffer.alloc(0);
      var done = false;
      function end(err, res) {
        if (done) return;
        done = true;
        s.destroy();
        if (err) reject(err); else resolve({ pdu: res, latency_ms: Date.now() - t0 });
      }
      s.setTimeout(timeoutMs || 3000, function () { end(new Error('Modbus RTU via ' + key + ': no answer from unit ' + unit + ' (timeout)')); });
      s.on('connect', function () { s.write(rtuFrame(unit, pdu)); });
      s.on('error', function (e) { end(new Error('Modbus RTU gateway ' + key + ': ' + (e.code === 'ECONNREFUSED' ? 'connection refused' : e.message))); });
      s.on('data', function (d) {
        buf = Buffer.concat([buf, d]);
        var n = rtuLength(buf);
        if (n < 0) return end(new Error('Modbus RTU: unexpected function code ' + buf[1] + ' in the answer'));
        if (!n || buf.length < n) return;
        try {
          var r = rtuParse(buf.slice(0, n));
          if (r.unit !== (unit & 0xff)) return end(new Error('Modbus RTU: answer from unit ' + r.unit + ' instead of ' + unit));
          end(exception(r.pdu), r.pdu);
        } catch (e) { end(e); }
      });
    });
  };
  var p = (queues[key] || Promise.resolve()).then(run, run);
  queues[key] = p.catch(function () { /* the next request goes ahead */ });
  return p;
}

/** A master for one link: { transport: 'tcp' | 'rtu', host, port, unit, timeout_ms } */
function master(link) {
  var send = link.transport === 'rtu' ? rtuRequest : tcpRequest;
  function req(pdu) { return send(link.host, link.port, link.unit || 1, pdu, link.timeout_ms); }
  return {
    readCoils: function (addr, count) { return req(readPdu(1, addr, count || 1)).then(function (r) { return { values: bits(r.pdu, count || 1), latency_ms: r.latency_ms }; }); },
    readHolding: function (addr, count) { return req(readPdu(3, addr, count || 1)).then(function (r) { return { values: words(r.pdu), latency_ms: r.latency_ms }; }); },
    readInput: function (addr, count) { return req(readPdu(4, addr, count || 1)).then(function (r) { return { values: words(r.pdu), latency_ms: r.latency_ms }; }); },
    writeCoil: function (addr, on) { return req(writeCoilPdu(addr, on)); },
    writeRegister: function (addr, value) { return req(writeRegPdu(addr, value)); }
  };
}

/** Decodes register words: u16 (default), s16, u32, s32, f32 (two registers, high word first) */
function decode(values, type) {
  var b = Buffer.alloc(4);
  switch (type) {
    case 's16': return values[0] > 32767 ? values[0] - 65536 : values[0];
    case 'u32': return values[0] * 65536 + values[1];
    case 's32': b.writeUInt16BE(values[0], 0); b.writeUInt16BE(values[1], 2); return b.readInt32BE(0);
    case 'f32': b.writeUInt16BE(values[0], 0); b.writeUInt16BE(values[1], 2); return b.readFloatBE(0);
    default: return values[0];
  }
}
function widthOf(type) { return ['u32', 's32', 'f32'].indexOf(type) >= 0 ? 2 : 1; }

module.exports = { master: master, crc16: crc16, rtuFrame: rtuFrame, rtuParse: rtuParse, rtuLength: rtuLength, decode: decode, widthOf: widthOf };
