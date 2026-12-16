// Shared configuration of the SmartFarm server (ERP, MES, CPS and server back ends). Override with environment variables.
var path = require('path');
var fs = require('fs');
var crypto = require('crypto');

// the project folder (erp/, mes/, cps/, server/, node_modules/) and the server folder (backend/, frontend/, analytics/,
// assets/, database/, backups/, desktop/, installer/, tests/, tools/, vendor/)
var ROOT = path.join(__dirname, '..', '..', '..');
var SERVER = path.join(ROOT, 'server');

// The secret that signs login tokens: TOKEN_SECRET (the desktop apps set a random one per installation), else a random secret
// made at the first start and kept in server/token.secret (TOKEN_SECRET_FILE), so logins stay valid across restarts. There is
// no built-in default: a secret that is published with the code would let anyone forge a login.
function tokenSecret() {
  if (process.env.TOKEN_SECRET) return process.env.TOKEN_SECRET;
  var file = process.env.TOKEN_SECRET_FILE || path.join(SERVER, 'token.secret');
  try {
    var saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch (e) { /* not made yet */ }
  var secret = crypto.randomBytes(32).toString('hex');
  try { fs.writeFileSync(file, secret + '\n', { mode: 384 }); } catch (e) {
    console.warn('The token secret could not be saved in ' + file + ' (' + e.message + '): sign-ins end when the server restarts');
  }
  return secret;
}

module.exports = {
  root: ROOT,
  serverDir: SERVER,
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '', // XAMPP default: root without password
    database: process.env.DB_NAME || 'smartfarm'
  },
  python: process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
  analyticsDir: path.join(SERVER, 'analytics'),
  tokenSecret: tokenSecret(),
  tokenHours: 12,
  // PBKDF2-SHA256 rounds of new password hashes; older hashes are upgraded at the next login
  passwordIterations: Number(process.env.PASSWORD_ITERATIONS) || 600000,
  // farm map = the bird's-eye photo; map units are photo pixels (see database/farm_layout.py)
  map: { image: '/images/farm-aerial.jpg?v=20261214', width: 1658, height: 949, metersPerUnit: 2 },
  // one server for ERP, MES and CPS (REST under /api, WebSocket at /ws); MES_PORT is still accepted
  port: parseInt(process.env.APP_PORT || process.env.MES_PORT || '4000', 10),
  // HTTPS on the farm LAN (opt-in): HTTPS_PFX = the certificate with its key (server/tools/make-cert.js makes one); its passphrase
  // from HTTPS_PASSPHRASE or the file <pfx>.pass. Without HTTPS_PFX the server speaks plain HTTP, as the desktop apps expect today.
  tls: process.env.HTTPS_PFX ? { pfx: process.env.HTTPS_PFX, passphrase: process.env.HTTPS_PASSPHRASE || null } : null,
  // APP_HOST=127.0.0.1 serves this computer only; empty = every network interface (farm LAN)
  host: process.env.APP_HOST || undefined,
  // default backup folder (the desktop app sets it to Documents\SmartFarm Backups: outside the program folder)
  backupDir: process.env.BACKUP_DIR || path.join(SERVER, 'backups'),
  security: { maxFailedLogins: 5, lockoutMinutes: 30 }
};
