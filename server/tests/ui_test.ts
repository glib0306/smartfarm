// End-to-end UI test of the four apps (SAD 19): signs in through the sign-in form and opens every area and every top tab
// of ERP, MES, CPS and the server console in Electron (server/tests/ui/harness.js), as the administrator and as users with
// fewer permissions. Needs the running server and the built apps (node server/frontend/run.js build):
// node server/tests/ts-run.js server/tests/ui_test.ts [port]
// A page fails when it shows (almost) nothing or stays on "Loading", when the browser logs an error (uncaught errors,
// invalid SVG such as NaN coordinates, React errors), or when one of its API calls fails: no answer, 5xx, 401, or 403 (a
// page the user may open must not ask for what the user may not see). Other 4xx answers are allowed only where listed below.
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const PORT = String(process.argv[2] || process.env.APP_PORT || 4000);
const ROOT = path.join(__dirname, '..', '..');
const EXE = process.env.SMARTFARM_EXE || path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
// browser messages that are not errors of the app
const IGNORE_CONSOLE = [/ResizeObserver loop/];
// API answers that are part of a page's normal state (the page shows the reason)
const ALLOWED_API: Array<{ url: RegExp; status: number; why: string }> = [];

interface Api { url: string; method: string; status: number; error?: string }
interface Page { label: string; path: string; ready_ms: number | null; load_ms?: number; text: number; heading: string; loading: boolean; sample: string; api: Api[]; console: { message: string; source: string }[] }
interface AppRun { app: string; signIn: { ok: boolean; why?: string; api: Api[]; console: { message: string }[] }; pages: Page[]; reload?: Page }
// a dashboard loaded afresh in the browser (HTML, scripts and its data) must be ready within this (SAD 16)
const DASHBOARD_BUDGET_MS = 3000;
function pct(v: number[], p: number): number { const s = v.slice().sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : 0; }

let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + (info !== undefined && !ok ? ' ' + JSON.stringify(info).slice(0, 1500) : ''));
}

function walk(user: string, apps: string): { apps: AppRun[]; fatal?: string } {
  const out = path.join(os.tmpdir(), 'sf-ui-' + user + '-' + process.pid + '.json');
  const r = cp.spawnSync(EXE, [path.join(__dirname, 'ui', 'harness.js'), PORT, user, '1234', apps, out], { stdio: 'ignore', timeout: 20 * 60000 });
  if (!fs.existsSync(out)) return { apps: [], fatal: 'no result (exit ' + r.status + (r.error ? ', ' + r.error.message : '') + ')' };
  const res = JSON.parse(fs.readFileSync(out, 'utf8'));
  fs.unlinkSync(out);
  return res;
}

function problems(p: Page): string[] {
  const out: string[] = [];
  if (p.text < 60) out.push('empty page (' + p.text + ' characters)');
  if (p.loading) out.push('still loading');
  p.console.filter((c) => !IGNORE_CONSOLE.some((re) => re.test(c.message))).slice(0, 3).forEach((c) => out.push('console: ' + c.message.slice(0, 200)));
  p.api.filter((a) => a.status === 0 || a.status >= 400)
    .filter((a) => !ALLOWED_API.some((x) => x.status === a.status && x.url.test(a.url)))
    .forEach((a) => out.push('API ' + (a.status || a.error) + ' ' + a.method + ' ' + a.url));
  return out;
}

function report(user: string, run: { apps: AppRun[]; fatal?: string }, expect: string[]): void {
  console.log('-- ' + user);
  check(user + ': the walk ran', !run.fatal && run.apps.length === expect.length, run.fatal);
  for (const a of run.apps) {
    check(user + ' · ' + a.app + ': signed in through the form', a.signIn.ok, a.signIn.why);
    if (!a.signIn.ok) continue;
    const bad = a.pages.map((p) => ({ page: p.label, problems: problems(p) })).filter((x) => x.problems.length);
    const areas = a.pages.filter((p) => /^area /.test(p.label)).length;
    const tabs = a.pages.filter((p) => /^tab /.test(p.label)).length;
    check(user + ' · ' + a.app + ': ' + a.pages.length + ' pages (' + areas + ' areas, ' + tabs + ' tabs) render without errors', bad.length === 0 && areas > 0, bad.slice(0, 8));
    const fetching = a.pages.filter((p) => p.api.length > 0); // a page that fetches nothing has no data to wait for
    const times = fetching.map((p) => p.ready_ms).filter((x): x is number => typeof x === 'number');
    const slow = fetching.filter((p) => typeof p.ready_ms === 'number').sort((x, y) => (y.ready_ms as number) - (x.ready_ms as number)).slice(0, 2);
    if (times.length) console.log('     page switch, click to last answer (' + times.length + ' pages that fetch data): median ' + pct(times, 0.5) + ' ms, p90 ' + pct(times, 0.9) + ' ms, max ' + pct(times, 1) + ' ms (' +
      slow.map((p) => p.label.replace(/^(area|tab) /, '') + ' ' + p.ready_ms + ' ms').join(', ') + ')');
    const r = a.reload;
    check(user + ' · ' + a.app + ': the dashboard loaded afresh is ready within ' + DASHBOARD_BUDGET_MS + ' ms' + (r ? ' (page ' + r.load_ms + ' ms, data ' + r.ready_ms + ' ms)' : ''),
      r && !problems(r).length && typeof r.ready_ms === 'number' && r.ready_ms <= DASHBOARD_BUDGET_MS, r && { ready: r.ready_ms, load: r.load_ms, problems: problems(r) });
  }
}

function main(): void {
  if (!fs.existsSync(EXE)) { console.log('skipped: Electron is not installed'); return; }
  report('admin', walk('admin', 'server,erp,mes,cps'), ['server', 'erp', 'mes', 'cps']);
  // a team leader (MES and ERP pages of their department) and a farmer (MES only)
  report('leader7', walk('leader7', 'mes,erp'), ['mes', 'erp']);
  report('farmer7_1', walk('farmer7_1', 'mes'), ['mes']);
  console.log(fails ? fails + ' CHECK(S) FAILED' : 'ALL UI CHECKS PASSED');
  process.exit(fails ? 1 : 0);
}

main();
