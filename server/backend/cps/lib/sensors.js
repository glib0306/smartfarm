// The CPS sensor register as a library: what other modules record about a sensor.
var db = require('../../core/db');

/** a calibration done on the sensor's device (server console, hardware): the dates the overdue-calibration alarm uses */
async function setCalibration(sensorId, doneOn, nextDue) {
  await db.query('UPDATE cps_sensors SET calibrated_on = ?, calibration_due = ? WHERE id = ?', [doneOn, nextDue, sensorId]);
}

module.exports = { setCalibration: setCalibration };
