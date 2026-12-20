// The formula registry over HTTP (any signed-in user): the formulas of the two engineering references with their units,
// sources and worked examples, and evaluation with the caller's own inputs. Pure calculation: no database, no actions.
//   GET  /api/formulas            list (id, source, area, title, inputs with units, output, example inputs)
//   GET  /api/formulas/selftest   recomputes every worked example (the deterministic fixtures)
//   POST /api/formulas/:id        body { inputs: {...} } -> { id, result, output }
var router = require('express').Router();
var h = require('../core/http');
var fx = require('../core/formulas');

router.get('/', function (req, res) { res.json({ count: fx.count, formulas: fx.list() }); });
router.get('/selftest', function (req, res) { var fails = fx.selfTest(); res.json({ count: fx.count, passed: fx.count - fails.length, failures: fails }); });
router.post('/:id', h.wrap(async function (req, res) {
  var out = fx.evaluate(req.params.id, (req.body || {}).inputs || {});
  if (out.error) throw h.fail(/^Unknown formula/.test(out.error) ? 404 : 400, out.error);
  res.json(out);
}));

module.exports = router;
