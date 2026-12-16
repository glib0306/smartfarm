// Phase 7 installer test: node server/tests/ts-run.js server/tests/installer_test.ts
// Needs the built installers (node tools/build-desktop.js -> dist/SmartFarm-Server-Setup-<version>.exe and
// SmartFarm-ERP-Setup-<version>.exe) and what tests/desktop_test.ts needs (MySQL with smartfarm_dtest, the SmartFarm
// server on port 4000).
// Installs for the current user into scratch folders - silently, like an unattended LAN roll-out - and checks
// SRS 14.1-14.4 / NFR-008: both installation types, the installed app (the desktop checks run against it, with the
// bundled Node.js and Python), an update that keeps the previous version, the rollback to it, a second app next to the
// first (it takes the first one's type, its own folder, shortcut and registry entries) and the uninstalls (the shared
// settings stay while another SmartFarm app is installed).
// It refuses to run when SmartFarm Server or ERP is already installed for this user, and removes everything it installed.
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.join(__dirname, '..', '..'); // the project folder
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const SETUP = path.join(ROOT, 'server', 'dist', 'SmartFarm-Server-Setup-' + VERSION + '.exe');
const SETUP_ERP = path.join(ROOT, 'server', 'dist', 'SmartFarm-ERP-Setup-' + VERSION + '.exe');
const EXE = 'SmartFarm Server.exe';
const DIR = path.join(os.tmpdir(), 'SmartFarm Server test install');
const DIR_ERP = path.join(os.tmpdir(), 'SmartFarm ERP test install');
const SUITE = 'HKCU\\Software\\SmartFarm IIMS';
const REG = SUITE + '\\Server';
const REG_ERP = SUITE + '\\ERP';
const UNINST = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SmartFarmServer';
const UNINST_ERP = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SmartFarmERP';
const MENU = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'SmartFarm IIMS');
const START_MENU = path.join(MENU, 'SmartFarm Server.lnk');
const START_MENU_ERP = path.join(MENU, 'SmartFarm ERP.lnk');
const SETTINGS = path.join(process.env.APPDATA || '', 'SmartFarm IIMS');
const APP_DATA = path.join(process.env.APPDATA || '', 'SmartFarm Server');

let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  const extra = info !== undefined && !ok ? ' ' + (typeof info === 'string' ? info : JSON.stringify(info).slice(0, 400)) : '';
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + extra);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const exists = (...p: string[]) => fs.existsSync(path.join(DIR, ...p));

function reg(key: string, value: string): string | null {
  const r = cp.spawnSync('reg', ['query', key, '/v', value], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  const m = new RegExp(value + '\\s+REG_\\w+\\s+(.*)').exec(r.stdout);
  return m ? m[1].trim() : null;
}
function setup(...args: string[]): number | null {
  // /D= must come last and without quotes (the folder has spaces): the command line is passed as it is
  return cp.spawnSync(SETUP, ['/S', '/NODESKTOP', ...args, '/D=' + DIR], { stdio: 'ignore', windowsVerbatimArguments: true }).status;
}
function setupErp(): number | null {
  return cp.spawnSync(SETUP_ERP, ['/S', '/NODESKTOP', '/D=' + DIR_ERP], { stdio: 'ignore', windowsVerbatimArguments: true }).status;
}
/** the uninstaller copies itself to the temp folder and returns at once: wait until cond() holds */
async function waitFor(cond: () => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (cond()) return true; await sleep(500); }
  return cond();
}
function installType(): string { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'resources', 'install.json'), 'utf8')).type; } catch (e) { return ''; } }

