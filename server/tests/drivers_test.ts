// Hardware drivers of roadmap R3: node server/tests/ts-run.js server/tests/drivers_test.ts
// No server needed; works on the farm database with a test sensor and test devices of its own (TST-DRV*), deleted at the end.
//   Modbus RTU through a serial gateway (tools/modbus-sim.js --rtu): CRC, unit address, connection test, ACS writes with feedback
//   Modbus reading (hardware/poller.js): point map -> CPS readings, a failing device is logged
//   MQTT (hardware/mqtt.js, mqttHub.js): built-in broker with sign-in, readings in through the CPS intake, bad payloads
//   logged, ACS writes confirmed by the device, no confirmation is an error
//   HTTP devices (hardware/httpDevice.js): JSON readings with json.* paths, scale and time, the MQTT formats, errors logged,
//   connection test, devices without a readings URL left alone
//   WebSocket devices (hardware/wsHub.js): header and subscription, readings, one a second, rejects, reconnection, tests
//   cameras (hardware/camera.js): still image from the snapshot URL, JPEG and PNG sizes, not an image, simulated cameras
//   MQTT over TLS: the built-in broker with a farm certificate (server/tools/make-cert.js, Windows only), the server trusting it
//   by fingerprint, a device with the fingerprint, plain MQTT, a wrong fingerprint and an unpinned client refused
import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
/* eslint-disable @typescript-eslint/no-var-requires */
type Q = (sql: string, p?: unknown[]) => Promise<any>;
const db: { query: Q; one(sql: string, p?: unknown[]): Promise<any>; pool: { end(cb: () => void): void } } = require('../backend/core/db');
const settings: { get(k: string, d?: string): Promise<string>; set(v: Record<string, string>): Promise<void> } = require('../backend/core/settings');
const modbus = require('../backend/hardware/modbus');
const drivers = require('../backend/hardware/drivers');
const poller = require('../backend/hardware/poller');
const mqtt = require('../backend/hardware/mqtt');
const hub = require('../backend/hardware/mqttHub');
const wsHub = require('../backend/hardware/wsHub');
const WebSocketServer: new (o: { host: string; port: number }) => any = require('ws').Server;
const WebSocketServerOn: new (o: { server: unknown }) => any = require('ws').Server;
const sim = require('../tools/modbus-sim');
const discovery = require('../backend/hardware/discovery');
/* eslint-enable @typescript-eslint/no-var-requires */

let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK   ' : 'FAIL ') + label + (ok || info === undefined ? '' : ' ' + JSON.stringify(info).slice(0, 400)));
}
async function err(fn: () => unknown): Promise<string> {
  try { await fn(); return ''; } catch (e) { return (e as Error).message; }
}
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const MQTT_KEYS = ['hw.mqtt_url', 'hw.mqtt_user', 'hw.mqtt_password', 'hw.mqtt_broker', 'hw.mqtt_broker_port', 'hw.mqtt_broker_tls', 'hw.mqtt_fingerprint'];
const config: { tls: { pfx: string; passphrase: string | null } | null } = require('../backend/core/config'); // eslint-disable-line @typescript-eslint/no-var-requires

async function cleanup(): Promise<void> {
  const ids = (await db.query("SELECT id FROM cps_sensors WHERE sensor_no LIKE 'TST-DRV%'")).map((r: any) => r.id);
  await db.query("DELETE l FROM iot_comm_log l JOIN iot_devices d ON d.id = l.device_id WHERE d.device_no LIKE 'TST-DRV%'");
  await db.query("DELETE FROM iot_devices WHERE device_no LIKE 'TST-DRV%'");
  if (ids.length) {
    for (const t of ['cps_readings', 'cps_alarms', 'cps_sensor_metrics', 'cps_sensor_keys']) await db.query('DELETE FROM ' + t + ' WHERE sensor_id IN (?)', [ids]);
    await db.query('DELETE FROM cps_sensors WHERE id IN (?)', [ids]);
  }
}

