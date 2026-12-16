// ERP equipment management (FEM) as a library: what other modules report about a machine.
var db = require('../../core/db');

/**
 * The live position and state of machines from their telemetry (MES machinery): rows of [equipment id, x, y, status],
 * in the order received, so the last report of a machine wins.
 */
async function setLivePositions(rows) {
  for (var i = 0; i < rows.length; i++) {
    await db.query('UPDATE equipment SET x = ?, y = ?, status = ?, updated_at = NOW() WHERE id = ?', [Math.round(rows[i][1]), Math.round(rows[i][2]), rows[i][3], rows[i][0]]);
  }
}

module.exports = { setLivePositions: setLivePositions };
