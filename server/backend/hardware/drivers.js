// Hardware interface drivers (SRS 6.2, roadmap R3): one entry per interface of the device register. Only what this server
// can really do is implemented; the rest says so instead of pretending (SRS 17 CR-005).
//   modbus_tcp   Modbus TCP master (hardware/modbus.js): function codes 1, 3, 4, 5, 6
//   modbus_rtu   Modbus RTU frames with CRC through a serial-to-Ethernet gateway in transparent mode (address host:port of
//                the gateway, conn_config unit_id=). A COM port of this computer is not opened directly: that needs a native
//                serial-port module this offline build does not include.
//   mqtt         MQTT 3.1.1 (hardware/mqtt.js, hardware/mqttHub.js): readings in on the device's topic, commands out with
//                the device's confirmation as feedback
//   http         JSON readings over HTTP or HTTPS (hardware/httpDevice.js) when the connection settings name the readings
//                URL (path= or url=); devices that post to /api/cps/ingest themselves get the TCP connect test
//   websocket    JSON readings streamed over a WebSocket (hardware/wsHub.js) when the connection settings name the URL
//                (path= or url=); otherwise the TCP connect test
//   camera       one still image from the snapshot URL (hardware/camera.js) when the settings name it; otherwise the
//                TCP connect test of the stream port (RTSP video is not decoded here)
//   tcp          a TCP connect test to the device's address
//   serial, rs232, rs485, usb, plc (vendor protocols), lora  no driver: "no driver installed"
// Measurements of Modbus and HTTP devices are read by hardware/poller.js. Devices of the hardware simulator never reach this file
// unless their configuration says driver=real (the bench test unit, tools/modbus-sim.js).
var net = require('net');
var modbus = require('./modbus');

var TCP_IFACES = ['tcp', 'websocket', 'http', 'camera'];
var NO_DRIVER = { serial: 'serial port', rs232: 'serial port (RS-232)', rs485: 'RS-485', usb: 'USB', plc: 'vendor PLC protocol', lora: 'LoRa' };
var ADVICE = {
  serial: 'connect it through a serial-to-Ethernet gateway and register it as modbus_rtu',
  rs485: 'connect the bus through a serial-to-Ethernet gateway and register the devices as modbus_rtu',
  lora: 'LoRa devices report through their gateway (HTTP or MQTT)'
};
/** "No RS-485 driver is installed on this server; connect the bus through ..." */
function missing(iface) { return 'No ' + (NO_DRIVER[iface] || iface) + ' driver is installed on this server' + (ADVICE[iface] ? '; ' + ADVICE[iface] : ''); }