(async () => {
  const saved: Record<string, string> = {};
  for (const k of MQTT_KEYS) saved[k] = await settings.get(k, '');
  const sims: any[] = [];
  try {
    await cleanup();
    // ---------------------------------------------------------------- framing and decoding
    check('CRC-16/Modbus of 01 03 00 00 00 0A is C5 CD', modbus.rtuFrame(1, Buffer.from([3, 0, 0, 0, 10])).toString('hex') === '01030000000ac5cd');
    check('a frame with a wrong CRC is refused', /CRC/.test(await err(() => modbus.rtuParse(Buffer.from('01030000000ac5ce', 'hex')))));
    check('register types: s16, u32, f32', modbus.decode([65535], 's16') === -1 && modbus.decode([1, 2], 'u32') === 65538 && modbus.decode([0x41ac, 0], 'f32') === 21.5);
    const pts = poller.pointsOf({ 'point.temperature': 'input:0:s16*0.1', 'point.humidity': 'holding:2*0.1+1', unit_id: '1' });
    check('point map: metric, table, address, type, scale, offset', pts.length === 2 && pts[0].metric === 'temperature' && pts[0].table === 'input' &&
      pts[0].type === 's16' && pts[0].scale === 0.1 && pts[1].offset === 1, pts);
    check('a bad point is refused with the expected form', /holding\|input\|coil/.test(await err(() => poller.pointsOf({ 'point.x': 'register 4' }))));

    // ---------------------------------------------------------------- Modbus RTU through a gateway
    const rtu = await sim.start(0, { rtu: true, unit: 5 });
    sims.push(rtu);
    rtu.holding[0] = 77;
    const dev = { device_no: 'TST-DRV-R', interface: 'modbus_rtu', address: '127.0.0.1:' + rtu.port, conn_config: 'unit_id=5' };
    let t = await drivers.test(dev, 1500);
    check('RTU connection test through the gateway reads the register of unit 5', t.ok && /Modbus RTU \(unit 5/.test(t.detail) && /= 77/.test(t.detail), t);
    t = await drivers.test(Object.assign({}, dev, { conn_config: 'unit_id=6' }), 800);
    check('another unit number gets no answer (timeout)', !t.ok && /no answer from unit 6/.test(t.detail), t);
    t = await drivers.test(Object.assign({}, dev, { address: 'COM4 unit 1', conn_config: '' }), 800);
    check('a COM port of this computer is refused with the gateway advice', !t.ok && /serial-to-Ethernet gateway/.test(t.detail), t);
    t = await drivers.test(Object.assign({}, dev, { address: 'COM4 unit 5', conn_config: 'gateway=127.0.0.1:' + rtu.port }), 1500);
    check('gateway= with the unit number from "COM4 unit 5" works', t.ok, t);
    const fb1 = await drivers.writePoint(dev, { tag: 'FAN', io: 'DO', register_no: 3 }, 1, 1500);
    const fb2 = await drivers.writePoint(dev, { tag: 'VENT', io: 'AO', register_no: 9 }, 45, 1500);
    check('ACS writes over RTU return the value read back', fb1 === 1 && rtu.coils[3] === 1 && fb2 === 45 && rtu.holding[9] === 45, { fb1, fb2 });
    const parallel = await Promise.all([1, 2, 3, 4].map((i) => modbus.master({ transport: 'rtu', host: '127.0.0.1', port: rtu.port, unit: 5 }).readHolding(i, 1)));
    check('requests to one gateway are queued (half-duplex bus) and all answered', parallel.length === 4 && parallel[3].values[0] === rtu.holding[4]);
    // discovery behind the gateway: unit 5 answers, the others do not
    let found = await discovery.discover({ kind: 'modbus_rtu', gateway: '127.0.0.1:' + rtu.port, units: '3-6', timeout_ms: 200 });
    check('RTU discovery finds unit 5 behind the gateway and only it', found.found.length === 1 && found.found[0].unit_id === 5 && found.found[0].registered === null, found);
    check('a bad unit range is refused', /Units/.test(await err(() => discovery.discover({ kind: 'modbus_rtu', gateway: '127.0.0.1:' + rtu.port, units: '0-300' }))));
    check('host ranges: a short range, a /30 network, too many refused', discovery.hostRange('10.20.1.5-7').join(',') === '10.20.1.5,10.20.1.6,10.20.1.7' &&
      discovery.hostRange('10.20.1.4/30').join(',') === '10.20.1.5,10.20.1.6' && /At most|network range/.test(await err(() => discovery.hostRange('10.0.0.0/16'))));
    const tcpScan = await sim.start(0);
    sims.push(tcpScan);
    found = await discovery.discover({ kind: 'modbus_tcp', hosts: '127.0.0.1', port: tcpScan.port, timeout_ms: 500 });
    const nothing = await discovery.discover({ kind: 'modbus_tcp', hosts: '127.0.0.1', port: 1, timeout_ms: 300 });
    check('TCP discovery finds the Modbus unit on its port and nothing on a closed one', found.found.length === 1 && found.found[0].address === '127.0.0.1:' + tcpScan.port &&
      nothing.found.length === 0, { found, nothing });

    // ---------------------------------------------------------------- Modbus reading into CPS
    const tcp = await sim.start(0);
    sims.push(tcp);
    tcp.input[0] = 65536 - 25; // -2.5 C as s16 * 0.1
    tcp.holding[2] = 612;      // 61.2 %
    const ins = await db.query("INSERT INTO cps_sensors (sensor_no, name, kind, protocol, address, poll_s, simulated, status, comm_state, created_at) " +
      "VALUES ('TST-DRV-S', 'Driver test sensor', 'greenhouse', 'modbus_tcp', ?, 60, 0, 'active', 'unknown', NOW())", ['127.0.0.1:' + tcp.port]);
    const sensorId = ins.insertId;
    await db.query("INSERT INTO cps_sensor_metrics (sensor_id, metric, unit, valid_min, valid_max, max_step, severity) VALUES (?, 'temperature', 'C', -40, 60, NULL, 'warning'), " +
      "(?, 'humidity', '%', 0, 100, NULL, 'warning')", [sensorId, sensorId]);
    const d = await db.query("INSERT INTO iot_devices (device_no, name, category, interface, address, conn_config, poll_s, sensor_id, simulated, status, comm_state, created_at) " +
      "VALUES ('TST-DRV-M', 'Driver test probe', 'env_sensor', 'modbus_tcp', ?, ?, 5, ?, 0, 'active', 'unknown', NOW())",
    ['127.0.0.1:' + tcp.port, 'unit_id=1\npoint.temperature=input:0:s16*0.1\npoint.humidity=holding:2*0.1', sensorId]);
    poller.reset();
    await poller.tick();
    // a running SmartFarm server polls the test device too, so the checks look at the readings, not at how many there are
    let rows = await db.query("SELECT metric, MIN(value) AS value, MIN(quality) AS quality, MIN(source) AS source FROM cps_readings WHERE sensor_id = ? GROUP BY metric ORDER BY metric", [sensorId]);
    check('the poller reads the mapped registers into CPS readings (scaled, signed)', rows.length === 2 && Number(rows[0].value) === 61.2 &&
      Number(rows[1].value) === -2.5 && rows.every((r: any) => r.quality === 'ok' && r.source === 'device') && poller.state.readings === 2, rows);
    let devRow = await db.one('SELECT comm_state, last_seen_at FROM iot_devices WHERE id = ?', [d.insertId]);
    check('the device is online after the read', devRow.comm_state === 'online' && devRow.last_seen_at, devRow);
    const polls = poller.state.polls;
    await poller.tick();
    check('it is not read again before its interval', poller.state.polls === polls, poller.state);
    await new Promise((r) => tcp.server.close(r));
    sims.splice(sims.indexOf(tcp), 1);
    poller.reset();
    await poller.tick();
    const log = await db.query("SELECT event, detail FROM iot_comm_log WHERE device_id = ? ORDER BY id DESC LIMIT 1", [d.insertId]);
    devRow = await db.one('SELECT comm_state FROM iot_devices WHERE id = ?', [d.insertId]);
    check('a device that does not answer is logged and marked late', log[0] && log[0].event === 'read_failed' && /refused|timeout/.test(log[0].detail) && devRow.comm_state === 'late',
      { log, devRow });

    // ---------------------------------------------------------------- HTTP devices
    {
      let answer: { status: number; body: string } = { status: 200, body: '{}' };
      const seen: string[] = [];
      const web = http.createServer((req, res) => { seen.push(String(req.url) + ' ' + String(req.headers['x-key'] || '')); res.writeHead(answer.status, { 'Content-Type': 'application/json' }); res.end(answer.body); });
      await new Promise<void>((r) => web.listen(0, '127.0.0.1', () => r()));
      const wport = (web.address() as { port: number }).port;
      try {
        const hd = await db.query("INSERT INTO iot_devices (device_no, name, category, interface, address, conn_config, poll_s, sensor_id, simulated, status, comm_state, created_at) " +
          "VALUES ('TST-DRV-H', 'Driver test HTTP probe', 'env_sensor', 'http', ?, ?, 60, ?, 0, 'test', 'unknown', NOW())",
          ['127.0.0.1:' + wport, 'path=/api/values\nheader.X-Key=k-123\njson.temperature=data.t*0.1\njson.humidity=probes[1].rh\ntime=data.ts', sensorId]);
        await db.query("INSERT INTO iot_devices (device_no, name, category, interface, address, conn_config, poll_s, sensor_id, simulated, status, comm_state, created_at) " +
          "VALUES ('TST-DRV-P', 'Driver test HTTP pusher', 'env_sensor', 'http', '127.0.0.1:' , NULL, 60, ?, 0, 'test', 'unknown', NOW())", [sensorId]);
        const when = new Date(Date.now() - 3600000);
        const stamp = when.getFullYear() + '-' + ('0' + (when.getMonth() + 1)).slice(-2) + '-' + ('0' + when.getDate()).slice(-2) + ' ' + when.toTimeString().slice(0, 8);
        answer = { status: 200, body: JSON.stringify({ data: { t: 231, ts: stamp }, probes: [{ rh: 1 }, { rh: '64.5' }] }) };
        poller.reset();
        await poller.tick(await db.query("SELECT * FROM iot_devices WHERE device_no = 'TST-DRV-H'"));
        const hrows = await db.query('SELECT metric, value, quality, source, measured_at FROM cps_readings WHERE sensor_id = ? AND measured_at = ? ORDER BY metric', [sensorId, stamp]);
        check('HTTP: the poller reads the JSON paths, with scale and the device\'s time, into CPS readings', hrows.length === 2 && hrows[0].metric === 'humidity' &&
          Number(hrows[0].value) === 64.5 && Number(hrows[1].value) === 23.1 && hrows.every((r: any) => r.source === 'device'), hrows);
        check('HTTP: the request goes to the readings path with the configured header, and only for the device with a URL',
          seen.length === 1 && seen[0] === '/api/values k-123', seen);
        const hdev = await db.one('SELECT * FROM iot_devices WHERE id = ?', [hd.insertId]);
        check('HTTP: the device is online after the read', hdev.comm_state === 'online', hdev.comm_state);
        const htest = await drivers.test(hdev, 2000);
        check('HTTP: the connection test reads the device and says what came back', htest.ok && /HTTP GET http:\/\/127\.0\.0\.1:\d+\/api\/values: 2 readings \(temperature 23\.1, humidity 64\.5\)/.test(htest.detail), htest);
        answer = { status: 200, body: JSON.stringify({ data: { t: 'n/a' }, probes: [] }) };
        poller.reset();
        await poller.tick(await db.query("SELECT * FROM iot_devices WHERE device_no = 'TST-DRV-H'"));
        let hlog = await db.query('SELECT event, detail FROM iot_comm_log WHERE device_id = ? ORDER BY id DESC LIMIT 1', [hd.insertId]);
        check('HTTP: an answer without the number is logged and the device marked late', hlog[0] && hlog[0].event === 'read_failed' && /json.temperature: no number at data.t/.test(hlog[0].detail) &&
          (await db.one('SELECT comm_state FROM iot_devices WHERE id = ?', [hd.insertId])).comm_state === 'late', hlog);
        answer = { status: 503, body: 'busy' };
        poller.reset();
        await poller.tick(await db.query("SELECT * FROM iot_devices WHERE device_no = 'TST-DRV-H'"));
        hlog = await db.query('SELECT event, detail FROM iot_comm_log WHERE device_id = ? ORDER BY id DESC LIMIT 1', [hd.insertId]);
        check('HTTP: an error status is logged', hlog[0] && /HTTP 503 from http:\/\/127\.0\.0\.1:\d+\/api\/values/.test(hlog[0].detail), hlog);
        // the MQTT formats without json.* lines
        await db.query("UPDATE iot_devices SET conn_config = 'url=http://127.0.0.1:" + wport + "/plain' WHERE id = ?", [hd.insertId]);
        answer = { status: 200, body: JSON.stringify([{ metric: 'temperature', value: 17.75, measured_at: stamp.slice(0, 17) + '07' }]) };
        const plainRead = await (require('../backend/hardware/httpDevice') as { read(d: unknown, t: number): Promise<any> }).read(await db.one('SELECT * FROM iot_devices WHERE id = ?', [hd.insertId]), 2000); // eslint-disable-line @typescript-eslint/no-var-requires
        check('HTTP: without json.* lines the answer may be a list of readings, as over MQTT', plainRead.list.length === 1 && plainRead.list[0].value === 17.75, plainRead);
        await db.query("UPDATE iot_devices SET conn_config = 'url=http://127.0.0.1:1/none' WHERE id = ?", [hd.insertId]);
        const refusedTest = await drivers.test(await db.one('SELECT * FROM iot_devices WHERE id = ?', [hd.insertId]), 2000);
        check('HTTP: a device that does not answer fails its connection test', !refusedTest.ok && /refused/.test(refusedTest.detail), refusedTest);
        const pusher = await drivers.test(await db.one("SELECT * FROM iot_devices WHERE device_no = 'TST-DRV-P'"), 1000);
        check('HTTP: a device without a readings URL keeps the TCP connect test', !/HTTP GET/.test(pusher.detail), pusher);
      } finally {
        await new Promise((r) => web.close(r));
        await db.query("UPDATE iot_devices SET status = 'inactive' WHERE device_no IN ('TST-DRV-H', 'TST-DRV-P')");
      }
    }

    // ---------------------------------------------------------------- WebSocket devices
    {
      const opened: Array<{ url: string; key: string; sub: string; ws: any }> = [];
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      await new Promise<void>((r) => wss.on('listening', () => r()));
      wss.on('connection', (ws: any, req: http.IncomingMessage) => {
        const o = { url: String(req.url), key: String(req.headers['x-key'] || ''), sub: '', ws };
        opened.push(o);
        ws.on('message', (m: unknown) => { o.sub = String(m); });
        if (req.url === '/once') ws.send(JSON.stringify({ temperature: 16.5 }));
        if (req.url === '/drop') ws.terminate();
      });
      const wsPort = (wss.address() as { port: number }).port;
      const fmt = (d: Date): string => d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2) + ' ' + d.toTimeString().slice(0, 8);
      const reading = async (at: string): Promise<any[]> => db.query("SELECT value FROM cps_readings WHERE sensor_id = ? AND metric = 'temperature' AND measured_at = ?", [sensorId, at]);
      try {
        const wd = await db.query("INSERT INTO iot_devices (device_no, name, category, interface, address, conn_config, poll_s, sensor_id, simulated, status, comm_state, created_at) " +
          "VALUES ('TST-DRV-W', 'Driver test WebSocket probe', 'env_sensor', 'websocket', ?, ?, 60, ?, 0, 'test', 'unknown', NOW())",
          ['127.0.0.1:' + wsPort, 'path=/live\nheader.X-Key=w-1\nsubscribe={"sub":"all"}\njson.temperature=t*0.1\ntime=ts', sensorId]);
        await wsHub.start(await db.query("SELECT * FROM iot_devices WHERE device_no = 'TST-DRV-W'"));
        for (let i = 0; i < 40 && !(opened.length && opened[0].sub); i++) await wait(50);
        check('WebSocket: the hub connects to the device\'s path with its header and sends the subscription',
          opened.length === 1 && opened[0].url === '/live' && opened[0].key === 'w-1' && opened[0].sub === '{"sub":"all"}', opened.map((o) => ({ url: o.url, key: o.key, sub: o.sub })));
        const t1 = fmt(new Date(Date.now() - 7200000));
        const t2 = fmt(new Date(Date.now() - 7199000));
        opened[0].ws.send(JSON.stringify({ t: 205, ts: t1 }));
        opened[0].ws.send(JSON.stringify({ t: 999, ts: t2 }));
        let r1: any[] = [];
        for (let i = 0; i < 40 && !r1.length; i++) { await wait(50); r1 = await reading(t1); }
        await wait(200);
        check('WebSocket: a message becomes a CPS reading (path, scale, the device\'s time)', r1.length === 1 && Number(r1[0].value) === 20.5, r1);
        check('WebSocket: a second message within the same second is skipped, not stored', !(await reading(t2)).length && wsHub.status().skipped >= 1, wsHub.status());
        const wrow = await db.one('SELECT * FROM iot_devices WHERE id = ?', [wd.insertId]);
        check('WebSocket: the device is online', wrow.comm_state === 'online', wrow.comm_state);
        const wt = await drivers.test(wrow, 2000);
        check('WebSocket: the connection test reports the open connection and the last message', wt.ok && /^Connected to ws:\/\/127\.0\.0\.1:\d+\/live; last message \d+ s ago$/.test(wt.detail), wt);
        await wait(1100);
        opened[0].ws.send('not json');
        await wait(300);
        let wlog = await db.query('SELECT event, detail FROM iot_comm_log WHERE device_id = ? ORDER BY id DESC LIMIT 1', [wd.insertId]);
        check('WebSocket: a message that is not JSON is logged as rejected', wlog[0] && wlog[0].event === 'rejected' && /Unexpected token|JSON/.test(wlog[0].detail), wlog);
        opened[0].ws.terminate();
        for (let i = 0; i < 60 && opened.length < 2; i++) await wait(50);
        wlog = await db.query("SELECT event, detail FROM iot_comm_log WHERE device_id = ? AND event = 'read_failed' ORDER BY id DESC LIMIT 1", [wd.insertId]);
        check('WebSocket: a lost connection is logged, the device marked late, and the hub connects again', wlog[0] && /closed the connection/.test(wlog[0].detail) &&
          (await db.one('SELECT comm_state FROM iot_devices WHERE id = ?', [wd.insertId])).comm_state === 'late' && opened.length === 2, { wlog, opened: opened.length });
        // during a database restore nothing is written
        const maint: { on: boolean } = require('../backend/core/maintenance'); // eslint-disable-line @typescript-eslint/no-var-requires
        const t3 = fmt(new Date(Date.now() - 7100000));
        const skipped = wsHub.status().skipped;
        maint.on = true;
        try {
          await wait(1100);
          opened[1].ws.send(JSON.stringify({ t: 111, ts: t3 }));
          await wait(300);
        } finally { maint.on = false; }
        check('WebSocket: during a restore a message is skipped, not written', !(await reading(t3)).length && wsHub.status().skipped === skipped + 1, wsHub.status());
        wsHub.stop();
        // a device that takes the connection and drops it at once: retried with back-off and logged once
        await db.query("UPDATE iot_devices SET conn_config = 'path=/drop' WHERE id = ?", [wd.insertId]);
        const drops = opened.length;
        const logBefore = Number((await db.one("SELECT COUNT(*) AS n FROM iot_comm_log WHERE device_id = ? AND event = 'read_failed'", [wd.insertId])).n);
        await wsHub.start(await db.query("SELECT * FROM iot_devices WHERE device_no = 'TST-DRV-W'"));
        await wait(3600);
        wsHub.stop();
        const tries = opened.filter((o) => o.url === '/drop').length;
        const logged = Number((await db.one("SELECT COUNT(*) AS n FROM iot_comm_log WHERE device_id = ? AND event = 'read_failed'", [wd.insertId])).n) - logBefore;
        check('WebSocket: a device that drops every connection is retried with back-off (1, 2 s ...) and logged once', opened.length > drops && tries <= 3 && logged === 1, { tries, logged });
        const once = await drivers.test({ id: -1, device_no: 'TST-DRV-W2', interface: 'websocket', address: '127.0.0.1:' + wsPort, conn_config: 'path=/once' }, 2000);
        check('WebSocket: without the hub the connection test waits for one message and reads it', once.ok && /^WebSocket ws:\/\/127\.0\.0\.1:\d+\/once: 1 readings \(temperature 16\.5\)$/.test(once.detail), once);
        const none = await drivers.test({ id: -1, device_no: 'TST-DRV-W3', interface: 'websocket', address: '127.0.0.1:1', conn_config: 'path=/x' }, 2000);
        check('WebSocket: a device that does not answer fails its connection test', !none.ok && /refused/.test(none.detail), none);
      } finally {
        wsHub.stop();
        for (const o of opened) o.ws.terminate();
        await new Promise((r) => wss.close(r));
        await db.query("UPDATE iot_devices SET status = 'inactive' WHERE device_no = 'TST-DRV-W'");
      }
    }

    // ---------------------------------------------------------------- cameras: still images
    {
      // a JPEG header (SOI, APP0, SOF0 1280 x 720, EOI) and a PNG header (signature, IHDR 640 x 480)
      const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0'), Buffer.alloc(9),
        Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x03]), Buffer.alloc(9), Buffer.alloc(1200, 0x11), Buffer.from([0xff, 0xd9])]);
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'),
        Buffer.from([0, 0, 2, 0x80, 0, 0, 1, 0xe0, 8, 2, 0, 0, 0])]);
      const cam = http.createServer((req, res) => {
        if (req.url === '/snap.jpg') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(jpeg); } else if (req.url === '/still.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png); } else { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>login</html>'); }
      });
      await new Promise<void>((r) => cam.listen(0, '127.0.0.1', () => r()));
      const cport = (cam.address() as { port: number }).port;
      const devicesMod: { snapshot(id: number): Promise<any> } = require('../backend/hardware/devices'); // eslint-disable-line @typescript-eslint/no-var-requires
      try {
        const cd = await db.query("INSERT INTO iot_devices (device_no, name, category, interface, address, conn_config, poll_s, simulated, status, comm_state, created_at) " +
          "VALUES ('TST-DRV-K', 'Driver test camera', 'camera', 'camera', 'rtsp://127.0.0.1/stream1', ?, 60, 0, 'test', 'unknown', NOW())", ['snapshot=/snap.jpg\nsnapshot_port=' + cport]);
        const crow = await db.one('SELECT * FROM iot_devices WHERE id = ?', [cd.insertId]);
        const ct = await drivers.test(crow, 2000);
        check('camera: the connection test fetches one still image and reads its size', ct.ok && /^Snapshot from http:\/\/127\.0\.0\.1:\d+\/snap\.jpg: JPEG 1280 × 720, 1 KB$/.test(ct.detail), ct);
        const shot = await devicesMod.snapshot(cd.insertId);
        check('camera: the snapshot for the console is the image itself', shot.type === 'image/jpeg' && shot.width === 1280 && shot.height === 720 &&
          Buffer.from(shot.data, 'base64').equals(jpeg), { type: shot.type, width: shot.width, height: shot.height, bytes: shot.bytes });
        const pt = await drivers.test(Object.assign({}, crow, { conn_config: 'snapshot_url=http://127.0.0.1:' + cport + '/still.png' }), 2000);
        check('camera: a PNG from a full snapshot URL', pt.ok && /PNG 640 × 480/.test(pt.detail), pt);
        const nt = await drivers.test(Object.assign({}, crow, { conn_config: 'snapshot_url=http://127.0.0.1:' + cport + '/login' }), 2000);
        check('camera: an answer that is not an image fails the test', !nt.ok && /did not answer with a JPEG or PNG image/.test(nt.detail), nt);
        const rt = await drivers.test(Object.assign({}, crow, { conn_config: '', address: '127.0.0.1:1' }), 1000);
        check('camera: without a snapshot URL it keeps the TCP connect test of the stream port', !/Snapshot/.test(rt.detail) && /refused/.test(rt.detail), rt);
        await db.query('UPDATE iot_devices SET simulated = 1 WHERE id = ?', [cd.insertId]);
        const simErr = await err(() => devicesMod.snapshot(cd.insertId));
        check('camera: a simulated camera has no image to show', /Simulated camera/.test(simErr), simErr);
      } finally {
        await new Promise((r) => cam.close(r));
        await db.query("UPDATE iot_devices SET status = 'inactive' WHERE device_no = 'TST-DRV-K'");
      }
    }

    // ---------------------------------------------------------------- MQTT
    const port = 18000 + Math.floor(Math.random() * 2000);
    await settings.set({ 'hw.mqtt_url': 'mqtt://127.0.0.1:' + port, 'hw.mqtt_user': 'farmdev', 'hw.mqtt_password': 'test-pass-1', 'hw.mqtt_broker': '1', 'hw.mqtt_broker_port': String(port) });
    await db.query("INSERT INTO iot_devices (device_no, name, category, interface, address, conn_config, poll_s, sensor_id, simulated, status, comm_state, created_at) " +
      "VALUES ('TST-DRV-Q', 'Driver test MQTT probe', 'env_sensor', 'mqtt', NULL, NULL, 60, ?, 0, 'active', 'unknown', NOW())", [sensorId]);
    await hub.start();
    for (let i = 0; i < 30 && !hub.status().connected; i++) await wait(100);
    let st = hub.status();
    check('the server connects to the built-in broker with its credentials', st.connected && st.broker && st.broker.port === port, st);
    check('one subscription covers the default readings topics of the devices', st.subscriptions.length === 1 && st.subscriptions[0] === 'smartfarm/+/readings' && st.devices >= 1, st);
    const intruder = mqtt.connect('mqtt://127.0.0.1:' + port, { username: 'farmdev', password: 'wrong', reconnect: false });
    const refused = await new Promise<string>((r) => { intruder.on('error', (e: Error) => r(e.message)); setTimeout(() => r('no answer'), 3000); });
    check('a device with a wrong password is refused by the broker', /wrong user name or password/.test(refused), refused);
    const device = mqtt.connect('mqtt://127.0.0.1:' + port, { username: 'farmdev', password: 'test-pass-1' });
    await device.ready(3000);
    const before = Number((await db.query('SELECT COUNT(*) AS n FROM cps_readings WHERE sensor_id = ?', [sensorId]))[0].n);
    await wait(1100); // a new second: not a duplicate of the Modbus readings
    await device.publish('smartfarm/TST-DRV-Q/readings', JSON.stringify({ temperature: 18.25, humidity: 70 }), { qos: 1 });
    for (let i = 0; i < 30; i++) { if (Number((await db.query('SELECT COUNT(*) AS n FROM cps_readings WHERE sensor_id = ?', [sensorId]))[0].n) >= before + 2) break; await wait(100); }
    rows = await db.query("SELECT metric, value, quality FROM cps_readings WHERE sensor_id = ? ORDER BY id DESC LIMIT 2", [sensorId]);
    check('an MQTT message becomes CPS readings through the intake', rows.length === 2 && rows.some((r: any) => r.metric === 'temperature' && Number(r.value) === 18.25) &&
      rows.every((r: any) => r.quality === 'ok'), rows);
    devRow = await db.one("SELECT comm_state FROM iot_devices WHERE device_no = 'TST-DRV-Q'");
    check('the MQTT device is online', devRow.comm_state === 'online', devRow);
    await device.publish('smartfarm/TST-DRV-Q/readings', 'not json', { qos: 1 });
    await wait(300);
    const qlog = await db.query("SELECT l.event, l.detail FROM iot_comm_log l JOIN iot_devices d ON d.id = l.device_id WHERE d.device_no = 'TST-DRV-Q' ORDER BY l.id DESC LIMIT 1");
    check('a payload that is not JSON is logged as rejected', qlog[0] && qlog[0].event === 'rejected' && /Unexpected token|JSON/.test(qlog[0].detail), qlog);
    const qtest = await drivers.test(await db.one("SELECT * FROM iot_devices WHERE device_no = 'TST-DRV-Q'"), 1000);
    check('connection test of an MQTT device: broker connection and last message', qtest.ok && /last message on smartfarm\/TST-DRV-Q\/readings/.test(qtest.detail), qtest);

    // ACS output on an MQTT controller: the device confirms on its state topic
    await device.subscribe('smartfarm/TST-DRV-C/cmd/#', 1);
    device.on('message', (topic: string, payload: Buffer) => {
      const m = /^smartfarm\/TST-DRV-C\/cmd\/(.+)$/.exec(topic);
      if (m && m[1] !== 'MUTE') device.publish('smartfarm/TST-DRV-C/state/' + m[1], payload.toString(), { qos: 1 });
    });
    await wait(100);
    const ctl = { device_no: 'TST-DRV-C', interface: 'mqtt', conn_config: '' };
    const fb = await drivers.writePoint(ctl, { tag: 'FAN1', io: 'DO' }, 1, 2000);
    check('an ACS write over MQTT returns the value the device confirms', fb === 1, fb);
    const silent = await err(() => drivers.writePoint(ctl, { tag: 'MUTE', io: 'DO' }, 1, 800));
    check('no confirmation from the device is an error (no feedback)', /did not confirm MUTE/.test(silent), silent);
    // a device that publishes but is not registered shows up in discovery
    await device.publish('smartfarm/TST-DRV-NEW/readings', JSON.stringify({ temperature: 20 }), { qos: 1 });
    await wait(200);
    const mq = await discovery.discover({ kind: 'mqtt' });
    check('MQTT discovery lists a publishing device that is not registered, not the registered one', mq.found.some((f: any) => f.device_id === 'TST-DRV-NEW' && !f.registered && /temperature/.test(f.sample)) &&
      !mq.found.some((f: any) => f.device_id === 'TST-DRV-Q'), mq);
    st = hub.status();
    check('the status counts messages, readings and rejects', st.readings >= 2 && st.rejected >= 1 && st.broker.clients >= 2, st);
    device.end();

    // broken packets from the LAN close only their own connection (before: the process stopped)
    for (const bytes of [[0x10, 0x00], [0x30, 0x01, 0x00], [0x82, 0x00], [0x10, 0x03, 0x00, 0x09, 0x41]]) {
      const raw = net.connect(port, '127.0.0.1');
      await new Promise<void>((r) => raw.on('connect', () => r()));
      raw.write(Buffer.from(bytes));
      await new Promise<void>((r) => { raw.on('close', () => r()); setTimeout(() => { raw.destroy(); r(); }, 1000); });
    }
    const after = mqtt.connect('mqtt://127.0.0.1:' + port, { username: 'farmdev', password: 'test-pass-1', reconnect: false });
    check('a malformed MQTT packet closes only its connection; the broker keeps working', !!(await after.ready(2000).catch(() => null)) && hub.status().connected, hub.status());
    after.end();
    // two saves at once: one broker, one connection, readings stored once
    await Promise.all([hub.start(), hub.start()]);
    for (let i = 0; i < 30 && !hub.status().connected; i++) await wait(100);
    st = hub.status();
    check('two restarts at the same moment leave one working broker and connection', st.connected && st.broker && !st.broker.error && st.broker.clients === 1, st);
    // a socket that never sends CONNECT does not hold up stopping the broker
    const idle = net.connect(port, '127.0.0.1');
    await new Promise<void>((r) => idle.on('connect', () => r()));
    const t0 = Date.now();
    await hub.stop();
    check('the broker stops at once, even with a connection that never signed in', Date.now() - t0 < 1500, Date.now() - t0);
    idle.destroy();
    await hub.start();
    for (let i = 0; i < 30 && !hub.status().connected; i++) await wait(100);

    // ---------------------------------------------------------------- MQTT over TLS
    const certDir = process.platform === 'win32' ? fs.mkdtempSync(path.join(os.tmpdir(), 'sf-mqtts-')) : null;
    const made = certDir ? cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'make-cert.js'), '--out', certDir], { encoding: 'utf8', timeout: 120000 }) : null;
    if (!certDir || !made || made.status !== 0) console.log('SKIP MQTT over TLS: no farm certificate can be made here');
    else {
      const savedTls = config.tls;
      try {
        config.tls = { pfx: path.join(certDir, 'server.pfx'), passphrase: null }; // as HTTPS_PFX would set it
        const pin = crypto.createHash('sha256').update(fs.readFileSync(path.join(certDir, 'server.cer'))).digest('hex').toUpperCase().match(/.{2}/g)!.join(':');
        const sport = port + 1;
        await settings.set({ 'hw.mqtt_url': 'mqtts://127.0.0.1:' + sport, 'hw.mqtt_broker_port': String(sport), 'hw.mqtt_broker_tls': '1', 'hw.mqtt_fingerprint': '' });
        await hub.start();
        for (let i = 0; i < 50 && !hub.status().connected; i++) await wait(100);
        st = hub.status();
        check('TLS: the built-in broker serves the farm certificate and shows its fingerprint', st.broker && st.broker.tls && !st.broker.error && st.broker.tls_fingerprint === pin,
          { broker: st.broker, pin });
        check('TLS: the server connects to its own broker over mqtts://, trusting it by fingerprint', st.connected && st.tls === 'fingerprint', st);
        const sdev = mqtt.connect('mqtts://127.0.0.1:' + sport, { username: 'farmdev', password: 'test-pass-1', fingerprint: pin.replace(/:/g, '').toLowerCase() });
        await sdev.ready(5000);
        const n0 = Number((await db.query('SELECT COUNT(*) AS n FROM cps_readings WHERE sensor_id = ?', [sensorId]))[0].n);
        await wait(1100);
        await sdev.publish('smartfarm/TST-DRV-Q/readings', JSON.stringify({ temperature: 19.5 }), { qos: 1 });
        let n1 = n0;
        for (let i = 0; i < 30 && n1 <= n0; i++) { await wait(100); n1 = Number((await db.query('SELECT COUNT(*) AS n FROM cps_readings WHERE sensor_id = ?', [sensorId]))[0].n); }
        check('TLS: a device with the fingerprint (any spelling) connects and its reading arrives', n1 === n0 + 1, { n0, n1 });
        sdev.end();
        const plain = mqtt.connect('mqtt://127.0.0.1:' + sport, { username: 'farmdev', password: 'test-pass-1', reconnect: false });
        check('TLS: plain MQTT is not answered on the TLS port', /no connection/.test(await err(() => plain.ready(2000))));
        plain.end();
        const wrong = mqtt.connect('mqtts://127.0.0.1:' + sport, { username: 'farmdev', password: 'test-pass-1', reconnect: false, fingerprint: '00'.repeat(32) });
        const why = await new Promise<string>((r) => { wrong.on('error', (e: Error) => r(e.message)); setTimeout(() => r('no answer'), 3000); });
        check('TLS: a client pinned to another fingerprint refuses the broker', /not the trusted one/.test(why) && !wrong.connected, why);
        wrong.end();
        const unpinned = mqtt.connect('mqtts://127.0.0.1:' + sport, { username: 'farmdev', password: 'test-pass-1', reconnect: false });
        check('TLS: without the fingerprint the self-signed certificate fails the usual check', /no connection.*(self.signed|certificate)/i.test(await err(() => unpinned.ready(3000))));
        unpinned.end();
        st = hub.status();
        check('TLS: the broker counts the failed handshakes', (st.broker.tls_errors || 0) >= 1, st.broker);
        check('TLS: mqtts:// addresses and fingerprints are understood', mqtt.parseUrl('mqtts://farm.local').port === 8883 && mqtt.parseUrl('mqtts://farm.local').tls === true &&
          mqtt.parseUrl('mqtt://farm.local').tls === false && mqtt.validFingerprint(pin) && !mqtt.validFingerprint('AB:CD'));
        // an HTTPS device with the same kind of certificate: trusted by its fingerprint only
        const passFile = path.join(certDir, 'server.pfx.pass');
        const tokens: string[] = [];
        const web = https.createServer({ pfx: fs.readFileSync(path.join(certDir, 'server.pfx')), passphrase: fs.existsSync(passFile) ? fs.readFileSync(passFile, 'utf8').trim() : undefined },
          (req, res) => { tokens.push(String(req.headers.authorization || '')); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"temperature": 22.5}'); });
        // the same server answers WebSocket upgrades (wss)
        const wssTls = new WebSocketServerOn({ server: web });
        wssTls.on('connection', (ws: any, req: http.IncomingMessage) => { tokens.push('ws ' + String(req.headers.authorization || '')); ws.send('{"temperature": 21}'); });
        await new Promise<void>((r) => web.listen(0, '127.0.0.1', () => r()));
        try {
          const wport = (web.address() as { port: number }).port;
          const hurl = 'url=https://127.0.0.1:' + wport + '/r';
          const httpDevice: { read(d: unknown, t: number): Promise<any> } = require('../backend/hardware/httpDevice'); // eslint-disable-line @typescript-eslint/no-var-requires
          const pinned = await httpDevice.read({ interface: 'http', conn_config: hurl + '\nfingerprint=' + pin + '\nheader.Authorization=Bearer good' }, 3000);
          check('HTTPS device: read with the pinned fingerprint', pinned.list.length === 1 && pinned.list[0].value === 22.5, pinned);
          const other = await err(() => httpDevice.read({ interface: 'http', conn_config: hurl + '\nfingerprint=' + '11'.repeat(32) + '\nheader.Authorization=Bearer secret' }, 3000));
          const unpinned = await err(() => httpDevice.read({ interface: 'http', conn_config: hurl }, 3000));
          check('HTTPS device: another fingerprint, or none with a self-signed certificate, is refused', /not the trusted one/.test(other) && /self.signed|certificate/i.test(unpinned), { other, unpinned });
          check('HTTPS device: with another fingerprint nothing is sent, so its header (a key) does not leak', JSON.stringify(tokens) === JSON.stringify(['Bearer good']), tokens);
          const plainPin = await err(() => httpDevice.read({ interface: 'http', conn_config: 'url=http://127.0.0.1:1/r\nfingerprint=' + pin }, 1000));
          check('HTTP device: a fingerprint on a plain http:// address is refused', /needs an https:\/\/ address/.test(plainPin), plainPin);
          const wsurl = 'url=wss://127.0.0.1:' + wport + '/live';
          const wok = await drivers.test({ id: -2, device_no: 'TST-DRV-WS', interface: 'websocket', conn_config: wsurl + '\nfingerprint=' + pin + '\nheader.Authorization=Bearer w-good' }, 3000);
          check('wss device: connects and reads with the pinned fingerprint', wok.ok && /1 readings \(temperature 21\)/.test(wok.detail), wok);
          const wbad = await drivers.test({ id: -2, device_no: 'TST-DRV-WS', interface: 'websocket', conn_config: wsurl + '\nfingerprint=' + '22'.repeat(32) + '\nheader.Authorization=Bearer w-secret' }, 3000);
          check('wss device: another fingerprint is refused before the opening request is sent', !wbad.ok && /not the trusted one/.test(wbad.detail) &&
            tokens.indexOf('ws Bearer w-secret') < 0 && tokens.indexOf('ws Bearer w-good') >= 0, { wbad, tokens });
        } finally {
          wssTls.close();
          await new Promise((r) => web.close(r));
        }
      } finally {
        config.tls = savedTls;
        fs.rmdirSync(certDir, { recursive: true });
      }
    }
  } catch (e) {
    fails++;
    console.log('FAIL unexpected error: ' + ((e as Error).stack || e));
  } finally {
    await hub.stop();
    poller.stop();
    await settings.set(saved);
    for (const s of sims) await new Promise((r) => s.server.close(r));
    await cleanup();
    db.pool.end(() => undefined);
  }
  console.log(fails ? '\n' + fails + ' FAILED' : '\nall driver checks passed');
  process.exitCode = fails ? 1 : 0;
})();

export {}; // a module of its own, so its names do not clash with the other tests
