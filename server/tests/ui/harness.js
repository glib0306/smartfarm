// End-to-end UI walk of the four apps in Electron (used by server/tests/ui_test.ts; SAD 19, testing):
//   electron server/tests/ui/harness.js <port> <user> <password> <apps comma-separated> <out.json>
// For each app it opens the sign-in page, types the user name and password into the form and presses "Log in", then opens
// every area of the side navigation (and the ERP module bar) by clicking its link, and in every area each tab of the
// area's top tab bar. On each page it waits until the page's API calls have finished, then records what the page shows
// (text length, whether a "Loading" is still shown), the console errors, uncaught errors and API calls that failed.
// It only reads: it presses no buttons other than links and tabs.
// Timing (SAD 16): for every page, the time from the click to the last answer of its API calls (ready_ms); at the end of
// each app, a fresh load of its home page while signed in (load_ms to the page's load event, ready_ms to its last answer).
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');

const [port, user, password, appsArg, out] = process.argv.slice(-5);
const BASE = 'http://127.0.0.1:' + port;
const APPS = { server: '/', erp: '/erp', mes: '/mes', cps: '/cps' };
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.disableHardwareAcceleration();
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ui-')));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { user, apps: [] };
process.on('unhandledRejection', (e) => { results.fatal = String(e && e.stack); fs.writeFileSync(out, JSON.stringify(results)); app.exit(2); });