function conf(text) {
  var out = {};
  String(text || '').split(/\r?\n/).forEach(function (l) {
    var i = l.indexOf('=');
    if (i > 0) out[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  });
  return out;
}

/** host and port from '10.20.1.40:502', 'rtsp://10.20.3.21/stream1', 'http://host:8080/x' */
function hostPort(address, def) {
  var a = String(address || '').trim();
  var m = /^[a-z]+:\/\/([^/:]+)(?::(\d+))?/i.exec(a);
  if (m) return { host: m[1], port: Number(m[2]) || (/^rtsp/i.test(a) ? 554 : /^https/i.test(a) ? 443 : 80) };
  m = /^([^\s:/]+)(?::(\d+))?$/.exec(a);
  if (!m) return null;
  return { host: m[1], port: Number(m[2]) || def };
}

function tcpConnect(host, port, timeoutMs) {
  return new Promise(function (resolve) {
    var t0 = Date.now();
    var s = net.connect({ host: host, port: port });
    var done = false;
    function end(ok, detail) {
      if (done) return;
      done = true;
      s.destroy();
      resolve({ ok: ok, latency_ms: Date.now() - t0, detail: detail });
    }
    s.setTimeout(timeoutMs || 3000, function () { end(false, 'no answer from ' + host + ':' + port + ' (timeout)'); });
    s.on('connect', function () { end(true, 'TCP connection to ' + host + ':' + port + ' accepted'); });
    s.on('error', function (e) { end(false, e.code === 'ECONNREFUSED' ? host + ':' + port + ' refused the connection' : e.message); });
  });
}

/** the Modbus link of a device row: { transport, host, port, unit, timeout_ms }; throws when it cannot have one */
function linkOf(device, timeoutMs) {
  var c = conf(device.conn_config);
  var rtu = device.interface === 'modbus_rtu';
  var address = String(device.address || '').trim();
  if (rtu && !c.gateway && /^(COM\d+|\/dev\/)/i.test(address)) {
    throw new Error('Modbus RTU on a serial port of this computer (' + address + ') needs a serial-port driver that is not installed; ' +
      'connect the RS-485 bus through a serial-to-Ethernet gateway and enter it as gateway=host:port');
  }
  var hp = hostPort(c.gateway || address, rtu ? 4001 : 502);
  if (!hp) throw new Error('Address must be host:port' + (rtu ? ' (the serial-to-Ethernet gateway), or gateway=host:port in the connection configuration' : ''));
  var unitInAddress = /unit\s*(\d{1,3})/i.exec(address);
  return { transport: rtu ? 'rtu' : 'tcp', host: hp.host, port: hp.port, unit: Number(c.unit_id) || (unitInAddress ? Number(unitInAddress[1]) : 1), timeout_ms: timeoutMs || 3000 };
}

// The Modbus TCP helpers by address, kept for the callers of the first driver version
function tcpMaster(host, port, unit, timeoutMs) { return modbus.master({ transport: 'tcp', host: host, port: port, unit: unit, timeout_ms: timeoutMs }); }
function readHolding(host, port, unit, reg, count, timeoutMs) { return tcpMaster(host, port, unit, timeoutMs).readHolding(reg, count); }
function readCoils(host, port, unit, reg, count, timeoutMs) { return tcpMaster(host, port, unit, timeoutMs).readCoils(reg, count); }
function writeRegister(host, port, unit, reg, value, timeoutMs) { return tcpMaster(host, port, unit, timeoutMs).writeRegister(reg, value); }
function writeCoil(host, port, unit, reg, on, timeoutMs) { return tcpMaster(host, port, unit, timeoutMs).writeCoil(reg, on); }

/** connection test of a device row (iot_devices): { ok, latency_ms, detail } */
async function test(device, timeoutMs) {
  var iface = device.interface;
  var c = conf(device.conn_config);
  if (iface === 'modbus_tcp' || iface === 'modbus_rtu') {
    try {
      var link = linkOf(device, timeoutMs);
      var reg = Number(c.register) || 0;
      var r = await modbus.master(link).readHolding(reg, 1);
      return { ok: true, latency_ms: r.latency_ms, detail: (link.transport === 'rtu' ? 'Modbus RTU (unit ' + link.unit + ' via ' + link.host + ':' + link.port + ')' : 'Modbus TCP') +
        ' read of holding register ' + reg + ' = ' + r.values[0] };
    } catch (e) { return { ok: false, detail: e.message }; }
  }
  if (iface === 'mqtt') return require('./mqttHub').test(device);
  if (iface === 'http' && require('./httpDevice').urlOf(device)) return require('./httpDevice').test(device, timeoutMs);
  if (iface === 'websocket' && require('./wsHub').urlOf(device)) return require('./wsHub').test(device, timeoutMs);
  if (iface === 'camera' && require('./camera').snapshotUrl(device)) return require('./camera').test(device, timeoutMs);
  if (TCP_IFACES.indexOf(iface) >= 0) {
    var hp2 = hostPort(device.address, iface === 'camera' ? 554 : 80);
    if (!hp2) return { ok: false, detail: 'This device pushes its data to the server; there is no address to connect to' };
    return tcpConnect(hp2.host, hp2.port, timeoutMs);
  }
  return { ok: false, detail: missing(iface) };
}

/** write an ACS output through the controller's interface; returns the value read back or confirmed (feedback) */
async function writePoint(controllerDevice, point, value, timeoutMs) {
  var iface = controllerDevice && controllerDevice.interface;
  if (iface === 'mqtt') return require('./mqttHub').writePoint(controllerDevice, point, value, timeoutMs);
  if (iface !== 'modbus_tcp' && iface !== 'modbus_rtu') {
    throw new Error(iface ? missing(iface) : 'This controller has no device with an interface to write through');
  }
  if (point.register_no === null || point.register_no === undefined) throw new Error(point.tag + ' has no register address');
  var m = modbus.master(linkOf(controllerDevice, timeoutMs));
  if (point.io === 'DO') {
    await m.writeCoil(point.register_no, Number(value) > 0);
    return (await m.readCoils(point.register_no, 1)).values[0];
  }
  // engineering value -> raw register (x write_scale, migration 018); a value the 16-bit register cannot hold is refused,
  // never clamped; the read-back is returned in engineering units
  var scale = Number(point.write_scale) > 0 ? Number(point.write_scale) : 1;
  var raw = Math.round(Number(value) * scale);
  if (!(raw >= 0 && raw <= 65535)) throw new Error(point.tag + ' = ' + value + ' cannot be written to a 16-bit register (raw ' + raw + ', scale ' + scale + ')');
  await m.writeRegister(point.register_no, raw);
  return (await m.readHolding(point.register_no, 1)).values[0] / scale;
}

module.exports = { test: test, writePoint: writePoint, conf: conf, hostPort: hostPort, tcpConnect: tcpConnect, linkOf: linkOf,
  readHolding: readHolding, readCoils: readCoils, writeRegister: writeRegister, writeCoil: writeCoil, NO_DRIVER: NO_DRIVER, ADVICE: ADVICE, missing: missing };
