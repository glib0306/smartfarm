// Small Express helpers shared by MES and CPS.
function wrap(fn) {
  return function (req, res, next) { Promise.resolve(fn(req, res, next)).catch(next); };
}

function fail(status, message, extra) {
  var e = new Error(message);
  e.status = status;
  e.extra = extra;
  return e;
}

// a refusal by a foreign key (migration 007) as an answer the user can act on, naming the table involved
function foreignKeyError(err) {
  var m = /`[^`]+`\.`([^`]+)`, CONSTRAINT `[^`]+` FOREIGN KEY \(`([^`]+)`\) REFERENCES `([^`]+)`/.exec(String(err.sqlMessage || err.message || ''));
  var what = function (t) { return String(t || 'other records').replace(/_/g, ' '); };
  if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.code === 'ER_ROW_IS_REFERENCED') {
    return fail(409, 'This record is still used by ' + what(m && m[1]) + ', so it cannot be deleted. Remove or change those first, or set it inactive.',
      { warning: true, refusal: 'in_use', table: m ? m[1] : undefined });
  }
  if (err.code === 'ER_NO_REFERENCED_ROW_2' || err.code === 'ER_NO_REFERENCED_ROW') {
    return fail(400, (m ? what(m[2]) : 'A reference') + ' points to a ' + what(m && m[3]) + ' record that does not exist.',
      { refusal: 'missing_reference', column: m ? m[2] : undefined });
  }
  return null;
}

function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  var fk = foreignKeyError(err);
  if (fk) console.warn('Refused by a foreign key: ' + req.method + ' ' + req.originalUrl + ': ' + (err.sqlMessage || err.message));
  err = fk || err;
  var status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json(Object.assign({ error: err.message || 'Server error' }, err.extra || {}));
}

module.exports = { wrap: wrap, fail: fail, errorHandler: errorHandler };