app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1440, height: 900, x: -3000, y: 0, show: true, webPreferences: { backgroundThrottling: false } });
  const wc = w.webContents;
  let pending = new Set();
  let lastActivity = Date.now();
  let lastAnswer = 0; // when the last API answer arrived
  let api = [];
  let consoleErrors = [];
  const ses = wc.session;
  ses.webRequest.onBeforeRequest((d, cb) => { if (/\/api\//.test(d.url)) { pending.add(d.id); lastActivity = Date.now(); } cb({}); });
  ses.webRequest.onCompleted((d) => {
    if (!pending.delete(d.id) && !/\/api\//.test(d.url)) return;
    lastActivity = lastAnswer = Date.now();
    api.push({ url: d.url.replace(BASE, ''), method: d.method, status: d.statusCode });
  });
  ses.webRequest.onErrorOccurred((d) => {
    if (!pending.delete(d.id)) return;
    lastActivity = lastAnswer = Date.now();
    if (d.error !== 'net::ERR_ABORTED') api.push({ url: d.url.replace(BASE, ''), method: d.method, status: 0, error: d.error });
  });
  wc.on('console-message', (_e, level, message, line, source) => { if (level >= 3) consoleErrors.push({ message: String(message).slice(0, 2000), source: String(source || '').replace(BASE, '') + ':' + line }); });
  const js = (s) => wc.executeJavaScript(s);
  async function settle(max) {
    const t0 = Date.now();
    await wait(300);
    while (Date.now() - t0 < (max || 15000)) {
      if (pending.size === 0 && Date.now() - lastActivity > 700) break;
      await wait(100);
    }
  }
  async function snapshot(label, t0) {
    await settle();
    const ready = t0 ? Math.max(lastAnswer, t0) - t0 : null;
    const page = await js(`(function () {
      var main = document.querySelector('.erp-page') || document.querySelector('main') || document.body;
      var text = main ? main.innerText : '';
      var h = document.querySelector('.erp-hero h1, .erp-hero h2, .page-title, h1');
      return { path: location.pathname + location.search, text: text.length, heading: h ? h.innerText.trim().slice(0, 80) : '',
        loading: /Loading|Connecting to the SmartFarm server/.test(text) && text.length < 200, sample: text.replace(/\\s+/g, ' ').slice(0, 160) };
    })()`);
    const rec = Object.assign({ label }, page, { ready_ms: ready, api: api.slice(), console: consoleErrors.slice() });
    api = []; consoleErrors = [];
    return rec;
  }
  async function signIn(appKey) {
    await w.loadURL(BASE + APPS[appKey]);
    await js('localStorage.clear(); 1');
    await w.loadURL(BASE + APPS[appKey]);
    await settle(8000);
    const hasForm = await js("!!document.querySelector('form input[type=password]')");
    if (!hasForm) return { ok: false, why: 'no sign-in form' };
    await js("document.querySelector('form input[type=text]').focus(); 1");
    wc.insertText(user);
    await js("document.querySelector('form input[type=password]').focus(); 1");
    wc.insertText(password);
    await js("Array.from(document.querySelectorAll('form button')).find(function (b) { return /Log in/.test(b.textContent); }).click(); 1");
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      await wait(200);
      if (await js("!document.querySelector('form input[type=password]')")) return { ok: true };
    }
    return { ok: false, why: 'still on the sign-in page: ' + (await js("(document.querySelector('.error-text') || {}).innerText || ''")) };
  }
  // links of the app in the side navigation and the module bar
  const LINKS = `Array.from(document.querySelectorAll('nav.erp-nav a[href], nav.erp-modbar a[href]')).map(function (a) { return a.getAttribute('href'); })`;
  async function click(href) {
    return js(`(function () { var a = Array.from(document.querySelectorAll('nav.erp-nav a[href], nav.erp-modbar a[href]')).find(function (x) { return x.getAttribute('href') === ${JSON.stringify(href)}; });
      if (!a) { history.pushState({}, '', ${JSON.stringify(href)}); dispatchEvent(new PopStateEvent('popstate')); return 'pushed'; } a.click(); return 'clicked'; })()`);
  }

  for (const appKey of appsArg.split(',')) {
    const a = { app: appKey, pages: [] };
    results.apps.push(a);
    api = []; consoleErrors = [];
    a.signIn = await signIn(appKey);
    a.signIn.api = api.filter((x) => x.status >= 400 || x.status === 0);
    a.signIn.console = consoleErrors.slice();
    api = []; consoleErrors = [];
    if (!a.signIn.ok) continue;
    // uncaught errors with their stack (the console message has only the first line)
    await js("window.addEventListener('error', function (e) { if (e.error && e.error.stack) console.error('stack: ' + e.error.stack.split(String.fromCharCode(10)).slice(0, 14).join(' | ')); }); 1");
    const home = await snapshot('home');
    a.pages.push(home);
    const seen = new Set();
    const queue = (await js(LINKS)).filter((h) => h);
    while (queue.length) {
      const href = queue.shift();
      if (seen.has(href)) continue;
      seen.add(href);
      api = []; consoleErrors = [];
      const tClick = Date.now();
      await click(href);
      const page = await snapshot('area ' + href, tClick);
      a.pages.push(page);
      (await js(LINKS)).forEach((h) => { if (h && !seen.has(h) && queue.indexOf(h) < 0) queue.push(h); });
      // the tabs of the area's top tab bar
      const tabs = await js("Array.from((document.querySelector('.erp-page .tabs') || document.createElement('div')).querySelectorAll('[role=tab]')).map(function (t) { return t.innerText.trim(); })");
      for (let i = 1; i < tabs.length; i++) {
        api = []; consoleErrors = [];
        const tTab = Date.now();
        await js(`(function () { var t = document.querySelector('.erp-page .tabs').querySelectorAll('[role=tab]')[${i}]; if (t) t.click(); return 1; })()`);
        a.pages.push(await snapshot('tab ' + href + ' > ' + tabs[i], tTab));
      }
    }
    // a fresh load of the home page (dashboard), signed in: HTML, scripts and its data
    api = []; consoleErrors = [];
    const tLoad = Date.now();
    await w.loadURL(BASE + APPS[appKey]);
    const loaded = Date.now() - tLoad;
    a.reload = Object.assign(await snapshot('reload home', tLoad), { load_ms: loaded });
  }
  fs.writeFileSync(out, JSON.stringify(results));
  app.quit();
});
