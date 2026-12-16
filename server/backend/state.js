// Run-time state of this server process, reported by GET /api/health (used by the desktop app to tell the user
// what is wrong: database unreachable, ...).
var pkg = require('../../package.json');

module.exports = {
  version: pkg.version,
  started_at: new Date().toISOString(),
  stopping: false
};