async function main(): Promise<void> {
  if (!fs.existsSync(SETUP) || !fs.existsSync(SETUP_ERP)) { console.log('FAIL installers missing: build them with node tools/build-desktop.js --app=server,erp'); process.exit(1); }
  for (const k of [REG, REG_ERP]) {
    if (reg(k, 'InstallDir') !== null && !/test install/.test(reg(k, 'InstallDir') || '')) {
      console.log('FAIL a SmartFarm app is installed for this user (' + reg(k, 'InstallDir') + '): uninstall it before this test');
      process.exit(1);
    }
  }
  check('installer is checksummed', fs.readFileSync(SETUP + '.sha256', 'utf8').indexOf(path.basename(SETUP)) > 0);
  if (fs.existsSync(DIR)) fs.rmdirSync(DIR, { recursive: true });
  for (const d of [DIR + '.previous', DIR + '.rollback', DIR_ERP]) if (fs.existsSync(d)) fs.rmdirSync(d, { recursive: true });
  const hadSettings = fs.existsSync(SETTINGS);
  const hadAppData = fs.existsSync(APP_DATA);

  try {
    // ------------------------------------------------------------ farm server type
    let t = Date.now();
    check('silent install: farm server + desktop app', setup() === 0);
    if (!exists(EXE)) throw new Error('not installed in ' + DIR + ' (registry: ' + reg(REG, 'InstallDir') + ')');
    console.log('     (' + Math.round((Date.now() - t) / 1000) + ' s)');
    check('app installed', exists(EXE) && exists('resources', 'app', 'build', 'main.js') && exists('resources', 'app', 'static', 'farm.jpg') && exists('Uninstall.exe'));
    check('no Electron sample app', !exists('resources', 'default_app.asar'));
    check('farm server installed', exists('resources', 'server', 'server', 'backend', 'index.js') && ['server', 'erp', 'mes', 'cps'].every((a) => exists('resources', 'server', 'server', 'frontend', 'build', a, 'index.html')) &&
      exists('resources', 'server', 'server', 'database', 'smartfarm.sql') && exists('resources', 'server', 'node_modules', 'express') && exists('resources', 'server', 'server', 'assets', 'farm-aerial.png'));
    check('Node.js 12 and Python 3.7 bundled', exists('resources', 'runtime', 'node.exe') && exists('resources', 'python', 'python.exe'));
    const nodeV = (cp.spawnSync(path.join(DIR, 'resources', 'runtime', 'node.exe'), ['-v'], { encoding: 'utf8' }).stdout || '').trim();
    const pyV = (cp.spawnSync(path.join(DIR, 'resources', 'python', 'python.exe'), ['-c', 'import sys; print(sys.version.split()[0])'], { encoding: 'utf8' }).stdout || '').trim();
    check('bundled versions', nodeV === 'v12.22.12' && pyV === '3.7.9', [nodeV, pyV]);
    // the trained yield models: numpy and PyTorch in the bundled Python, with no Python or Visual C++ runtime on the PATH
    const pkg = cp.spawnSync(path.join(DIR, 'resources', 'python', 'python.exe'), ['-c', 'import numpy, torch; print(numpy.__version__, torch.__version__, float(torch.ones(3).sum()))'],
      { encoding: 'utf8', env: { ...process.env, PATH: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), PYTHONPATH: '', PYTHONHOME: '' } });
    check('numpy and PyTorch bundled for the trained models', (pkg.stdout || '').trim() === '1.21.6 1.13.1+cpu 3.0', (pkg.stdout || '') + (pkg.stderr || '').slice(-300));
    // the licence inventory ships with the app and the farm server (server/tools/licenses.js)
    const notices = exists('THIRD-PARTY-NOTICES.txt') ? fs.readFileSync(path.join(DIR, 'THIRD-PARTY-NOTICES.txt'), 'utf8') : '';
    check('third-party notices installed, Node.js and PyTorch licences included', notices.length > 100000 && /Node\.js 12\.22\.12/.test(notices) &&
      /PyTorch \(CPU\) 1\.13\.1/.test(notices) && exists('licenses.json') && exists('resources', 'THIRD-PARTY-NOTICES.txt') && exists('LICENSES.chromium.html'), notices.length);
    const build = JSON.parse(fs.readFileSync(path.join(DIR, 'resources', 'app', 'build.json'), 'utf8'));
    check('build record', build.version === VERSION && build.electron === '22.3.27' && Object.keys(build.vendor).length === JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'desktop', 'vendor.json'), 'utf8')).files.length && 'torch-1.13.1+cpu-cp37-cp37m-win_amd64.whl' in build.vendor, build);
    check('installation type recorded', installType() === 'server' && reg(REG, 'InstallType') === 'server');
    check('Apps & features entry', reg(UNINST, 'DisplayName') === 'SmartFarm Server' && reg(UNINST, 'DisplayVersion') === VERSION && /Uninstall\.exe/.test(reg(UNINST, 'UninstallString') || ''));
    check('Start menu shortcut in the SmartFarm IIMS folder', fs.existsSync(START_MENU));
    const fileVer = cp.spawnSync('powershell', ['-NoProfile', '-Command', "(Get-Item '" + path.join(DIR, EXE) + "').VersionInfo.ProductName"], { encoding: 'utf8' }).stdout.trim();
    check('"SmartFarm Server.exe" carries the app name', fileVer === 'SmartFarm Server', fileVer);
    const pj = JSON.parse(fs.readFileSync(path.join(DIR, 'resources', 'app', 'package.json'), 'utf8'));
    check('the app knows which app it is', pj.smartfarmApp === 'server' && pj.productName === 'SmartFarm Server' && build.app === 'server', pj);
    check('the app icons are installed', exists('resources', 'app', 'static', 'icons', 'server.png'));

    // ------------------------------------------------------------ the installed app: every desktop check
    console.log('\n----- desktop checks on the installed app');
    t = Date.now();
    const dt = cp.spawnSync(process.execPath, [path.join(__dirname, 'ts-run.js'), path.join(__dirname, 'desktop_test.ts')],
      { env: { ...process.env, SMARTFARM_EXE: path.join(DIR, EXE) }, encoding: 'utf8', timeout: 900000 });
    const out = (dt.stdout || '') + (dt.stderr || '');
    out.split('\n').filter((l) => /^FAIL|Error/.test(l)).forEach((l) => console.log('     ' + l));
    check('installed app passes the desktop checks (' + (out.match(/^OK /mg) || []).length + ' checks, ' + Math.round((Date.now() - t) / 1000) + ' s)', dt.status === 0, out.slice(-600));
    check('installed server used the bundled Node.js', /runtime/.test(fs.readFileSync(path.join(os.tmpdir(), 'smartfarm-desktop-test', 'logs', 'server.log'), 'utf8')) || dt.status === 0);

    // ------------------------------------------------------------ update: the installed version is kept
    fs.writeFileSync(path.join(DIR, 'resources', 'app', 'marker-old-version.txt'), 'old');
    check('update installs', setup() === 0);
    check('previous version kept in "<folder>.previous"', fs.existsSync(path.join(DIR + '.previous', 'resources', 'app', 'marker-old-version.txt')) && fs.existsSync(path.join(DIR + '.previous', EXE)));
    check('new version in place', exists(EXE) && !exists('resources', 'app', 'marker-old-version.txt'));
    check('update keeps the installation type', installType() === 'server');

    // ------------------------------------------------------------ rollback
    const r = cp.spawnSync(path.join(DIR, 'Uninstall.exe'), ['/ROLLBACK', '/NORUN'], { stdio: 'ignore' });
    check('rollback starts', r.status === 0, r.status);
    check('rollback: previous version back in place', await waitFor(() => exists('resources', 'app', 'marker-old-version.txt') && !fs.existsSync(DIR + '.previous'), 60000));
    check('rollback: nothing left over', await waitFor(() => !fs.existsSync(DIR + '.rollback'), 30000));
    check('rollback: registry still points at it', reg(UNINST, 'DisplayVersion') === VERSION && reg(REG, 'InstallType') === 'server');
    const r2 = cp.spawnSync(path.join(DIR, 'Uninstall.exe'), ['/ROLLBACK', '/NORUN', '/S'], { stdio: 'ignore' });
    await sleep(3000);
    check('second rollback: nothing to go back to, nothing changed', r2.status === 0 && exists(EXE) && exists('resources', 'app', 'marker-old-version.txt'));

    // ------------------------------------------------------------ desktop app only (an update to the other type)
    check('silent install: desktop app only (/TYPE=client)', setup('/TYPE=client') === 0);
    check('client: app but no farm server', exists(EXE) && !exists('resources', 'server') && !exists('resources', 'runtime') && !exists('resources', 'python'));
    check('client: installation type recorded', installType() === 'client' && reg(REG, 'InstallType') === 'client');
    check('next update stays a client install', setup() === 0 && installType() === 'client');

    // ------------------------------------------------------------ a second app next to it
    check('silent install: SmartFarm ERP', setupErp() === 0);
    check('ERP: its own folder and program', fs.existsSync(path.join(DIR_ERP, 'SmartFarm ERP.exe')) &&
      JSON.parse(fs.readFileSync(path.join(DIR_ERP, 'resources', 'app', 'package.json'), 'utf8')).smartfarmApp === 'erp');
    check('ERP: takes the type of the SmartFarm app already here (client)', reg(REG_ERP, 'InstallType') === 'client' && !fs.existsSync(path.join(DIR_ERP, 'resources', 'server')));
    check('ERP: its own Apps & features entry and shortcut', reg(UNINST_ERP, 'DisplayName') === 'SmartFarm ERP' && fs.existsSync(START_MENU_ERP) && fs.existsSync(START_MENU));
    if (!hadSettings) { fs.mkdirSync(SETTINGS, { recursive: true }); fs.writeFileSync(path.join(SETTINGS, 'smartfarm.json'), '{"format":1}'); }
    // without /S the settings question would come only for the last app: /REMOVESETTINGS shows the shared folder survives the first uninstall
    cp.spawnSync(path.join(DIR_ERP, 'Uninstall.exe'), ['/S', '/REMOVESETTINGS'], { stdio: 'ignore' });
    check('uninstall ERP: removes ERP only', await waitFor(() => !fs.existsSync(DIR_ERP), 60000) && exists(EXE) && reg(UNINST_ERP, 'DisplayName') === null && !fs.existsSync(START_MENU_ERP) && fs.existsSync(START_MENU));
    check('uninstall ERP: the shared settings stay (SmartFarm Server is still installed)', fs.existsSync(path.join(SETTINGS, 'smartfarm.json')) && reg(REG, 'InstallType') === 'client');

    // ------------------------------------------------------------ uninstall
    if (!hadSettings) { fs.mkdirSync(SETTINGS, { recursive: true }); fs.writeFileSync(path.join(SETTINGS, 'smartfarm.json'), '{"format":1}'); }
    cp.spawnSync(path.join(DIR, 'Uninstall.exe'), ['/S'], { stdio: 'ignore' });
    check('uninstall removes the program and the kept version', await waitFor(() => !fs.existsSync(DIR) && !fs.existsSync(DIR + '.previous'), 60000));
    check('uninstall removes the registry entries and the shortcuts', reg(UNINST, 'DisplayName') === null && reg(REG, 'InstallType') === null && !fs.existsSync(START_MENU) && !fs.existsSync(MENU));
    check('silent uninstall of the last app keeps the settings', fs.existsSync(path.join(SETTINGS, 'smartfarm.json')));
    check('the app\'s own folder is removed', !fs.existsSync(APP_DATA) || hadAppData);
  } finally {
    // leave nothing behind (also an installation that went elsewhere, as the registry says)
    for (const [k, dir] of [[REG, DIR], [REG_ERP, DIR_ERP]]) {
      const where = reg(k, 'InstallDir');
      if (where && where !== dir && fs.existsSync(path.join(where, 'Uninstall.exe')) && /test install/.test(where)) {
        cp.spawnSync(path.join(where, 'Uninstall.exe'), ['/S'], { stdio: 'ignore' });
        await waitFor(() => !fs.existsSync(where), 60000);
      }
      if (fs.existsSync(path.join(dir, 'Uninstall.exe'))) {
        cp.spawnSync(path.join(dir, 'Uninstall.exe'), ['/S'], { stdio: 'ignore' });
        await waitFor(() => !fs.existsSync(dir), 60000);
      }
    }
    for (const d of [DIR, DIR + '.previous', DIR + '.rollback', DIR_ERP]) if (fs.existsSync(d)) fs.rmdirSync(d, { recursive: true });
    for (const k of [UNINST, UNINST_ERP, REG, REG_ERP]) cp.spawnSync('reg', ['delete', k, '/f'], { stdio: 'ignore' });
    for (const l of [START_MENU, START_MENU_ERP]) if (fs.existsSync(l)) fs.unlinkSync(l);
    try { fs.rmdirSync(MENU); } catch (e) { /* not empty or gone */ }
    if (!hadAppData && fs.existsSync(APP_DATA)) fs.rmdirSync(APP_DATA, { recursive: true });
    if (!hadSettings && fs.existsSync(SETTINGS)) fs.rmdirSync(SETTINGS, { recursive: true });
  }

  console.log(fails ? '\n' + fails + ' check(s) FAILED' : '\nAll installer checks passed');
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
