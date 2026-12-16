// Runs a TypeScript test on Node 12 without a build step: node server/tests/ts-run.js server/tests/<name>.ts [args]
// .ts files are transpiled in memory with the project's TypeScript compiler (types are checked separately by
// `npm run typecheck`, which covers frontend/ and tests/).
var path = require('path');
var fs = require('fs');
var ts = require('typescript');

require.extensions['.ts'] = function (module, filename) {
  var out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, esModuleInterop: true, sourceMap: false }
  });
  module._compile(out.outputText, filename);
};

var file = process.argv[2];
if (!file) { console.error('usage: node server/tests/ts-run.js <file.ts> [args]'); process.exit(2); }
process.argv.splice(1, 1); // the test sees: node <file.ts> [args], like a plain script
require(path.resolve(file));
