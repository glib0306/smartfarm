// Modbus test unit: a small Modbus server that stands in for a PLC or a sensor on the bench, so the real Modbus drivers of the
// server (server/backend/hardware/modbus.js, drivers.js, poller.js) can be tested without hardware. It is a SIMULATOR (AC-018):
// the device MB-LAB in the device register points at it.
//   node tools/modbus-sim.js [port=1502] [--rtu [unit=1]]
//   default  Modbus TCP
//   --rtu    Modbus RTU frames with CRC over TCP, as a serial-to-Ethernet gateway in transparent mode passes them on;
//            only requests for its unit number are answered, as on an RS-485 bus
// Holding registers 0..99 (register 0 counts up once a second), input registers 0..99, coils 0..63. Function codes 1, 3, 4, 5, 6.
var net = require('net');
var modbus = require('../backend/hardware/modbus');

function start(port, opts) {
  opts = opts || {};
  var holding = new Array(100).fill(0);
  var input = new Array(100).fill(0);
  var coils = new Array(64).fill(0);
  holding[1] = 1234;
  var timer = setInterval(function () { holding[0] = (holding[0] + 1) & 0xffff; }, 1000);

  /** the answer PDU to a request PDU */
  function answer(req) {
    var fc = req[0];
    var reg = req.readUInt16BE(1);
    var n = req.readUInt16BE(3);
    var res;
    if (fc === 3 || fc === 4) {
      var table = fc === 3 ? holding : input;
      if (reg + n > table.length) return Buffer.from([0x80 | fc, 2]);
      res = Buffer.alloc(2 + n * 2);
      res[0] = fc; res[1] = n * 2;
      for (var i = 0; i < n; i++) res.writeUInt16BE(table[reg + i], 2 + i * 2);
      return res;
    }
    if (fc === 1) {
      if (reg + n > coils.length) return Buffer.from([0x81, 2]);
      res = Buffer.alloc(2 + Math.ceil(n / 8));
      res[0] = 1; res[1] = Math.ceil(n / 8);
      for (var k = 0; k < n; k++) if (coils[reg + k]) res[2 + (k >> 3)] |= 1 << (k & 7);
      return res;
    }
    if (fc === 6) {
      if (reg >= holding.length) return Buffer.from([0x86, 2]);
      holding[reg] = n;
      return req.slice(0, 5);
    }
    if (fc === 5) {
      if (reg >= coils.length) return Buffer.from([0x85, 2]);
      coils[reg] = req[3] === 0xff ? 1 : 0;
      return req.slice(0, 5);
    }
    return Buffer.from([fc | 0x80, 1]);
  }

  var server = net.createServer(function (sock) {
    var buf = Buffer.alloc(0);
    sock.on('error', function () { /* client went away */ });
    sock.on('data', function (d) {
      buf = Buffer.concat([buf, d]);
      if (opts.rtu) {
        // requests are 8 bytes (unit, function, address, count or value, CRC)
        while (buf.length >= 8) {
          var frame = buf.slice(0, 8);
          buf = buf.slice(8);
          var r;
          try { r = modbus.rtuParse(frame); } catch (e) { continue; } // a frame with a bad CRC is ignored, as by a real slave
          if (r.unit !== (opts.unit || 1)) continue;
          sock.write(modbus.rtuFrame(r.unit, answer(r.pdu)));
        }
        return;
      }
      while (buf.length >= 7 && buf.length >= 6 + buf.readUInt16BE(4)) {
        var len = buf.readUInt16BE(4);
        var tf = buf.slice(0, 6 + len);
        buf = buf.slice(6 + len);
        var res = answer(tf.slice(7));
        var head = Buffer.alloc(7);
        tf.copy(head, 0, 0, 4);
        head.writeUInt16BE(res.length + 1, 4);
        head[6] = tf[6];
        sock.write(Buffer.concat([head, res]));
      }
    });
  });
  server.on('close', function () { clearInterval(timer); });
  return new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', function () { resolve({ server: server, holding: holding, input: input, coils: coils, port: server.address().port }); });
  });
}

if (require.main === module) {
  var port = Number(process.argv[2]) || 1502;
  var rtu = process.argv.indexOf('--rtu') >= 0;
  var unit = rtu ? Number(process.argv[process.argv.indexOf('--rtu') + 1]) || 1 : 1;
  start(port, { rtu: rtu, unit: unit }).then(function () {
    console.log('Modbus ' + (rtu ? 'RTU (unit ' + unit + ', over TCP)' : 'TCP') + ' test unit (simulator) listening on 127.0.0.1:' + port);
  }).catch(function (e) { console.error(e.message); process.exit(1); });
}
module.exports = { start: start };
