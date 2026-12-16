// Administrative configuration stored in sys_settings (AM-011). Values are cached for a few seconds and the
// cache is cleared whenever settings are saved through set().
var db = require('./db');

var cache = null;
var loadedAt = 0;
var TTL = 10000;
var savedHooks = []; // told after set(): the hardware service process clears its cache too (hardware/client.js)

/** Forget the cached values (the next read goes to the database) */
function clear() { cache = null; savedHooks.forEach(function (fn) { try { fn(null); } catch (e) { console.error('settings hook:', e.message); } }); }
function onSaved(fn) { savedHooks.push(fn); }

async function all() {
  if (cache && Date.now() - loadedAt < TTL) return cache;
  var rows = await db.query('SELECT setting_key, setting_value FROM sys_settings');
  var m = {};
  rows.forEach(function (r) { m[r.setting_key] = r.setting_value; });
  cache = m;
  loadedAt = Date.now();
  return m;
}

async function get(key, fallback) {
  var m = await all();
  return m[key] === undefined || m[key] === null || m[key] === '' ? fallback : m[key];
}

async function num(key, fallback) {
  var v = Number(await get(key, fallback));
  return isFinite(v) ? v : fallback;
}

async function set(values) {
  var keys = Object.keys(values);
  for (var i = 0; i < keys.length; i++) {
    await db.query('INSERT INTO sys_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)',
      [keys[i], String(values[keys[i]])]);
  }
  cache = null;
  savedHooks.forEach(function (fn) { try { fn(keys); } catch (e) { console.error('settings hook:', e.message); } });
}

// login security policy (AM-012 / NFR-015)
async function security() {
  return {
    maxFailedLogins: await num('security.max_failed_logins', 5),
    lockoutMinutes: await num('security.lockout_minutes', 30),
    sessionHours: await num('security.session_hours', 12),
    passwordMinLength: await num('security.password_min_length', 4)
  };
}

module.exports = { all: all, get: get, num: num, set: set, security: security, clear: clear, onSaved: onSaved };
