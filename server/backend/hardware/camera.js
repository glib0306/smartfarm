// Cameras (roadmap R3): the server does not decode video streams (RTSP, H.264); it reads still images. A camera whose
// connection settings name its snapshot URL is tested by fetching one image, and the server console shows that image.
// Connection settings (iot_devices.conn_config), one per line:
//   snapshot=/cgi-bin/snapshot.jpg   the path on the camera's host (address; port 80, or snapshot_port=), or
//   snapshot_url=http://10.20.3.21/ISAPI/Streaming/channels/101/picture   the full URL (http or https)
//   fingerprint=AB:CD:..., header.<Name>=<value>   as for HTTP devices (hardware/httpDevice.js)
// Without a snapshot URL a camera gets the TCP connect test of its stream port.
var MAX_IMAGE = 4 * 1024 * 1024;

function conf(device) { return require('./drivers').conf(device.conn_config); }

/** the snapshot URL of a camera, or null */
function snapshotUrl(device) {
  var c = conf(device);
  if (c.snapshot_url) return /^https?:\/\//i.test(c.snapshot_url) ? c.snapshot_url : null;
  if (!c.snapshot) return null;
  var a = String(device.address || '').trim();
  var hp = require('./drivers').hostPort(a, 80);
  if (!hp) return null;
  var web = /^https?:\/\//i.test(a);
  var port = Number(c.snapshot_port) || (web ? hp.port : 80);
  return (/^https:/i.test(a) ? 'https' : 'http') + '://' + hp.host + ':' + port + (c.snapshot.charAt(0) === '/' ? '' : '/') + c.snapshot;
}

/** { type, width, height } of a JPEG or PNG image, or null when the bytes are neither */
function imageInfo(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { type: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  var i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    var marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    var len = buf.readUInt16BE(i + 2);
    // start of frame (baseline, progressive, ...): not DHT (C4), JPG (C8) or DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { type: 'image/jpeg', width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
    }
    i += 2 + len;
  }
  return { type: 'image/jpeg', width: null, height: null };
}

/** fetches one image: { image (Buffer), type, width, height, bytes, ms, url }; rejects when it is not an image */
async function snapshot(device, timeoutMs) {
  var u = snapshotUrl(device);
  if (!u) throw Object.assign(new Error('no snapshot URL: set snapshot=/... (on the camera\'s host) or snapshot_url=http(s)://... in the connection settings'), { status: 409 });
  var c = conf(device);
  var headers = { Accept: 'image/jpeg, image/png' };
  Object.keys(c).forEach(function (k) { if (/^header\.[A-Za-z0-9-]{1,40}$/.test(k)) headers[k.slice(7)] = c[k]; });
  var r = await require('./httpDevice').get(u, { headers: headers, fingerprint: c.fingerprint || null, timeoutMs: timeoutMs || 8000, maxBytes: MAX_IMAGE });
  if (r.status !== 200) throw new Error('HTTP ' + r.status + ' from ' + u);
  var info = imageInfo(r.body);
  if (!info) throw new Error(u + ' did not answer with a JPEG or PNG image');
  return { image: r.body, type: info.type, width: info.width, height: info.height, bytes: r.body.length, ms: r.ms, url: u };
}

/** connection test: one snapshot */
async function test(device, timeoutMs) {
  try {
    var s = await snapshot(device, timeoutMs);
    return { ok: true, latency_ms: s.ms, detail: 'Snapshot from ' + s.url + ': ' + (s.type === 'image/png' ? 'PNG' : 'JPEG') +
      (s.width ? ' ' + s.width + ' × ' + s.height : '') + ', ' + Math.max(1, Math.round(s.bytes / 1024)) + ' KB' };
  } catch (e) { return { ok: false, detail: e.message }; }
}

module.exports = { snapshotUrl: snapshotUrl, snapshot: snapshot, test: test, imageInfo: imageInfo, MAX_IMAGE: MAX_IMAGE };
