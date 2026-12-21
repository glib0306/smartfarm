# SmartFarm IIMS — integrated information management for a seed farm (ERP + MES + CPS)

One offline Windows system for a wheat and rice seed farm, built to SRS v1.0. It joins enterprise resource planning (ERP),
manufacturing execution (MES), cyber-physical simulation (CPS) and a server console. They share one server, one login and one
MySQL database, `smartfarm`. Every map is drawn over the bird's-eye photo of the farm (`server/assets/farm-aerial.png`).

| Layer | Technology |
|---|---|
| Frontend | One React 18 app in strict TypeScript on Material UI 5 (one MUI theme per app: ERP ocean blue, MES emerald, CPS violet, Server teal; it follows the accent, light/dark scheme and density chosen under Appearance): the ERP, MES and CPS screens in `erp/`, `mes/`, `cps/`; the shell and server console in `server/frontend/`. Recharts, Leaflet GIS maps on the photo with a three.js 3D farm model, react-leaflet machinery map, Three.js 3D crops |
| Backend | One Node 12 + Express server (`server/backend/`), port 4000: REST under `/api`, WebSocket at `/ws` |
| Analytics | Python 3.7 (`server/analytics/`), called by the server: the planning, growth and decision models use the standard library only; the trained yield models (`ml.py`) use numpy and PyTorch (CPU) |
| Local AI | Optional: Ollama with `qwen2.5:3b` on the same computer writes the CPS model-analysis notes; every number in them is checked against the data |
| Database | MySQL 5.6 / MariaDB in XAMPP: one file, `server/database/smartfarm.sql` |
| Desktop | Four Electron 22 apps (SmartFarm ERP, MES, CPS, Server; `server/desktop/`, TypeScript), each with an offline Windows installer (`server/installer/`, NSIS); on the farm server computer they share one server that runs while any of them is open |

No CDN, web font or external service is used at run time.

**Contents:** [Build status](#build-status) · [Project structure](#project-structure) · [Installation](#installation) · [Screens](#screens) ·
[Demo accounts](#demo-accounts) · [Requirement coverage](#requirement-coverage) · [Assumptions](#assumptions) · [Testing](#testing)

**Documents:** `userguide.docx` (installing and using the apps), `SAD.md` (software architecture: target, as built, gaps and roadmap), `SCIjournal.docx` (journal manuscript), `PHDthesis.docx` (thesis).

## Build status

The SRS was built in eight phases on top of the earlier MES + CPS prototype.

| Phase | Content | State |
|---|---|---|
| 1 | Shared foundation: one server and one app, photo base map, WebSocket, audit trail, login history and lockout, server console, integrated dashboard | **done** |
| 2 | ERP core: authority, land, crops, planning tree feeding the MES plan chain | **done** |
| 3 | MES production orders with the 10 statuses, daily orders, monitoring and actuals to ERP | **done** |
| 4 | Remaining ERP areas (HR, TM, WM, SFM, FEM, PO, PM, QM, FI, MR); TypeScript for new front-end code and tests | **done** |
| 5 | CPS redesign: sensors and hardware simulator, environment, crop growth intelligence, predictions and scenarios, digital twin, decision support, CPS feed to ERP/MES | **done** |
| 6 | Server console: device management, automatic control system (ACS) with control safety, backup and recovery | **done** |
| 7 | Electron desktop apps and offline Windows installers: four apps (ERP, MES, CPS, Server) sharing one farm server, farm server or LAN client, update and rollback safeguards | **done** |
| 8 | Remaining screens of the MES, CPS and server-console mock-ups: farming process, resource allocation, quality and land overviews, reports and settings, GeoJSON farm map, CPS data sources and model analysis, API statistics, security overview | **done** |

## Project structure

The project has five top-level folders. **erp/**, **mes/** and **cps/** hold the screens (front end) of each system.
**server/** holds everything else: the one back end that serves all three systems, the app shell and server console, the
database, analytics, desktop app, installer, tests and tools. **node_modules/** is the one shared package folder.
ERP, MES and CPS are **three independent apps**, and the server console is a fourth. Each has its own address, sign-in page,
menu and build, and its bundle holds only its own pages. The one server serves all four, and the API and database are shared:

| App | Address | Pages | Build |
|---|---|---|---|
| SmartFarm ERP | http://<server>:4000/erp | ERP dashboard and the 13 ERP areas (light ERP theme), decision support | `erp/app.tsx` → `server/frontend/build/erp` |
| SmartFarm MES | http://<server>:4000/mes | Production plans and orders, execution, power, quality, equipment, irrigation, land, farm map, reports | `mes/app.tsx` → `build/mes` |
| SmartFarm CPS | http://<server>:4000/cps | Sensors, environment, crop growth, prediction and simulation, digital twin, data sources, models, decision support | `cps/app.tsx` → `build/cps` |
| SmartFarm Server | http://<server>:4000/ | Integrated dashboard, farm map, server console; opens the other three apps in their own tabs | `server/frontend/src/console/app.tsx` → `build/server` |

One account works in all four. They run on the same server, so signing in to one app also signs you in to the others in the same browser.
A link from one app to a page of another app (for example from the dashboard to an MES page) loads that app.
The desktop app opens the server console.

```
smartfarm/
├─ erp/                     ERP screens: ErpShell (frame), ErpDashboard, AreaOverview, AuthorityPage, LandPage, PlanningPage;
│                           areas/ (Hr, Tm, Wm, Sfm, Fem, Po, Pm, Qm, Fi, Mr Page.tsx + types.ts)
├─ mes/                     MES screens: MesShell (frame), MesDashboard, hubs (areas with tabs), PlanPages, VarietyLayout, Weather,
│                           Fulfilment, GrowthForecast, PestMonitoring, Power, Equipment, MachineryMap, Irrigation, Diary, Orders,
│                           ProcessPage, ResourcesPage, QualityPage, LandPage, ReportsPage, SettingsPage, EditRequests
├─ cps/                     CPS screens: CpsShell (frame), CpsDashboard, CpsScreens (area overviews), hubs (areas with tabs), TwinPage,
│                           SensorsPage, EnvironmentPage, GrowthPage, SimulationPage, DecisionPage, DataSourcesPage, ModelsPage,
│                           ReportsPage, SettingsPage, CpsFeedPanel, CpsPages; cpsKit.tsx, screenKit.tsx, types.ts, screenTypes.ts
├─ server/
│  ├─ backend/              the server: ERP, MES and CPS back ends on one port (npm start)
│  │  ├─ index.js           start: HTTP + WebSocket
│  │  ├─ app.js             Express app: audit middleware, auth, mounts every API, serves frontend/build and assets/
│  │  ├─ realtime.js        WebSocket channels (erp/mes/cps events, acs.devices, system.alerts, broadcast)
│  │  ├─ state.js           version and start time (for /api/health)
│  │  ├─ erp/               routes/ am, lm, pl, hr, tm, wm, sfm, fem, po, pm, qm, fi, mr (/api/erp/<area>), summary (ERP screens);
│  │  │                     lib/ finance, planning, stock, land, accounts, equipment, erpHooks (MES completion -> stock, machines, QM);
│  │  │                     events.js (ERP subscribers to MES events)
│  │  ├─ mes/               routes/ auth, admin, plans, fulfilment, diary, orders, farm, machinery, quality, power, decision,
│  │  │                     erp, editRequests (/api/...), screens (MES screens); lib/ planService, planExec, orders, editRule, machinery, routing;
│  │  │                     events.js (MES subscriber to CPS recommendations)
│  │  ├─ cps/               router.js (/api/cps), feed.js (/api/cps-feed), routes/ (sensors, monitor, growth, predict, twin, admin, screens),
│  │  │                     lib/ (ingest, simulator, estimate, advice, predictions, scenario, jobs)
│  │  ├─ core/              shared: config, db, auth, audit, http, settings, menus, maintenance, dates, geometry,
│  │  │                     python bridge, growth/pest input builders, registers (document numbers),
│  │  │                     events (internal event bus with outbox), eventsLive (bus -> WebSocket), ownership (table owners), models
│  │  ├─ routes/            dashboard.js (integrated dashboard, /api/map), system.js (server console), serverScreens.js (console screens),
│  │  │                     hardware.js (/api/hw: devices and ACS), backup.js (/api/backup)
│  │  ├─ hardware/          devices.js (watchdog, test, restart), acs.js (control loop, safety pipeline, E-stop),
│  │  │                     drivers.js (driver per interface), modbus.js (Modbus TCP and RTU master),
│  │  │                     poller.js (Modbus readings into CPS), mqtt.js (MQTT client and broker), mqttHub.js,
│  │  │                     service.js (the hardware service process), client.js (the server's way to it),
│  │  │                     discovery.js (find Modbus and MQTT devices)
│  │  ├─ backup/index.js    backup, verification, recovery test, restore, scheduler, storage check
│  │  └─ cli/               db-setup.js (database check and import), backup-cli.js (backup / restore)
│  ├─ frontend/             the app shell shared by the four apps, and their builds
│  │  ├─ src/               index.tsx (picks the app, MUI providers), App.tsx (shell of one app), appTypes.ts, api.ts, realtime.ts, index.css; theme/muiTheme.ts; pages/ (Login, Dashboard, FarmMapPage);
│  │  │                     components/ (Shell, ui, FarmMap, CropScene, PlanView, PlanCalendar, and the shared screen kit
│  │  │                     common.tsx + kit.tsx used by every system); console/ (app.tsx: the server console app, ServerShell, its screens and pages)
│  │  ├─ run.js, cache-hook.js   create-react-app with the root packages, once per app; the hook also compiles erp/, mes/ and cps/
│  │  ├─ tsconfig.json      strict TypeScript over src and the three module folders
│  │  └─ build/             server/, erp/, mes/, cps/: the four built apps, served by the server (photos: public/images at /images)
│  ├─ database/smartfarm.sql  the database: schema and demo data, ready to import
│  ├─ analytics/            Python engine (JSON on stdin -> JSON on stdout)
│  ├─ assets/farm-aerial.png  bird's-eye photo of the farm, 1658 × 949 px (master copy)
│  ├─ desktop/              Electron app (TypeScript): src/main.ts, settings.ts, serverProcess.ts, preload.ts,
│  │                        pages/ (setup, status); static/ (pages, farm photo, icon); vendor.json (pinned binaries)
│  ├─ installer/smartfarm.nsi  Windows installer (NSIS): two types, per-user, update keeps the previous version, rollback
│  ├─ tests/                run_all.js plus unit, analytics, system, ERP, MES, CPS, hardware, backup, desktop and installer
│  │                        tests; ts-run.js runs the TypeScript tests (*.ts) on Node 12 without a build step
│  ├─ tools/                modbus-sim.js (Modbus TCP / RTU test unit), fetch-vendor.js, build-desktop.js (the desktop build),
│  │                        make-icons.js (the four app icons, run with Electron)
│  ├─ vendor/               pinned Electron, Node.js, Python, rcedit and NSIS archives (npm run installer:vendor)
│  ├─ dist/                 build output: SmartFarm-ERP|MES|CPS|Server-Setup-<version>.exe (+ .sha256), stage/
│  └─ backups/              backup sets (default backup folder when run from source)
├─ node_modules/            the one shared package folder (server, React app, Electron, tools), from the root package.json
├─ package.json             scripts: start, db:import, build, test, lint, typecheck, desktop, installer (and installer:<app>, :quick, :stage, :vendor, :test, :clean)
└─ .eslintrc.json           ESLint (react-app) for server/frontend/src, erp, mes, cps (npm run lint)
```

**Dependencies between parts.** The back ends use `server/backend/core` for everything shared and talk to each other only through a few
named links: MES order completion calls `erp/lib/erpHooks.js`, the dashboard reads `mes/lib/machinery.js`, the CPS simulator asks
`hardware/acs.js` for the greenhouse climate, and the CPS feed and ERP areas use the document registers in `core/registers.js`.
The screens in `erp/`, `mes/` and `cps/` import the shell (`server/frontend/src/api`, `components/ui`, `components/kit`,
`components/common`) by relative path, for example `../server/frontend/src/api`; the server console also uses the CPS chart kit
(`cps/cpsKit.tsx`). create-react-app 4 does not accept import aliases, so the paths are relative.

## Installation

There are two ways to install: the **Windows installers** (the desktop apps, for farm computers) or **from source** (for development).

### Windows installers

There are four desktop apps, each with its own installer in `server/dist/`:

| Installer | App | Opens |
|---|---|---|
| `SmartFarm-ERP-Setup-1.0.0.exe` | SmartFarm ERP | the ERP (`/erp/`) |
| `SmartFarm-MES-Setup-1.0.0.exe` | SmartFarm MES | the MES (`/mes/`) |
| `SmartFarm-CPS-Setup-1.0.0.exe` | SmartFarm CPS | the CPS (`/cps/`) |
| `SmartFarm-Server-Setup-1.0.0.exe` | SmartFarm Server | the server console (`/`) |

Install only the apps a computer needs. Each one installs for the current Windows user (no administrator rights) into
`%LOCALAPPDATA%\Programs\SmartFarm ERP` (`… MES`, `… CPS`, `… Server`), with a shortcut in the Start menu folder *SmartFarm IIMS*.
They need 64-bit Windows 7 SP1 or later and no internet connection. Each installer has two types:

| Type | For | What it installs |
|---|---|---|
| Farm server + desktop app | the one computer that keeps the farm database | the app, the SmartFarm server, Node.js 12.22.12, Python 3.7.9 (embedded) with numpy and PyTorch (CPU) for the trained yield models, and `smartfarm.sql` |
| Desktop app only | other computers on the farm network | the app; it connects to the farm server |

A second app on a computer takes the type of the first one by default.

**Farm server.** MySQL 5.6+ or MariaDB 10+ must already be installed (for example XAMPP); SmartFarm does not bring its own.
On first start the app asks for the database login and checks it. It reports when MySQL is not running, the login is refused, or the
database is missing, empty or not a SmartFarm database. It then offers to import `smartfarm.sql` (demo data: user `admin`, password `1234`).
Replacing an existing SmartFarm database takes a backup first. It also asks for the port (4000), whether other computers on the farm network may connect,
and the backup folder (default `Documents\SmartFarm Backups`). This is done once per computer: the four apps share these settings.

**The farm server runs while any SmartFarm app is open on the farm server computer.** The first app to open starts it; the others use the
same server. It keeps running when the app that started it closes, as long as another one is open. It stops when the last one closes:
that app asks first, because LAN computers lose their connection, sensor monitoring and the ACS stop, and no scheduled backup runs.
If the last app crashes, the server notices within a few seconds and stops by itself, gracefully.
When LAN access is on, Windows Firewall asks once whether `node.exe` may accept connections: allow it on private networks.

**Desktop app only.** The app asks for the farm server's address (for example `192.168.1.10:4000`, shown on the farm server under
*Help › About* and *Server › Status & services*) and tests it. If the server cannot be reached later, the app says so and retries every 10 seconds.

Settings are in `%APPDATA%\SmartFarm IIMS\smartfarm.json`, shared by the four apps. The database password is encrypted for the Windows user
with DPAPI, so every SmartFarm app of that user can read it. Each farm server computer gets its own login token secret. *File › Connection settings* opens the setup
again, in any of the apps, and applies to all of them. The server log is `%APPDATA%\SmartFarm IIMS\logs\server.log` (*Server › Server log* in SmartFarm Server).
Each app keeps its window position in its own folder (`%APPDATA%\SmartFarm ERP`, …).

**From the single "SmartFarm IIMS" app.** The four apps replace the single app of earlier builds. Uninstall that app first. When it asks about the
settings, answer *No*: the four apps keep the same settings folder. Its database password was encrypted with a key of that app only,
so the setup asks for the password once more (it is empty for XAMPP's `root`).

**Silent installation** (for example from a USB stick on every LAN computer): `SmartFarm-MES-Setup-1.0.0.exe /S [/TYPE=client] [/NODESKTOP] [/D=<folder>]`.
Without `/TYPE`, an update keeps the installed type. A new installation takes the type of another SmartFarm app on the computer, or else farm server.

**Updates and rollback (SRS 14.4).** Run the new installer of each app. It is an offline update package: it moves the installed version to
`<folder>.previous` (close that app first) and installs the new one. Update all the apps of a computer to the same version. If an app finds the farm server
running in another version (started by an app that is not updated yet), it says so and offers to restart the server with its own version. On the farm server, the first start of the new version takes a
database backup (trigger `pre_update`) before the server starts. If the backup fails, the app offers to retry, start without a backup, change the settings or quit.
If something is wrong after the update:
- **Roll back** to the kept version (`Uninstall.exe /ROLLBACK`, also under *Help › Roll back*), which puts `<folder>.previous` back and opens it (one app at a time);
- when that older version starts after the newer one, it warns and offers to **restore** the backup taken before the update.

**Uninstall** each app from *Apps & features*. It removes the program, the kept previous version and the app's own folder. It never removes backups or the database.
The shared settings are offered for deletion only when the last SmartFarm app is uninstalled (`/S` keeps them, `/REMOVESETTINGS` deletes them).
If the farm server that this app started is still running for another app, uninstalling asks to close all SmartFarm apps first.

The installers and the apps are not code-signed. Windows SmartScreen may warn on first run: choose *More info › Run anyway*.
Compare the installer with its `.sha256` file when it is copied between computers.

### Building the installer

The scripts in the root `package.json`:

| Script | What it does |
|---|---|
| `npm run installer:vendor` | collects the pinned binaries into `server/vendor/` (copies from local caches; add `-- --online` to download, `-- --from <folder>` to copy) |
| `npm run installer` | builds the front end, the desktop app, `server/dist/stage` and the four installers in `server/dist/` |
| `npm run installer:erp` | only `SmartFarm-ERP-Setup-<version>.exe` (likewise `installer:mes`, `installer:cps`, `installer:server`) |
| `npm run installer:quick` | the four installers without rebuilding the front end (use after `npm run build`) |
| `npm run installer:stage` | only `server/dist/stage` (the unpacked apps and farm server), no installer |
| `npm run installer:test` | the installer test (below): silent install, update, rollback and uninstall of the built installer |
| `npm run installer:clean` | removes `server/dist` (the stage and the installers) |

```
npm install                          # once, with network or a copied node_modules
npm run installer:vendor             # once per computer, or copy server/vendor/ from another one
npm run installer                    # all four installers in server/dist/
npm run installer -- --app=mes,cps   # only these apps (the options of server/tools/build-desktop.js pass through after --)
```

`npm run desktop:build` and `npm run desktop:vendor` remain as older names of `installer` and `installer:vendor`. A build takes several minutes and
replaces what is in `server/dist/`.

`server/desktop/vendor.json` pins each binary by SHA-256: Electron 22.3.27 (the last release for Windows 7), Node.js 12.22.12, the Python 3.7.9 embeddable package,
rcedit 1.1.1, NSIS 3.04, and the Python wheels numpy 1.21.6, PyTorch 1.13.1+cpu and typing_extensions 4.7.1. The wheels are unpacked into the embeddable Python's `Lib\site-packages` (added to `python37._pth`) without what PyTorch needs only for building extensions (link libraries, headers, test programs). PyTorch's C++ runtime DLLs (`msvcp140.dll`, `vcruntime140_1.dll`) are copied from the build computer's System32 next to its DLLs, so the farm server computer needs no Visual C++ redistributable. The build uses only `server/vendor/` and the project, so once `server/vendor/` is filled (or copied from another computer) it runs offline.
It copies the server with only the packages it needs (express, cors, mysql, ws and their dependencies) and checks that the copied server loads with the bundled
Node.js, the analytics with the bundled Python, and that numpy and PyTorch load and train a network with it. The version comes from the root `package.json`.

One desktop source (`server/desktop`) makes all four apps: the build writes `"smartfarmApp": "erp"` (`mes`, `cps`, `server`) into each app's `package.json`
and gives each executable its name and icon (`server/desktop/static/icons/`, drawn by `server/tools/make-icons.js` in each app's accent colour).
Every installer carries the farm server, so any of them can set up the farm server computer.

To run a desktop app from source: `npm run desktop` (SmartFarm Server), or `SMARTFARM_APP=mes npm run desktop` for another one. It uses the project's server
with `node` and `python` from the PATH. `SMARTFARM_HOME` sets another settings folder.

### From source

1. **Database.** Start MySQL in the XAMPP control panel, then run `npm run db:import` (after step 2).
   You can also import `server/database/smartfarm.sql` with phpMyAdmin. Both drop and recreate the `smartfarm` database.
2. **Node packages.** Use Node 12 and npm 6. Everything shares one `node_modules` folder in the project root. One `npm install` in the root installs it.
   The first install needs a network connection, or a copy of the root `node_modules` from another machine.
   Do not run `npm install` in `server/frontend` or `server/desktop`: their `package.json` files list no packages, and Node finds the root
   `node_modules` from every folder of the project (`erp/`, `mes/`, `cps/`, `server/`).
   The front end runs on React 18.2. `src/index.tsx` still mounts it with `ReactDOM.render`, so React 18 runs in React 17 mode and the browser
   console shows a warning about it. npm 6 also warns that `react-leaflet` 3.1 lists React 17 as its peer; the warning does not stop the install.
   ```
   npm install
   npm run build
   ```
3. **Python.** Install Python 3.7 or newer and make sure `python` is on the PATH. Otherwise set the `PYTHON` variable to the full path of `python.exe`.
4. **Start.** Run `npm start`, then open http://localhost:4000/erp, /mes or /cps, or http://localhost:4000 for the server console. Other PCs on the LAN use the address shown under
   **Server › Status & services**.

Configuration is read from environment variables, with defaults in `server/backend/core/config.js`:
`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `PYTHON`, `APP_PORT` (default 4000), `TOKEN_SECRET`, `BACKUP_DIR`.
Without `TOKEN_SECRET` the server makes a random login token secret at its first start and keeps it in `server/token.secret`
(`TOKEN_SECRET_FILE`); there is no built-in secret.

`npm run build` builds the four apps (about 4 minutes); `node server/frontend/run.js build erp` rebuilds one. A build has no source maps (set
`GENERATE_SOURCEMAP=true` for one to debug), which keeps `server/frontend/build` and the installers about 35 MB smaller and the source off the farm network.

For development, run `npm run dev:frontend` (the server console) or `node server/frontend/run.js start erp|mes|cps`. `server/frontend/run.js` starts create-react-app with the root packages and keeps its caches in the root
`node_modules/.cache`; before a build it empties a cache over its limit (terser 400 MB, babel 300 MB), which then refills with what is still needed. ESLint runs separately with `npm run lint`, and `npm run typecheck` checks the TypeScript. The dev server proxies `/api` to port 4000,
and the app connects to the WebSocket on port 4000 directly.

### The database

`server/database/smartfarm.sql` is the baseline: the full schema and the demo data. Its sections `001_system_foundation` to
`006_hardware_backup` are recorded with their checksums in `sys_schema_migrations` when it is imported.

**Generated demonstration data.** The last block of `smartfarm.sql`, between the markers *virtual demonstration data* and *end of
virtual demonstration data*, is not hand-written: `server/tools/demo-data.js` generates it so that every table of the demonstration
has data (about 6,600 rows in 39 tables: HR histories, family, insurance and photos, draught animals and inspections, ERP registers,
stored plan resource lines, order materials, edit requests, ACS command and event history, device communication, sign-ins, the
audit trail, closed recommendations, simulations, AI notes and backup history). It imports the hand-written part into the scratch
database `smartfarm_gen`, runs the generators in `server/tools/demo-data/*.js` with one seeded random generator (the same input
gives the same file), inserts every row so the database checks it, and writes the block:

```
node server/tools/demo-data.js            # generate into smartfarm_gen only and report the rows per table
node server/tools/demo-data.js --write    # ... and replace the block in smartfarm.sql; then npm run db:import
```

The generators read the hand-written data and follow the application's own rules (numbering, statuses, approval states, the
planning code for the stored resource lines); generated alarms are acknowledged and backup history is removed sets only, so the
bell and the backup console start clean. `model_params` is not invented: `demo-data/model_params.json` holds the runs the application
itself trained on this data (yield models, BP network, growth model), stored byte for byte. The migrations (007 onwards, including the foreign keys of 007) apply on top of the generated data.

**Schema changes after the baseline** are migrations: `server/database/migrations/NNN_name.sql`, version 007 onwards. The server
applies the ones not yet recorded at start, in order, and records each with its SHA-256 (`server/backend/core/migrations.js`):
- an applied migration must not be edited (a changed checksum stops the start): put the change in a new migration;
- a migration below the database's version that was never applied stops the start;
- a migration with the line `-- smartfarm: backup` gets a database backup first (for destructive changes);
- a failing statement stops the start and is reported with the statement; MySQL cannot roll back DDL, so write statements
  that are safe to repeat.

A change that must look at the data first is a `NNN_name.js` file exporting `up(q, log)`, run on one connection; it must be safe
to run again (`// smartfarm: backup` marks it for a backup).

**Foreign keys (migration 007).** `007_foreign_keys.js` adds 231 foreign keys in 113 tables, one for every reference column with an
unambiguous target. Columns that point to different tables row by row (`ref_id`, `source_id`, `record_id`, `document_id`) and person
columns that may hold a user or an employee are left out. It checks each link first and changes no data: a link already there is
kept, and a link with a different column type or with rows pointing to nothing (orphans) is left out and listed in the server log.
Deleting a record that is still used is refused (409, naming the table that uses it). Two optional links are set to empty instead:
a saved CPS simulation when its plan is rebuilt, and a technical measure when its pest record is deleted. Writing a reference to a
record that does not exist is refused (400). Each refusal is logged as `Refused by a foreign key`.

`node server/backend/cli/db-setup.js status` lists the applied and pending migrations; `... migrate` applies them without
starting the server. The installers ship the migrations with the farm server, so an update migrates the farm's database at its
first start, after the backup the update takes. Demo data that is not a schema change is still edited in `smartfarm.sql`. New tables use the SRS prefixes (`am_`, `pl_`, `lm_`, `mes_`, `cps_`, `sys_`, `audit_`, …); prototype tables
keep their names until their area is rebuilt.

### The farm map

All coordinates are pixels of the bird's-eye photo: x from 0 to 1658 to the right, y from 0 to 949 downwards, about 2 m per pixel.
Fields are stored with a traced outline (`fields.boundary`, "x,y;x,y;…", corners TL, TR, BR, BL), plus `block_code`, `grid_row` and
`grid_col`. Parcels, buildings, settlements, the orchard, greenhouses, pasture and the pond are in `lm_map_features`. The same coordinates
are used by roads, canals, pumps, sensors, power stations, equipment and machine telemetry. `/api/map` returns the photo, the features and
every field outline. Areas are estimated from the photo with a perspective correction, so they are approximate.

**GIS map** (`components/FarmMap.js`, used by every map screen): Leaflet with `CRS.Simple` over the photo, the outlines drawn as SVG in
photo pixels. Zoom buttons, fit, a layers menu (base map: photo, muted photo or dark plan; land features and field labels on or off;
kept in `sf.map.base`), a scale bar, the pointer position in metres, and a legend. The map fills its frame (no letterboxing); in a panel shown full screen or given its own height it
fills the panel, and the 3D view re-frames the farm to the new shape until the user moves the camera.

**3D view** (the *3D* button; `components/FarmMap3D.tsx`, three.js): a model of the farm built from the photo, not a flat picture. The
terrain rises into low hills under the woods and dips at the pond; the woods and the orchard are individual trees coloured from the photo
(lobed and round broadleaves and layered conifers, shaded darker underneath, on leaning trunks); the houses of the settlements have plastered
walls with windows, doors and a plinth (two storeys for the larger ones), tiled red or slate roofs along the long side, chimneys and, on
some, solar panels; in the dark scheme the light turns to dusk and their windows glow; the buildings are modelled on their outlines and the photo:
the greenhouse (three glass bays on a glazing frame with solar strips on the roofs, crops inside, an entrance hall with a screen, water
tanks), the seed processing hall (loading doors, a glazed clerestory with solar panels, an office wing), the office and laboratory (three
storeys of glazing, rooftop units, an entrance canopy), the machinery workshop (stepped red-and-white sheds with ribbed roofs), the fuel
depot (banded tanks with ladders, a catwalk and pipework), the livestock barns (red barns with ridge vents and the farmhouse), and the
solar array (panel tables on legs, inverters); the pasture and the array are fenced. Office windows glow in the dark scheme too. Roofs found
on the photo inside these outlines are not repeated as houses. Fields sit on the terrain in their crop colours and
can be clicked as in 2D; markers of the page (pumps, sensors, machines…) stand as pins. Drag to orbit, wheel to zoom, ⟳ turns the model
slowly. Labels that would overlap are hidden, the nearer or more important one stays.

The model data is generated, not drawn by hand: `python server/tools/farm_model.py` reads the photo and the outlines, roads and fields from
the database, finds the woods by their texture and colour, places the trees and finds the house roofs, and writes
`server/frontend/public/images/farm-model.json` (terrain grid, about 7 300 trees, about 100 houses). Run it again after changing the photo
or the outlines (Python 3 with numpy and Pillow; `MYSQL` names the mysql client if it is not the XAMPP one). `/api/map` returns its URL.

The photo and model URLs carry a version (`?v=20261214`) because images are cached for 7 days; change it when the photo changes.

## Screens

| System | Screens |
|---|---|
| Dashboard | Integrated dashboard (land, plan progress, yield estimate, machinery, people, pumps, power, sensors, alarms, quality) and the farm map / land register |
| ERP | Overview (key figures, this year's crop allocation on the photo, the 13 areas); production planning; land management; authority management; decision support |
| MES | Every MES screen of the earlier prototype (plans, weather, fulfilment, power, quality, equipment, harvest & machinery map, irrigation, diary) |
| CPS | Overview, digital twin, sensors & alarms, environment, crop growth, prediction & simulation (including the earlier plan, 3D growth, response and pest-spread simulators), decision support |
| Server | Status and services, devices, automatic control (ACS), backup & restore, database (tables grouped by SRS prefix), real-time service, audit trail, login history |

The top bar switches systems and shows only those the user may open. The bell lists recent events and receives new ones over the WebSocket.
Menu permissions (`server/backend/core/menus.js`) are granted through roles plus optional direct grants per user; see ERP authority management below.

### Security and audit (phase 1)

- Every POST, PUT, PATCH and DELETE under `/api` is written to `audit_log` with user, system (ERP / MES / CPS / SYS), path, result,
  duration and address. Passwords and tokens are removed from the stored body. The change is also published on the WebSocket.
- Passwords are stored as PBKDF2-SHA256 hashes with 600,000 rounds (`PASSWORD_ITERATIONS`) and a 16-byte salt, hashed off the main thread. An unknown user name takes as long as a wrong password. Hashes of the earlier form (10,000 rounds, as in `smartfarm.sql`) still work and are upgraded at the user's next login.
- Every login attempt is written to `am_login_history`. After 5 failures in 30 minutes the user name is locked (HTTP 423) and an alert is
  published on `system.alerts`.
- Device data (sensor ingest, machine telemetry) is not audited. It is published on `acs.devices`.

### ERP core (phase 2)

**Authority management** (`/erp/am`, permission `erp_am`, SRS AM-001 … AM-012)
- Organisations: a tree of at most three levels (farm, division or department, work team) with code, type, head, status and members. Cycles, a second top level and deleting a unit that is still in use are refused.
- Users have an authority level (`admin` / `manager` / `operator` / `farmer`, used by the MES approval rules) and roles.
  - Their permissions are the union of the permissions of their active roles and their direct grants.
  - Deactivating an account needs a reason. A deactivated account cannot log in, and its existing tokens stop working at once.
  - The last administrator and one's own account cannot be deactivated.
- Nine built-in roles. They can be deactivated but not deleted, and their codes are fixed. Roles can be edited in a form or in the permission matrix.
- Activity: a user's changes from the audit trail and the user's login history.
- Security settings: the lockout threshold and duration, session length and minimum password length (`sys_settings`). They take effect immediately.

**Land management** (`/erp/land`, permission `erp_lm`, SRS LM-001 … LM-015). Everything is drawn on the photo.
- Land register: 48 seed fields plus every parcel and facility. The map can be coloured by land class, allocation, grade, status, soil pH or organic matter.
- Unit card: change status, grade, land use or allocation. Each change is written to `lm_land_events` with old and new values.
- Soil tests: pH, organic matter, N/P/K, moisture, EC and texture. Sand, silt and clay must add up to 100; the texture class is derived. A field's newest test updates the `fields` record that MES uses.
- Land works (reclamation, soil improvement, agroforestry) are tracked from planned to done. The History tab shows the full change log.

**Production planning** (`/erp/planning`, permission `erp_pl` to prepare and `erp_pl_approve` to decide, SRS PL-001 … PL-046)
- Plan tree for each year: annual plans with their versions, and seasonal plans (rice: Mar–Nov; winter wheat: from September of the previous year to July).
- Crop allocation on the photo: a variety, area, planned yield and work team per field. Suitability combines land grade, the variety's pH range and the water regime; rice needs a bunded paddy.
  - The plan shows expected harvest, certified seed output, seed requirement and the comparison with the field's yield history.
  - *Optimise varieties* picks the variety with the highest seed value per field, keeping each field's crop, within a maximum share per variety.
- Production targets for other crops, vegetables, fruit, sericulture, livestock and procurement.
- Resources by month from the process norms and irrigation norms: labour, machine hours, materials, water and funding. Irrigation demand is checked against what the pumps can deliver.
- Workflow:
  - Steps: draft → submitted for approval → approved or rejected. A rejection needs a reason.
  - The submitter cannot decide on their own plan, unless they are an administrator.
  - Only a draft or a rejected plan can be changed. To change an approved plan, make a new version; when that version is approved, the old one becomes *superseded*.
  - An approval can optionally write the varieties and teams to the land register.
  - Everything is recorded in `pl_plan_history`.
- Plan review: planned against recorded yields (or the latest harvest assessment), shown on the photo, plus the progress of the MES work orders.
- Crops & varieties: crop and variety master data, including pH range, sowing rate, seed recovery and status. A variety that is still sown cannot be withdrawn.
- **Link to MES (MES-001):**
  - The MES annual schedule is built from the crop areas of the year's approved ERP annual plan (`production_plans.erp_plan_id`). Without such a plan, the MES annual page waits.
  - When a newer version is approved, MES marks its variants as outdated and offers *Rebuild variants*.
  - Ratifying the MES schedule is recorded in the ERP plan's history.

Seed data:
- Last year's plan is closed.
- This year's plan has v1 superseded by v2, which replaces late rice on weak paddies, and approved seasonal plans.
- Next year's plan is waiting for the director.
- Each field has three soil tests, and there are land works.

### MES production orders (phase 3)

**Production orders** (`/mes/orders`, permission `orders`; approving and cancelling also need `orders_approve`; SRS 4.3 – 4.7, MES-005 … MES-040)
- **Daily orders.** *Issue daily orders* turns each work team's approved 5-day plan into orders for a day: one order per operation and field. The day's share of a task is spread over the team's fields with the least coverage first. Employees come round-robin from the team; machines are of the type in the process norm, least busy first; materials come from the norm. Daily orders inherit the plan's approval, so they start as *approved*. Issuing the same day twice creates nothing.
- **Ad-hoc orders** for any operation category, including greenhouse, livestock, fruit, sericulture and collection. They can be placed on a field or on an area of the photo. They start as *draft* and need approval.
- **The 16 order items:** number, origin, date, team, category, operation, crop/variety, location, planned quantity, planned start and completion, priority, status, issuer/approver, work instructions and quality requirements. Each category has a standard quality requirement.
- **Ten statuses:** draft → pending → approved → scheduled → ready → running ⇄ paused → completed, plus delayed and cancelled.
  - The team leader (any manager in scope) creates, submits, schedules, releases and completes orders.
  - A holder of `orders_approve` in scope approves, rejects or cancels. The creator cannot approve their own order (except an administrator).
  - Assigned workers start, pause, resume and report progress.
  - Rejecting, pausing and cancelling need a reason.
  - Scheduling needs at least one employee. A machine under repair cannot be assigned or released.
  - Orders are released to the field at most one day ahead.
  - Completing with a deviation beyond `mes.deviation_pct` (10 %) needs an explanation. Worked hours, machine hours and material use default to the plan scaled by the actual quantity.
- **Automatic delay** (checked when lists load and every 5 minutes): an order not started 2 h after its planned start, or not finished by its planned end, becomes *delayed*. The previous status is kept; the order can then be started, resumed or rescheduled.
- **Roll-up.** A 5-day plan with orders takes each task's executed quantity from its orders' actual quantities. The ratified annual schedule sums the approved 5-day plans, so the fulfilment page, the annual plan and the ERP plan review show real progress. The diary keeps its daily reports and says when execution comes from orders.
- **The photo** colours each field and facility by the state of the day's most urgent order: not started, in progress, paused or delayed, completed. Clicking a field opens its order.
- **Monitoring:** field work per day (plan against actual), production by category, labour, machine hours and materials of completed orders, irrigation orders, deviations beyond tolerance, delayed orders, and on-time completion.
- **Report to ERP (MES-040):** the actual results of a period go to `erp_submissions` (`ref_type = 'actuals'`), with the annual progress by crop and operation. A `mes_actuals` entry goes into the ERP plan's history.
- Every change is pushed on the `mes.events` WebSocket channel, so open screens refresh.

Seed data: orders for the approved 5-day plans of the last two weeks.
- Past days are completed, with actuals that follow the team diaries. One of them is still delayed, one was cancelled for rain and two deviate from plan.
- Today has running, paused and ready orders; tomorrow's are scheduled.
- There are ad-hoc orders for the greenhouse, barns, orchard, seed processing and canals in every status.

### ERP areas (phase 4)

The ten remaining ERP areas of SRS 3.3 – 3.13. Every area has an overview, its working screens and a *Registers* tab. A register lists, searches, filters by period, adds, edits and deletes. Its columns, rules and messages come from the server (`GET /api/erp/<area>/meta`), so every register behaves the same way. The areas exchange their effects through one ledger each: stock moves (SFM), cash book (FI), machine logbook (FEM) and deviations (QM).

| Area | Path | Permission | What it does |
|---|---|---|---|
| HR · Labour management | `/erp/hr` | `erp_hr` | Employees and households. Attendance can be derived from the completed MES work orders. Labour use by unit, process and crop. Utilisation per person and unit. Skills (assessments set the grade), training, labour safety. Monthly remuneration by work points × grade factor plus bonus, settled only after the month has ended and posted to FI. |
| TM · Technology management | `/erp/tm` | `erp_tm` | S&T plans and research projects: progress against time used, spend against budget. Technical documents with versions (only one current per code). Research results. Implementation reviews, with trial fields compared to the farm average. |
| WM · Water management | `/erp/water` | `erp_wm` | Ponds, river intakes, wells, pumps, canals and gates on the photo. Fields coloured by irrigation state. Monthly water balance (crop requirement against pump capacity). Allocation, schedules and metered consumption, which lowers the pond reserve. Flood watch (high risk needs measures). Upkeep of water assets, booked to FI. |
| SFM · Seed & farming materials | `/erp/sfm` | `erp_sfm` | Stores on the photo. Stock by item and store, with a movement ledger of receipts, issues, transfers and adjustments (an adjustment needs a reason). Stock never goes below zero. Seed batches from breeder to certified seed, each with its full trace: lineage, field, harvest, weighbridge tickets, processing, inspections, certificate, movements and dispatches. A forward trace for a recall (*Forward trace* in the batch window, and on each supplier in *Registers*; `GET /api/erp/sfm/recall?batch_id=|supplier_id=`) lists every batch grown from it in later generations, where each grew, the stock still on hand and every customer who received some. It only reads; holding batches back or calling customers stays with the office. Processing steps book their loss. Purchase orders run draft → ordered → partial → received. Seed plan of the year. Consumption by unit, purpose and item. |
| FEM · Farm equipment | `/erp/equipment` | `erp_fem` | Machines on the photo. Utilisation from the logbook (repair downtime excluded). Preventive maintenance by engine hours or days. Work orders: open → in progress → done, with mechanic hours and spare parts issued from stock. Machine card. A failed technical inspection opens a repair order. Acquisitions are decided by HQ management (never one's own request); purchased machines enter the register and the cost goes to FI. |
| PO · Production organisation | `/erp/production` | `erp_po` | Production sectors and their units. Processes with operations, and the crop process norms. Operation calendar as a Gantt chart with labour, machine and material needs (volumes from the approved annual plan). Material supply for the next 30 – 180 days against stock and open purchase orders. Plan implementation by unit and category from the MES orders. |
| PM · Product management | `/erp/products` | `erp_pm` | Yield map on the photo: harvest against the plan target, or by variety. Harvest records with weighbridge tickets. Accepting a harvest into store makes a new seed batch (generation from the parent batch) or commercial grain; a harvest can also be rejected. Processing (input issued, output received). Dispatches for sale, state delivery, seed supply or internal use; seed leaves the farm only when certified, and sales are posted to FI. |
| QM · Quality management | `/erp/quality` | `erp_qm` | Standards with measured limits. Inspections of seed, soil, materials, machines, work, products, processing and storage are evaluated against the standard: every parameter must be measured, and any value outside its limits fails the inspection and raises a deviation. Deviations have corrective actions; a deviation that is not minor closes only when its actions are done and the root cause is recorded. Seed certificates need a passed laboratory inspection; revoking one blocks the batch and raises a critical deviation. Soil map on the photo. |
| FI · Finance | `/erp/finance` | `erp_fi` | Budgets against actuals by category and month, cash book and funding. Production cost per crop and per tonne against the plan: labour from settled remuneration or order hours, machinery from the logbook and repairs, materials from issues. Stock valuation. Year settlement, which is refused while the year is running, pay months are unsettled or the previous year is open. A settled year accepts no more postings. **Prices & unit costs** (`prices` table): labour per man-day, machine hour, seed prices, and the costs of the CPS production scenarios (nitrogen, irrigation water, weeding, pest control, base cost per crop), read by the ERP and MES plans and the CPS models (`server/backend/core/prices.js`), which have no built-in fallback. Prices can be added and changed; the rows the planning and the CPS read keep their code and cannot be deleted. |
| MR · Management review | `/erp/review` | `erp_mr` | Key figures of every area. Analyses by scope and period: production, labour, equipment, materials, water, finance, procurement, season, quality and technology. Unit performance table (CSV and print). Annual report (print). Review minutes, approved once findings and decisions are recorded. |

**Completing an MES order** (MES-040, SFM-016, FEM-013, QM-011) does three things in the same transaction:
- It issues the materials it used from stock. Seed is matched by the order's variety; a shortage is issued in part and reported.
- It writes the machine hours to the logbook and the engine hours, so maintenance by hours follows the real work.
- A *rework* or *failed* quality result opens a quality deviation.

The completion answer lists these consequences, and the screen shows them.

Seed data covers all ten areas consistently, with no negative stock and last year settled:
- 67 employees in 30 households and remuneration for every finished month
- 691 stock moves, 63 seed batches from breeder seed onwards, 48 harvests with weighbridge tickets
- 99 inspections with certificates and deviations, 188 cash book entries, about 2,600 machine hours a year

**TypeScript.** The phase 4 front end is TypeScript:
- `server/frontend/src/components/kit.tsx`, `erp/areas/*.tsx`, and `erp/areas/types.ts`, which types every area endpoint's response.
- Since then the whole front end is strict TypeScript: no JavaScript file is left in `erp/`, `mes/`, `cps/` or `server/frontend/src/`.
- `npm run typecheck` checks the front end and the tests in strict mode. The create-react-app build checks the types too.

**Material UI.** The four apps are built on Material UI 5 (`@mui/material`, Emotion). `server/frontend/src/theme/muiTheme.ts` makes the theme of each app from the mock-ups: Segoe UI at 14 px, rounded corners, flat buttons without capitals, light borders, compact tables, and the light and dark schemes. `index.tsx` sets the app's theme, and `components/ModuleShell.tsx` switches it to the accent, scheme and density the user chose. The shared parts are MUI components: `components/ui.tsx` (panels, tabs, tables, dialogs, selects, status chips, notifications, alerts), and in the screens the buttons, text fields, selects, check boxes and registers. MUI's styles load first (`StyledEngineProvider injectFirst`), so `index.css` keeps the mock-up details; its native input rules skip MUI inputs. Maps, SVG charts and the 3D scenes are unchanged.

### CPS (phase 5)

SRS chapter 5. Everything sits on the bird's-eye photo. Every number carries its data basis (SRS 12.5): a badge says *measured*, *predicted*, *simulated*, *forecast* or *planned*, and devices of the hardware simulator carry a **SIM** tag (AC-018).

| Screen | Path | What it does |
|---|---|---|
| Overview | `/cps` | Sensors online, readings and their quality, open alarms, recommendations, predicted seed production against the plan, and the current weather. The map colours each field by what needs attention. |
| Digital twin | `/cps/twin` | Leaflet map on the photo (CRS.Simple) with switchable layers: fields (coloured by crop, performance, water, risk or yield), greenhouses, canals and pumps, sensors, machines. Click any asset for its state. A 3D view of the crop is built from the latest survey. It refreshes every 30 s. |
| Sensors & alarms | `/cps/sensors` | Device status (online / late / offline from the reporting interval), reading history with quality (ok / suspect / rejected and why), alarms with acknowledge and clear, registers of sensors, metric limits and greenhouses, and the device intake and simulator switch. |
| Environment | `/cps/environment` | Weather station, micro-climate stations, soil moisture and paddy water per field, irrigation (pumps, canals, reservoir), greenhouses against their targets. Hourly charts across several sensors. |
| Crop growth | `/cps/crops` | Growth stage against the expected stage, performance against cultivar peers at the same thermal time, nutrition (diagnoses and SPAD), weeds, pest and disease risk (weather, leaf wetness, presence on the field and its neighbours), and yield per field from a factor model with its range. Growth and weed survey registers. |
| Prediction & simulation | `/cps/simulation` | Daily prediction runs (yield, leaves in 14 days, pest risk in 7 days, harvest date), reconciled with what is measured later, plus model accuracy (MAE, MAPE, share inside the range). A production-scenario builder: weather, irrigation, nitrogen, pest control and weeding, Monte-Carlo P10/P50/P90, cost and margin. The four earlier simulators are tabs here. Any result can be recorded (`SIM-yyyy-nnnn`). |
| Decision support | `/cps/decision` | Recommendations for irrigation (linear programming over the free pump capacity), nitrogen top-dressing, pest and disease control, weeding, harvest timing, frost, yield gaps, greenhouses and sensor upkeep. Each has its rationale, data basis and method. Accept, dismiss (needs a reason) or done. |

**Value of the harvest.** CPS revenues, the scenario margins, the plan simulation and the value of irrigation advice value a tonne
harvested by its variety: seed price × seed recovery (the share that becomes certified seed), as the ERP plan and the MES plans do.
A variety without these figures is reported, never priced by a guess. Before migration 009, CPS used one price per crop for every
tonne harvested, and the plan simulation fell back to 1,000 per tonne.

**Recommendations never operate equipment** (SRS 5.7). Accepting one only publishes it on the `mes.events` channel, so the people who plan the work see it. CPS has no channel to pumps, valves or machines. Recommendations are re-evaluated every 15 minutes. One whose condition has gone expires, and a dismissed one is not raised again for 3 days.

**Sensor intake.** Devices on the LAN post readings with a device key (`X-Device-Key`). A user with `cps_sensors` may post with their login token instead. There are two kinds of key:
- **A key of the device's own** (migration 008): issued in the sensor's window on *Sensors & alarms* (*Issue device key*, `POST /api/cps/sensors/:id/key`, permission `cps_sensors`). It is shown once and kept only as its SHA-256 in `cps_sensor_keys`. It posts readings for that sensor only (any other sensor: 403). Issuing a new key ends the old one, and *Revoke key* ends it.
- **The shared key** `cps.device_key` (`sf-device-2026` in the demo), for devices and gateways without a key of their own. It is accepted while the CPS setting `cps.shared_device_key` is 1. Set it to 0 once every device reports with its own key.

```
POST /api/cps/ingest            X-Device-Key: sf-device-2026
{ "sensor_no": "SM-07", "readings": [{ "metric": "soil_moisture", "value": 23.4, "measured_at": "2026-12-13 10:20:00" }] }
or { "records": [{ "sensor_no": ..., "readings": [...] }, ...] }   (at most 200 records)
```

Validation of readings:
- **Rejected**, with the reason stored beside the raw value: a metric that is not configured for the sensor, a value that is not a number, a value outside the physical range, a time stamp more than 5 minutes in the future or more than 30 days old, or an unreadable time stamp. A rejected reading raises an *invalid data* alarm.
- **Suspect**: a jump larger than the metric's allowed step within 3 hours, or a reading from a sensor in maintenance.
- **Duplicates** (same sensor, metric and time) are reported and skipped.

Threshold alarms are raised and cleared by the latest valid value. The watchdog runs every minute. It marks a sensor late after 1.5 reporting intervals and offline after `cps.offline_factor` intervals (at least 10 minutes); offline raises a communication alarm, and an overdue calibration raises a calibration alarm. The response lists each reading's quality in the order sent.

**Hardware simulator.** All 60 seeded devices are simulated:
- 1 weather station and 5 micro-climate stations
- 48 soil probes, one per field
- 2 level gauges, 2 flow meters and 2 greenhouse climate units

The simulator adds a reading per device at its interval (`cps.simulator` = 1, switchable on the Sensors page). At start it back-fills up to 36 hours. Some faults are built in:
- MS-04 is noisy.
- SM-47 drops out (offline, with a communication alarm).
- WL-02's calibration is overdue.
- Field F-28 is drying out, so it gets a threshold alarm and an irrigation recommendation.

Set `CPS_JOBS=0` to start the server without the simulator and the CPS jobs. The jobs are the daily prediction run, the advice refresh and the daily weather.

**Daily weather.** Every 30 minutes the job rebuilds the last 3 days of `weather_daily` from the weather station's valid readings: lowest, highest and mean temperature, mean humidity and the rainfall total. A day with 1 mm of rain or more is rainy; otherwise it is sunny when the daytime (06–18 h) solar mean reaches 75 % of the best day in 30, else cloudy. A day needs readings in at least 6 hours. Records from the import (source other than `CPS`) are never overwritten.

**CPS feed to ERP/MES** (SRS 12.4). `GET /api/cps-feed` is open to every signed-in user and states the basis of each block. It carries:
- growth by crop, and predicted production against the plan
- the field environment and high pest risks
- recorded simulations and open recommendations

The integrated dashboard shows it.

**Permissions:**
- `cps` opens the CPS screens.
- `cps_sensors` manages sensors, limits, alarms, manual readings and the simulator.
- `cps_survey` records growth and weed surveys.
- `cps_advice` decides on recommendations.

The new role AGRONOMIST (user `agronomist`) has all four. The technical head has `cps`, `cps_sensors` and `cps_advice`. Team leaders and division heads have `cps` and `cps_survey`.

The phase 5 front end is TypeScript: `cps/*.tsx`, with the response types in `cps/types.ts`.

Seed fix: the net weight of a harvest is now corrected to the standard moisture as `gross × (100 − moisture) / (100 − standard)`. It was inverted before.

### Server console: devices, ACS, backup (phase 6)

SRS 6.4, 6.5 and chapter 11 (with DB-010, NFR-022, NFR-026, NFR-028, AC-018, AC-021). The screens are under **Server** in the menu.

| Screen | Path | What it does |
|---|---|---|
| Devices | `/server/devices` | Every connected device on the farm photo, coloured by communication state. Device list and register: unique ID, type, group, manufacturer, model, serial number, firmware, interface and address, connection configuration (`key=value` lines), interval, location and map position, links (CPS sensor, field, greenhouse, pump, machine, warehouse, controller), status, last communication, maintenance and calibration. Device groups, the communication log (90 days) and the maintenance / calibration plan. Each device has **Test connection**, **Restart** and **Record maintenance**. |
| Automatic control (ACS) | `/server/acs` | The four controllers (greenhouses A and B, the irrigation pump station, the seed dryer) with their I/O points, mode, communication and E-stop state; programs (set point and band, hysteresis); schedules; the command history; events and alarms with acknowledge; greenhouse climate trend. **E-STOP ALL** is in the page header. |
| Backup & restore | `/server/backup` | Last backups, recovery test and failures; back up now; backup history with verification, recovery test, restore and delete; restores; schedules; folders, retention, recovery objectives (RPO / RTO targets against the schedules and measured restore times), the drives of the server and import of a backup set from external media. |

**Devices** (140 in the seed): the 60 CPS sensors, gateways, the four controllers, pumps, gates, greenhouse actuators, seed processing and storage sensors, scales, cameras, the Modbus test bench `MB-LAB` and the 40 machine terminals. The watchdog checks every device each minute: a CPS sensor or an actuator takes its state from the sensor or its controller, a device with a real driver is polled, and simulator devices report by heartbeat (`CAM-04` is set to stay offline). A device is late after 1.5 intervals and offline after 3. Every change of state is logged and published on the `acs.devices` channel. A device with communication history is retired, not deleted. Recording a calibration of a CPS sensor also updates the sensor.

**Drivers** (`server/backend/hardware/`, no extra packages). The server console lists what each interface can do under Devices > Device Management > **Drivers & MQTT** (`GET /api/hw/drivers`).
- **Modbus TCP** and **Modbus RTU** (function codes 1, 3, 4, 5, 6). Modbus RTU frames (with CRC) go through a serial-to-Ethernet gateway in transparent mode: the device address is the gateway as `host:port`, or `gateway=host:port` in its configuration, with `unit_id=` for the unit on the bus. Requests to one gateway are sent one at a time, as the RS-485 bus is half-duplex. A COM port of this computer is not opened directly: that needs a native serial-port module this offline build does not include, and the connection test says so.
- **WebSocket devices** (`hardware/wsHub.js`). A real device with interface `websocket` and a CPS sensor whose configuration names its stream, `path=/live` (on its address) or `url=ws(s)://...`, gets one connection from the hardware service, which reconnects after a loss (1 s, doubling up to 60 s) and logs it. Each message is read like an HTTP answer (`json.` lines and `time=`, or the MQTT formats) and goes through the CPS intake; at most one message a second is stored, faster ones are counted as skipped. `header.<Name>=` adds a header to the opening request, `subscribe=<text>` is sent once the connection is open, and `fingerprint=` trusts a `wss` device with its own certificate. The count of open connections is under **Drivers & MQTT**.
- **Cameras** (`hardware/camera.js`). The server reads still images, not video. With `snapshot=/path` (on the camera's host, port 80 or `snapshot_port=`) or `snapshot_url=http(s)://...` the connection test fetches one image and reports its type and size, and the device window has a **Snapshot** button that shows it (`GET /api/hw/devices/{id}/snapshot`). Simulated cameras have no image.
- **Readings from HTTP devices** (`hardware/httpDevice.js`). A real device with interface `http` and a CPS sensor whose configuration names its readings URL is read at its interval, and the values go through the CPS intake: `path=/api/values` (on its address, port 80 unless given) or `url=http(s)://...`. Map metrics with `json.<metric>=<path>[*scale][+offset]`, e.g. `json.temperature=data.t*0.1` or `json.humidity=probes[1].rh`, and the measuring time with `time=<path>`; without `json.` lines the answer must be in one of the MQTT formats. `header.<Name>=<value>` adds a request header (an API key), and `fingerprint=` trusts an HTTPS device with its own certificate. The connection test makes one read and shows what came back. Devices without `path=` or `url=` post to `/api/cps/ingest` themselves and are not polled.
- **Readings from Modbus devices.** A real device with a CPS sensor whose configuration maps metrics to registers is read at its interval, and the values go through the CPS intake like a device post (quality checks, alarms). One line per metric: `point.<metric>=<holding|input|coil>:<address>[:u16|s16|u32|s32|f32][*scale][+offset]`, e.g. `point.temperature=input:0:s16*0.1`. A device that does not answer is logged (`read_failed`) and marked late.
- **MQTT 3.1.1.** Set the broker in the same tab (admins; `PUT /api/hw/mqtt`): its address `mqtt://host:1883`, user name and password (never shown again), or switch on the **built-in broker** on a port of the server, which then accepts only that user name and password. Devices with interface `mqtt` publish JSON readings to `smartfarm/<device ID>/readings` (or their `topic=`): `{"temperature": 21.5}` or `[{"metric": ..., "value": ..., "measured_at": ...}]`; they go through the CPS intake. An ACS controller on MQTT gets commands on `smartfarm/<device ID>/cmd/<point>` and must confirm the value on `smartfarm/<device ID>/state/<point>`; no confirmation is a failed command. The built-in broker keeps no sessions across restarts; for many devices or persistent sessions use an external broker (e.g. Mosquitto).
- **MQTT over TLS.** With the farm certificate in use (`HTTPS_PFX`, see HTTPS above) switch *Built-in broker TLS* on: the broker then speaks MQTT over TLS only, usually on port 8883, and the tab shows the SHA-256 fingerprint of its certificate for the devices to trust. The server's own address becomes `mqtts://127.0.0.1:8883`; it trusts its own broker by itself. For another broker with a farm-made certificate enter its fingerprint under *Trusted broker fingerprint*; a broker with a public certificate needs nothing. Devices that cannot do TLS need the plain broker (TLS off).
- **Find devices** (same tab; `POST /api/hw/discover`): search a host range such as `10.20.1.1-60` or `10.20.1.0/24` (at most 256 addresses) for Modbus TCP devices, units 1–247 behind an RTU gateway, or MQTT publishers on `smartfarm/<id>/readings` that are not registered. Each find shows its address and what it answered; register it under **Register**. Nothing is added automatically.
- TCP, WebSocket, HTTP and camera devices get a TCP connect test. USB, serial ports on their own, PLC vendor protocols and LoRa have no driver: their tests say so, with the way to connect them where there is one.

`MB-LAB` uses the real Modbus driver against the test unit: start `node server/tools/modbus-sim.js` (port 1502; `--rtu 5` for an RTU gateway with unit 5) and press **Test connection**.

**Control safety (6.5).** Every command, whether from an operator, a program, a schedule, the E-stop or the fail-safe, goes through one pipeline on the server:
1. **Authorisation:** `acs_control` for commands, `acs_admin` for mode, reset, programs, schedules and simulator settings.
2. **Validation:** only outputs; a digital output takes 0 or 1, an analog output its range; a command that changes nothing is refused.
3. **Safety checks:** the controller must be reachable, not in emergency stop and not under local (hand) override. In automatic mode an output that a running program drives is refused. A device in maintenance or a faulted pump cannot start. Interlocks: P1 and the boosters need the reservoir above `acs.reservoir_min_m`; a booster needs P1 running; heaters and burners need their fan; CO₂ dosing is refused while the vents are open. Stopping an output first stops what depends on it.
4. **Transmission and feedback:** the command is sent and confirmed only by the device's feedback; a different feedback is *failed*, no answer within `acs.command_timeout_s` (5 s) is a *timeout*. Both raise an event and enter the device log.

Every command, including refused ones and their reason, is kept in `acs_commands` (`CMD-yyyymmdd-nnnnn`) with source, user, reason, feedback and latency.

**Emergency stop.** Anyone with `acs_control` can stop one controller or all of them. Outputs go to their safe values (the dryer's fan runs on to cool the burner), programs and schedules are held, and operator commands are refused until someone with `acs_admin` resets the stop and states why. A controller that cannot be reached is reported as such; its own fail-safe applies.

**Communication failure and fail-safe.** The control loop runs every 15 s. A controller is late after 35 s and offline after 70 s without a heartbeat. When a simulated controller goes offline its outputs take their safe values and its programs are held. Every controller is a hardware simulator (SIM tag, AC-018). Its profile can be set to *normal*, *flaky* (every third command gets no answer) or *offline*. The controller simulator can be switched off on the ACS page (`acs.simulator`), which makes all controllers go offline. The simulated greenhouse climate responds to the vents, heater, fans and mist.

**Backup and recovery (chapter 11).** Pure Node, no `mysqldump` needed. A backup set is a folder `<backup folder>/<BK-yyyy-nnnn>_<time>/`:
- `database.sql.gz`: every table from one consistent snapshot, one statement per line, with table and end markers. It can also be loaded with the `mysql` client.
- `config.json.gz`: settings, roles, permissions, user grants, schedules and the configuration files.
- `application.json.gz`: the farm photos and images.
- `manifest.json`: size and SHA-256 of each file and the rows of each table. Its own SHA-256 is kept in the database.

Kinds: database, configuration, application data or full. The default folder is `backups/` in the project; **set a second folder on another drive** (USB disk, second disk or network share) under *Storage & settings*. Each set is copied there and both copies are checked. The page warns while backups are only on the database's drive.

- **Verification** checks the checksums of both copies, the dump's markers and its row counts. The **recovery test** loads the dump into the scratch database `smartfarm_verify` and compares every table (`recovery tested`).
- **Restore** needs `restore`, a reason and the backup number typed again. For the database a safety backup is taken first; while it loads, the API answers 503 (maintenance) except the backup console and the background jobs pause; if anything fails the safety backup is loaded back. `audit_log`, `am_login_history` and the backup history keep their current rows. A configuration restore applies settings and permissions and compares the configuration files without overwriting them. An application restore writes the images back.
- **Schedules** (seeded): database daily at 22:00, full weekly on Sunday at 02:00, configuration daily at 21:30, cleanup daily at 23:30. A run missed while the server was off is made up within 6 hours. Cleanup removes backups older than `backup.retention_days` (30) but always keeps the newest `backup.keep_min` (3).
- **Import** registers a backup set copied from other media, so it can be verified and restored.
- **Recovery objectives** (migration 012). Each farm sets its own targets under *Storage & settings*: the **recovery point objective** (`backup.rpo_target_h`, hours of recent data it accepts to lose; 24 by default), the **recovery time objective** (`backup.rto_target_min`, minutes without the system; 120) and the time before a restore can start (`backup.rto_allowance_min`: server computer, MariaDB and the backup drive ready; 30). The Overview compares them with:
  - the planned recovery point: the longest gap between enabled database or full backups in the schedules (24 h with the seeded schedules);
  - the recovery point now: the age of the last database backup that did not fail its verification;
  - the estimated recovery time: the allowance plus the time the database really took to load in the latest recovery test or database restore, scaled up to the rows of the latest backup.

  A missed objective raises a system alert (and another when it is met again). `GET /api/backup/objectives`. Run a recovery test after the farm's data has grown, so the estimate stays measured.

The device watchdog, the ACS control loop, the Modbus poller and the MQTT hub run in a **hardware service process** the server starts and watches (`hardware/service.js`, reached only through `hardware/client.js`). If it stops it is started again after 2 s (doubling up to 60 s) with a system alert; meanwhile hardware commands answer 503 and the rest of the API works. It stops with the server. The server console lists it under Services with its process number and restarts. `HW_PROCESS=0` runs it inside the server process instead.

Set `HW_JOBS=0` to start without the device watchdog and the control loop (`CPS_JOBS=0` turns them off too), and `BACKUP_JOBS=0` to start without the backup scheduler.

**Permissions:**
- `hw_devices` changes devices; the device screens are open to `hw_devices`, `acs` and `system`.
- `acs` opens the ACS, `acs_control` sends commands, E-stops and acknowledges, `acs_admin` changes modes, programs, schedules and overrides and resets the E-stop.
- `backup` takes, verifies and deletes backups and sets folders; `restore` restores.

The new role ACS_OPERATOR (user `acs_operator`) has `acs`, `acs_control` and irrigation. The technical head has the four hardware keys, the security officer `backup`, the director and the agronomist `acs`. The administrator has everything.

The phase 6 front end is TypeScript: `server/frontend/src/console/DevicesPage.tsx`, `AcsPage.tsx`, `BackupPage.tsx` and `types.ts`.

### Desktop app (phase 7)

SRS 2.3, 2.4, 10.5, chapter 14 (14.1–14.4), NFR-008 and AC-002. Installation, updates and the build are described under *Installation* above.

The four apps (`SmartFarm ERP.exe`, `SmartFarm MES.exe`, `SmartFarm CPS.exe`, `SmartFarm Server.exe`, Electron 22) show the same React apps as a browser,
served by the farm server: each opens its own part. Their own pages are first-run setup and a status page for starting, stopping, errors and update questions.
Both use the farm photo as their background and the app's icon. The menu adds:
- *File:* print, save the page as PDF, connection settings;
- *View:* reload, zoom, full screen;
- *Server* (SmartFarm Server on the farm server computer): server log, restart the server (the other apps reconnect), open the backup and log folders;
- *Help:* about (versions, LAN addresses, folders), roll back, developer tools.

One copy of each app runs per Windows user; different apps run side by side.

- **Server process, shared by the apps.** On a farm server the first app to open runs `resources/server/server/backend/index.js` with the bundled `node.exe`,
  as a separate process. Database settings, port, LAN switch (`APP_HOST` is `127.0.0.1` when LAN access is off), backup folder (`BACKUP_DIR`), Python path
  and token secret are passed as environment variables, and `SMARTFARM_LEASE_DIR` (`%APPDATA%\SmartFarm IIMS\run`).
  Each open app keeps a lease file there (`<app>-<pid>.lease`, touched every 5 seconds); the server writes `server.json` (pid, port, version, folder).
  The server (`server/backend/core/leases.js`) checks every 2 seconds and stops gracefully after two checks without a live lease. A lease is live
  while it is recent and its app's process exists, so a crashed app releases its lease at once. It waits for a running backup or restore and closes the database pool.
  An app stops it on purpose (restart, new settings, rollback) with `stop.request`. One app at a time starts the server (`start.lock`): the database check,
  the backup before an update and the start run once, and an app opening meanwhile waits and then uses that server.
  If the server ends unexpectedly while an app shows it, the app starts it again, up to three times in ten minutes. A port that is already in use is reported as such (exit code 2).
- **Health.** `/api/health` reports version, start time and a database check with a 3-second limit. The app waits for it before showing the farm server.
- **Offline and isolation.** The window can reach only the farm server's own address: every other request is blocked and logged. Navigation
  elsewhere is refused, new windows open only for the same server, and only clipboard write and full screen are permitted. The farm server's pages get no access to
  the computer. The bridge to the app (`window.smartfarm`) exists only on the app's own pages, and its handlers check where each call comes from.
  The pages run sandboxed with a strict Content-Security-Policy.
- **Command-line helpers** (also usable without the app): `node server/backend/cli/db-setup.js check|import [file]` reports the database server version, whether the database
  exists and is a SmartFarm database, user count and whether the login may create databases, or imports `smartfarm.sql` into `DB_NAME` with progress.
  `node server/backend/cli/backup-cli.js backup <kind> [trigger] [note] | restore <id|BK-no> [scope] [note] | list [n]` uses the phase 6 backup engine. Both print JSON lines.

### Screens from the interface mock-ups (phase 8)

Phase 8 adds the screens of the MES, CPS and server-console mock-ups that the earlier phases did not have. Every figure is computed from the shared
database. The new pages reuse the menu keys of the related existing pages, so the role grants did not change. Settings are read with module access;
MES and CPS settings need authority management (`erp_am`) to change, and system settings need an administrator.

| System | Page | Content | API |
|---|---|---|---|
| MES | Farming process (`/mes/process`) | One field's season: each process step of its crop with dates from the annual plan submitted to ERP (or the process norms), status and progress, the field's production orders with workers, labour and machine hours, inputs (labour, machinery, water, materials), expected yield (CPS prediction) and harvest. Opens the field with the most orders this year. | `GET /api/mes/process`, `/process/fields` |
| MES | Farm map (GeoJSON) (`/mes/map`) | The photo map with a GeoJSON export of every seed field, parcel and facility. Coordinates are local metres from the photo's top-left corner, or WGS84 when the photo corner's latitude and longitude are set in the system settings. | `GET /api/map/geojson` |
| MES | Resource allocation (`/mes/resources`) | MES function 6: labour, equipment, materials, water and land allocated to production orders in a period against what is available, the schedule by process, materials of the approved 5-day plans. | `GET /api/mes/resources` |
| MES | Quality control → Quality overview (`/mes/quality`) | Seed, land and soil, equipment and materials, production process, storage: checks against the standards and inspection pass rates, latest inspections. | `GET /api/mes/quality` |
| MES | Land management (`/mes/land`) | MES function 7: area by grade and crop, soil fertility from the latest soil tests, the improvement measures each field needs (lime, organic matter, N/P/K, irrigation), water delivered against the crop's irrigation norm, water sources. | `GET /api/mes/land` |
| MES | Reports (`/mes/reports`) | Key figures and eight reports (production, orders by process, labour and machine hours, quality, equipment, irrigation, land, power) for a period, CSV and print. | `GET /api/mes/reports[/:kind][?format=csv]` |
| MES | Settings (`/mes/settings`) | Farm name, working day, plan deviation warning, planning defaults, standard seed moisture. | `GET/PUT /api/mes/settings` |
| CPS | Yield simulation, Scenarios | Menu entries for the predictions and scenarios tabs of *Prediction & simulation*. | |
| CPS | Data sources (`/cps/sources`) | Each feed the CPS reads (MES orders, daily reports, plans, harvests, weather, micro-climate, soil, soil tests, surveys, yield history, sensor readings, predictions, simulations): records, last 24 h, latest record, freshness; sensors by kind. | `GET /api/cps/sources` |
| CPS | Model analysis (`/cps/models`) | Predictions that now have an actual value, scored per model and crop: R², RMSE, MAE, MAPE, bias, interval coverage; predicted against actual for each field. Also: **trained yield models** and **notes by the local AI** (below). | `GET /api/cps/models`, `/models/ml`, `/models/ai` |
| CPS | Reports, Settings (`/cps/reports`, `/cps/settings`) | Predictions, growth surveys, weather, daily sensor averages and simulations with CSV; sensor simulator and offline threshold. | `GET /api/cps/reports[/:kind]`, `GET/PUT /api/cps/settings` |
| Server | API & WebSocket (`/server/api`) | REST requests since the server started per endpoint group (ids folded), status classes, response times, requests per minute for the last hour; WebSocket connections and channels. Kept in memory (`core/apiStats.js`). | `GET /api/system/api-stats` |
| Server | Security & users (`/server/security`) | Sign-in policy, users, open sessions (estimated from sign-ins within the session lifetime, as tokens are not stored), failed sign-ins and locked accounts, roles and the permission matrix. | `GET /api/system/security` |
| Server | System settings (`/server/settings`) | Farm name, map scale and georeference, backup retention, sign-in policy. | `GET/PUT /api/system/settings` |

Code: `server/backend/mes/routes/views.js`, `server/backend/cps/routes/admin.js`, `server/backend/routes/system.js`; screens `mes/ProcessPage.tsx`,
`ResourcesPage.tsx`, `QualityPage.tsx`, `LandPage.tsx`, `ReportsPage.tsx`, `SettingsPage.tsx`; `cps/DataSourcesPage.tsx`, `ModelsPage.tsx`, `ReportsPage.tsx`,
`SettingsPage.tsx`; `server/frontend/src/console/ApiPage.tsx`, `SecurityPage.tsx`, `SettingsPage.tsx`.

### ERP screens (light theme)

The ERP app follows the ERP screen designs: a white top bar (SmartFarm IIMS logo, the *ERP › area* breadcrumb, notifications, page search, theme menu, user), a white
side navigation of the 13 areas with line icons (Authority, Project/Planning, Labor, R&D, Land, Water, Materials, Equipment, Production Organization,
Product, Quality Control, Financial, Management Review), and on every area a header with its icon and description, pill tabs with icons and
rounded cards. The theme is scoped to the ERP and MES apps (`.theme-erp`, MES adds `.theme-mes`); CPS and the server console keep their look.

| Page | Content | API |
|---|---|---|
| ERP dashboard (`/erp`) | No side navigation: a module bar instead. Period picker; six key figures with the change against the period of the same length before (production plan fulfilment, labor, equipment on duty, water use, materials in stock, total cost); plan against actual production by month (seasonal plan targets against harvests); crop area; utilization of land, water, equipment and labor; open production orders as key tasks; daily production trend; alerts and reminders; this year's crop allocation on the farm photo and the planning decisions. Each block shows only for users who may open its area. Decision support is in the module bar and the help menu. | `GET /api/erp/dashboard?from&to` |
| Area overview (first tab of every area) | Four key-figure tiles, a breakdown donut, two monthly series of the year (plan against actual, or the area's pair), the latest records with status pills, progress bars; the area's own maps and analyses follow. Authority and Planning show the tiles above their tabs. | `GET /api/erp/summary/:area?year` (am, pl, hr, tm, lm, wm, sfm, fem, po, pm, qm, fi, mr) |
| Authority management | Tabs Organizations (structure tree, *Organization Information* form with the farm photo, members, *Organization List*), Users, Roles, Permissions, **User-Role Assignment** (users × roles, click to assign), Audit Log, Security Settings. | |
| Project/Planning management | Tabs Annual Plan, Seasonal Plan, Monthly Plan, 15-Day Plan, 5-Day Plan, Daily Order (the MES pages, for users with those permissions), Plan Approval, Plan Review, Crops & Varieties. | |

Code: `server/backend/erp/routes/summary.js`; `erp/ErpShell.tsx`, `ErpDashboard.tsx`, `AreaOverview.tsx`; `server/frontend/src/components/charts.tsx`
(donut, line, progress bars; categorical colours checked for colour-blind separation), `icons.tsx`.

### MES screens (light theme)

The MES app follows the MES screen designs in the same light theme: the frame is shared with the ERP app (`components/ModuleShell.tsx`), with a
dark green side navigation of the 13 MES areas (Dashboard, Production Management, Production Daily, Farming Process, Farm Map (GeoJSON), Resource
Allocation, Power Management, Quality Control, Equipment Management, Irrigation System, Land Management, Reports, Settings), the *MES › area*
breadcrumb, and a plain page header with the area's description. Areas that gather several pages open on an overview and hold the pages under tabs
(`?tab=`); a tab shows only to users with one of its permissions. The former addresses (`/mes/orders`, `/mes/plans/annual`, `/mes/power/consumption`,
`/mes/machinery-map`, …) redirect to their tab and keep their query.

| Page | Content | API |
|---|---|---|
| MES dashboard (`/mes`) | Title and date/time in the top bar. Plan chain annual plan › monthly directive › 15-day plan › 5-day directive › daily report (status, period, executed share); farm map with layers (fields by crop, equipment, labels); today's farming process execution; crop growth stage and the CPS yield estimate against the plan; weather and field sensors; today's resources (labor, equipment, materials, water, land); power today against the 30-day average (users with power permissions); open quality deviations and high pest risk; the latest daily production summary. | `GET /api/mes/dashboard` |
| Production Management | Overview (cultivation area, active / delayed / completed orders, annual plan progress, CPS yield estimate; area by cultivar, annual plan work by month, active orders with progress, completion by category, production calendar of the seasonal plans), Production Plan (annual › monthly › 15-day › 5-day), Work Orders, Process Control (fulfilment), Crop Management (variety layout), Weather. | `GET /api/mes/summary/production?year` |
| Production Daily | Daily Overview with a day picker (fields working, labor, equipment, materials, water, output of the day; work by category; orders issued and completed over 14 days; field activities; progress by process), Daily Report (diary), Work Records (orders). Work teams write the diary. First- and second-level users pick one of their teams and see its diary read-only, including whether it was written today. | `GET /api/mes/summary/daily?date` |
| Equipment Management | Overview (total, in operation, under maintenance, idle, maintenance due in 7 days; by type; machine hours planned against logged; equipment list with 30-day utilization and next maintenance; operation by type; fuel, hours, maintenance and operation cost), Equipment List, Operation Map. | `GET /api/mes/summary/equipment?year` |
| Irrigation System | Overview (irrigable area, irrigating now, water used, active pumps, reservoir, system status; field irrigation status; allocation against use by month; schedule; pumps; water source and supply), Zones, Pumps & Valves. | `GET /api/mes/summary/irrigation?year` |
| Power Management | Overview (consumption today against the 30-day average, daily average, load and utilization, faults and warnings of stations and lines; consumption by unit; 14-day trend; stations; load by station), Consumption, Equipment & Stations. | `GET /api/mes/summary/power` |
| Quality Control | Overview by production factor, Growth Forecast, Pest Monitoring. | |
| Farming Process | The crop's process steps as chevrons (done, current, planned), key figures, step list, process schedule (Gantt with today), production records, inputs. | |
| Resource Allocation | Key figures with allocation against what is available, usage bars, allocation schedule (Gantt), details by process, materials of the 5-day plans. | |
| Land Management | Land map coloured by grade with the land record of the clicked field, soil figures, area by grade and crop, water sources, fields and their improvement measures. | |
| Settings | Setting areas (each opens where it is kept: users and access in ERP, master data, production, irrigation, power, map, quality, sensor alarms in CPS, backup in the server console), general settings, the state of the services, quick actions. | `GET /api/mes/status` |

The figures come from the farm records; there is no season selector, because the plans are by year, month and period rather than by named season.
Code: `server/backend/mes/routes/screens.js`; `mes/MesShell.tsx`, `MesDashboard.tsx`, `hubs.tsx`; shared with ERP:
`server/frontend/src/components/ModuleShell.tsx`, `AreaOverview.tsx` (tiles, donut, trend, table, bars, figure list, schedule), `charts.tsx` (`Gantt`).

### Offline field work (MES, roadmap R4)

Phones and tablets record field work without a connection and send it when they are back on the farm network (SAD section 8).

- **Where:** MES › Production Daily › *Field Work (offline)*, or `/mes/field`. The device is registered once while connected (its own key, kept in the
  browser; the server keeps only its hash). It then fetches the signed-in user's orders from yesterday to three days ahead, the fields, the pest
  catalogue and the growth-survey and attendance forms (only those the user may fill in).
- **In the field:** start, pause, resume and complete orders, report progress, pests and diseases, growth surveys and attendance. Each entry goes
  into the device's queue (IndexedDB) with its own operation ID and the time it was recorded. The order cards show what still waits to be sent.
- **Synchronisation:** by itself when the connection returns and every minute while connected, or with *Synchronise now*. The server replays each
  operation once through the same endpoint the screens use, as the user, so the same permissions and rules apply; the recorded time becomes
  the time of the record (e.g. the order's actual start). The *Outbox* shows each entry as applied, refused (with the reason, e.g. the order was
  completed meanwhile; send again or discard), *check in the office* (the server had a problem after receiving it, so it may or may not
  have been applied; it is not sent again by itself: send it again only if the office finds it missing) or waiting.
- **Opening without a connection:** the MES app keeps its files on the device (service worker `field-sw.js`) and opens straight on the field page
  when the server cannot be reached. Browsers allow this only over HTTPS (see *HTTPS on the farm LAN*) or on localhost; over plain HTTP the page
  must be open before the connection is lost.
- **Administration:** server console › Security & Users › *Offline Devices*: devices, last synchronisation, withdrawal of a lost device, and the
  synchronisation log. Settings `sync.max_age_days` (7: older entries are refused) and `sync.keep_days` (180: log retention).
- **API:** `/api/sync` (`POST /devices`, `GET /devices`, `POST /devices/:id/revoke`, `GET /kinds`, `GET /pull`, `POST /push`, `GET /ops`); tables
  `sys_sync_devices`, `sys_sync_ops` (migration 013). Code: `server/backend/routes/sync.js`, `core/sync.js`; `mes/FieldWork.tsx`, `mes/field/fieldSync.ts`.

### CPS screens (light theme)

The CPS app follows the CPS screen designs in the same light theme and shares the frame with the ERP and MES apps (`components/ModuleShell.tsx`):
a dark green side navigation headed *CPS / Cyber-Physical System* with the 8 CPS areas (Dashboard, Crop Growth, Yield Simulation, Data Sources,
Model Analysis, Scenarios, Reports, Settings), the *CPS › area* breadcrumb and a page header with the area's description (the dashboard's too).
Areas open on an overview and hold the CPS tools under tabs (`?page=`, because the tools keep their own `?tab=`). The former addresses redirect to
their tab and keep their query: `/cps/twin` and `/cps/decision` to Crop Growth, `/cps/sensors` and `/cps/environment` to Data Sources.

| Page | Content | API |
|---|---|---|
| CPS dashboard (`/cps`) | Fields monitored (probes online), cultivated area, average growth performance, simulated total yield, gap to the MES plan; the virtual farm on the bird's-eye photo in three views (crop, growth stage against the calendar, simulated yield; click a field); the growth prediction of a field (stage, performance, next stage in N days, 14-day leaf forecast, stage chevrons, yield estimate with range against the plan target); weekly SPAD trend by crop; plan against simulated yield by crop; input data status (MES, meteorological, micro-meteorological, soil, field sensors); system and model status. | `GET /api/cps/dashboard?field` |
| Crop Growth | Overview (monitored fields, crops, area, growth performance, current stage; growth map; stage distribution; SPAD trend; status by crop with on track / ahead / behind; 14-day leaf forecast by crop; growth progress of a field), Growth Monitoring, Digital Twin, Alerts & Decisions. | `GET /api/cps/summary/growth?field` |
| Yield Simulation | Overview (simulated total, MES plan, difference, t/ha, model and its status; yield map; yield by crop with total; plan and simulated yield by field; model inputs; the four standard scenarios with their parameters), Predictions, Simulation Setup (plan, growth, response, pest), History. | `GET /api/cps/summary/yield` |
| Data Sources | Overview (the five source groups with their state, data flow from the sources through the shared database to the models and outputs, coverage, reading quality, status of every source, recent data of a field: environment, soil, growth survey, sensor; sensors by kind), Source Register, Weather & Micro-Climate, Field Sensors. | `GET /api/cps/summary/sources` |
| Model Analysis | Model Overview (growth and yield model state, accuracy, RMSE, last run, validation data; R², RMSE, MAE, MAPE, bias and interval coverage by crop; the yield factors; predicted and actual yield by month and for the latest harvests; analysis notes written from these figures), Model Evaluation. | `GET /api/cps/summary/models` |
| Scenarios | Overview (scenarios, best yield, t/ha, improvement, recommended = highest margin; P10 / mean / P90 production of S-01 Current practice, S-02 Optimized input, S-03 Water saving, S-04 Climate risk (dry), 300 Monte-Carlo runs each on the scenario simulator; parameters, water, cost, revenue and margin; saved simulations), Create & Compare, Library. | `GET /api/cps/summary/scenarios` |
| Reports | Report categories, the reports of the period with their row counts (view, CSV), key indicators, predicted against actual yield by month, the open report. | `GET /api/cps/summary/reports?from&to` |
| Settings | Setting areas (system, models, data integration, simulation, parameters, alerts, users and access in ERP, backup in the server console), sensor simulator and offline rule, model status, data integration status. | `GET /api/cps/settings` |

The mock-ups' "growth index" is shown as *growth performance*: the latest growth survey against fields of the same cultivar at the same age
(100 % = peers); the SPAD (leaf chlorophyll) trend of the surveys stands in for the growth index trend. The plan comparison counts only fields with
a line in the approved plan; the screens say how many are left out. There is no season selector (the plans are by year and period).
Code: `server/backend/cps/routes/screens.js`; `cps/CpsShell.tsx`, `CpsDashboard.tsx`, `CpsScreens.tsx` (area overviews), `screenKit.tsx`,
`hubs.tsx`, `ReportsPage.tsx`, `SettingsPage.tsx`; `components/Hub.tsx` (tabs of an area, shared with MES).

### Server console screens (light theme)

The server console (http://<server>:4000/) follows the server screen designs in the same light theme and frame
(`components/ModuleShell.tsx`): a top bar with the *Server* pill, *SmartFarm IIMS Server / Backend server for ERP · MES · CPS* and the
*LOCAL SERVER (OFFLINE) · LAN only* badge, and a dark green side navigation with 11 entries. Each entry opens on an overview and holds the
earlier console pages under tabs (`?page=`; the pages keep their own `?tab=`). The former addresses redirect: `/server` to Services,
`/server/realtime` to API & WebSocket, `/server/audit` and `/server/logins` to Logs & Audit. Users without the *system* menu who open `/`
see the integrated farm dashboard (`/overview`); the farm map stays at `/map`.

| Page | Content | API |
|---|---|---|
| Dashboard (`/`) | Server state, mode, LAN address, uptime; CPU, memory and disk of the host; the 7 services; shared database (pool, size, response); LAN (address, clients by app); ACS and device connectivity; architecture of the local server; requests per minute by system (ERP, MES, CPS, System) over the last 30 minutes; recent events; warnings and errors of today. | `GET /api/system/overview` |
| Services | Services (REST API, WebSocket, database, Python analytics, devices & ACS loop, CPS scheduler, backup) with type, port, state and their last run; memory of the server process, database size, host CPU and memory. Tab: Host & Process. | `GET /api/system/status` |
| API & WebSocket | API state, calls, WebSocket connections, success rate; the four APIs with base path, methods used, calls and average time; WebSocket URL, connections, messages, channels with subscribers; requests per minute. Tabs: API Endpoints, WebSocket. | `/api/system/overview`, `/api/system/realtime` |
| Database | DBMS, host, port, response; tables, records, size; data by module (ERP, MES, CPS, SYS, other); pool; drive use; the latest backups (Backup now); the 5 largest tables. Tab: Tables. | `/api/system/status`, `/api/backup/backups` |
| Network & Devices | LAN state, clients, devices online and offline; topology (apps, server, ACS, field devices, database); interfaces (address, netmask, host name); clients with user, app and address; devices by group; device communication events. Tab: Clients & Connections. | `/api/system/overview`, `/api/hw/overview`, `/api/system/logs?source=device` |
| Devices | Devices, online, offline, groups, controllers; devices by type; communication events of the last 24 hours; registered devices; quick links. Tab: Device Management. | `/api/hw/overview`, `/api/hw/devices` |
| ACS Integration | ACS state, controllers, I/O channels, programs, schedules, alarms of today; ACS architecture; live values of each controller; controllers; programs and their state; 12-hour trend of a controller. Tab: Control & Programs. | `/api/hw/acs/overview`, `/api/hw/acs/trend` |
| Security & Users | Users, roles, sessions, sign-ins and failed sign-ins of 24 hours, security state; users by role; recent sign-ins; permission matrix (roles × console functions); password and lockout settings. Tab: Roles & Permissions. | `/api/system/security`, `/api/system/logins` |
| Logs & Audit | Records by source (operation audit, sign-ins, device communication, ACS events) and level; trend by hour (24 h) or day (7 or 30 days); the latest 100 records with filters by period, level, source and user; CSV of the list. Tabs: Operation Audit, Access Audit, AI Runs (every run of the analytics engine and the local language model: task, time, result or error, sizes; 90 days). | `GET /api/system/logs?hours&level&source&user` |
| Backup & Restore | Last backup and its state, backups kept, size, schedules, retention; backup summary; schedules; history; restore options; run a backup or clean up. Tab: Backups, Restore & Schedules. | `/api/backup/status`, `/api/backup/backups` |
| System Settings | General, security and backup settings (each saved on its own); database and server settings (read only: set in the desktop app or the environment); links to the settings of the other apps. | `GET/PUT /api/system/settings` |

All figures come from the running server and the database: there are no per-service ports, bandwidth or gateway figures, because the services
run in the one server process and the server does not measure traffic. API counts run since the server started; WebSocket clients tell their app
when they connect (`?app=`). The log view joins the four log tables (`audit_log`, `am_login_history`, `iot_comm_log`, `acs_events`).
Code: `server/backend/routes/serverScreens.js`, `core/apiStats.js` (requests by system); `console/ServerShell.tsx`, `ServerDashboard.tsx`,
`ServerScreens.tsx` (overviews), `serverKit.tsx`, `hubs.tsx`, `SettingsPage.tsx`.

### Look and layout (all four apps)

Each app has its own colour theme: ERP *Ocean* (blue), MES *Emerald* (green), CPS *Violet*, server console *Teal*. The theme colours the
navigation, top bar line, page headers, tabs, buttons and card titles; status colours (running, warning, error) keep their meaning in every theme.
The palette button of the top bar changes, per browser:

- **Colour theme**: Emerald, Ocean, Violet, Teal, Sunset or Rose for this app, or back to the app's own colours.
- **Density**: comfortable or compact (smaller gaps, tiles and table rows).
- **Side navigation**: full or icons only (<kbd>Ctrl</kbd>+<kbd>B</kbd>, or the button next to the logo). Drag its right edge to resize it (200–420 px;
  double-click resets it; arrow keys when the edge has the focus).
- **Appearance**: light, dark or follow the system. The moon / sun button of the top bar switches between light and dark
  (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>).
- **Reset look and layout** returns to the defaults.

**Page search** (<kbd>Ctrl</kbd>+<kbd>K</kbd>, or the search field of the top bar) lists the pages of the app the user may open and the other three
apps, plus a few pages outside the navigation (ERP and CPS decision support, MES ratification requests and plan fulfilment, the CPS digital
twin and sensors, the integrated farm dashboard); type to filter, arrow keys and Enter to open. There is no help button.

The layout follows the window: below 1100 px wide the navigation becomes an icon rail and the button opens it in full over the page;
below 760 px it is a drawer. Key-figure tiles and card rows reflow, and the top bar drops its longer texts. Animations are turned off when the
system asks for reduced motion. The preferences are kept in the browser's local storage (`sf.ui.layout`, `sf.ui.accent.<app>`).
Code: `components/uiPrefs.tsx` (preferences, theme menu, page search, resize handle), `components/ModuleShell.tsx`; the theme variables
(`--acc`, `--acc-2`, …) at the end of `src/index.css`.

**Dark scheme**: the `sf-dark` class on `<html>`. Most rules are generated: `node server/frontend/tools/dark-css.js` reads
`src/index.css` and rewrites the block between `/* @dark:begin */` and `/* @dark:end */` (white surfaces become dark ones, pastel tints
become translucent, dark text becomes light; the photo and map layers are left alone). Run it again after adding light colours to the
stylesheet. The hand-tuned dark rules (top bar, page header, inputs, map controls) follow the generated block.

**Panels** can go full screen (the expand button of each panel) and be made taller or shorter by dragging the handle under them (arrow keys
when it has the focus; double-click resets it). Heights are kept per page (`sf.ui.panelH`). A panel with a neighbour to its right also has a handle on
its right edge. It moves the column boundary between the two, kept as proportional columns so the page still fits the window. Use the left/right
arrow keys, or double-click to reset. The one-column layout of narrow windows is left alone. Widths are kept per page and grid (`sf.ui.gridCols`).
Code: `components/panelTools.tsx`, `components/panelWidth.tsx`.

### Trained models and the local AI (CPS model analysis)

**Trained yield models** (`server/analytics/ml.py`, Python with numpy and PyTorch) learn a season's yield from the 288 recorded seasons in
`yield_history`. Inputs: crop, nitrogen applied, season mean temperature, rainfall, maximum tillers, SPAD, land grade and the variety's potential yield.
There are five models:
- a baseline: the field's mean yield in the other seasons;
- ridge regression, with its penalty chosen by cross-validation;
- a neural network: 2 hidden layers, the average of 3 seeds;
- a random forest: 120 regression trees on bootstrap samples (`server/analytics/trees.py`, numpy only);
- gradient-boosted trees: 250 shallow trees, each fitted to what the trees before it left unexplained (same file).

The tree settings are fixed, not tuned on the held-out seasons. On the farm's records gradient boosting has the lowest held-out error
(RMSE 0.186 t/ha; ridge 0.216, network 0.218, forest 0.264, baseline 0.270).

Validation is leave-one-season-out: each season is held out in turn and predicted by models trained on the others. Input importance is how much the
held-out error grows when that input is shuffled. A run takes about a minute. It is stored in `model_params` (`yield_ml`, weights included), and the
first visit starts one. *Retrain* needs the `cps_advice` permission.
The desktop installers bundle numpy 1.21.6 and PyTorch 1.13.1 (CPU) with their Python 3.7.9, so the trained models also run on an installed farm server. If the server's Python lacks them (for example a source installation without them), the page says the trained models are not available, and every other analysis still works.

The live yield predictions still come from the CPS factor model. This season's nitrogen applications are not recorded per field, and the season is not
finished, so the trained models have no complete inputs for it.

**Model cards** (roadmap R6, migration 014): the *Model Cards* panel lists every stored model (the five above, the MES BPNN, the growth model per
variety) with the run in use, the SmartFarm version that trained it and the SHA-256 of its stored parameters (`model_params.checksum`; check it with
`SELECT SHA2(params, 256) FROM model_params WHERE id = …`). A click opens the whole card: purpose, intended use and what it is not for, method and
settings, the records and input ranges it learned from (stored with the run, with a SHA-256 of the records, so the card goes stale
when a record is added or edited), its scores (held out, or on its own training data where that is all there is), licences and
exports. `GET /api/cps/models/cards`.

**ONNX export:** the neural network and the ridge regression of the latest run download as ONNX files (opset 13; input `features` [n, 8] in the
order crop (wheat = 1), nitrogen, temperature, rainfall, maximum tillers, SPAD, grade, potential yield; output `yield_t_ha`), for other inference
tools. The file is made by `torch.onnx` (no extra package). Before it is handed out, the server reads it back with its own checker and compares its
predictions with the stored model's on all recorded seasons. `GET /api/cps/models/ml/onnx?model=mlp|ridge` (`&info=1` for the description and the
check), `cps_advice` permission. The tree models stay JSON: ONNX keeps tree ensembles in a separate domain that `torch.onnx` does not write.

**Local AI notes** (`core/llm.js`): a language model served by [Ollama](https://ollama.com) on the same computer writes the analysis notes. Nothing
leaves the machine. The address and model are `sys_settings` `ai.url` (default `http://127.0.0.1:11434`) and `ai.model` (`qwen2.5:3b`, about
2 GB: `ollama pull qwen2.5:3b`). The model gets the screen's figures as short ranked statements. Each note is then checked two ways:
- every number must appear in the figures;
- a note that names one model must quote that model's own figures, and only the best model may be called best.

Failed checks are shown next to the note. The notes, with the figures they were written from, are kept in `ai_notes`. Writing takes about a minute on
a CPU and needs the `cps_advice` permission. Without Ollama the page says so; everything else works.

### Engineering formulas (the two reference documents)

`server/backend/core/formulas/` holds the formulas of *Smart Farm Agricultural Intelligence Engine* (ids `E-F01` … `E-F32`) and
*Eagle ERP-MES-CPS Mathematical and AI Algorithms* (ids `G-<section>-…`) as plain JavaScript, with no new packages:
- `agro.js`: FAO-56 Penman–Monteith ET0 (Hargreaves fallback), crop coefficients and ETc, soil water balance, irrigation dose, runoff (curve
  number), growing degree days, LAI / light interception / RUE growth, Farquhar photosynthesis, nutrient balance, EC and pH, VPD, dew point, DLI,
  greenhouse heat, reservoirs, dissolved oxygen, NDVI / NDRE / SAVI, gross margin and yield gap;
- `ops.js`: forecasting (moving average, SES, Holt, Croston-SBA, seasonal naive, ARIMA(p,d,0), rolling-origin evaluation), EOQ, safety stock and
  reorder point, ABC/XYZ, newsvendor, Wagner–Whitin, MRP with BOM and pegging, transportation (min-cost flow), supplier scores, finance ratios
  (margins, break-even, DIO/DSO/DPO, NPV, IRR), OEE, Little's law, dispatching rules and job-shop scheduling, SPC charts, Cp/Cpk, DPMO,
  MTBF/MTTR, Weibull fit with censoring, three-phase power and lumped physical models;
- `stats.js`: error measures (MAE, RMSE, WAPE, bias, Brier, interval coverage, precision/recall/F1), robust z, Mahalanobis distance, PSI drift,
  least squares, logistic regression, Kalman filter, PID with anti-windup, a scalar MPC, a discrete-event queue.

`index.js` is the registry of 77 formulas: each with its source section, inputs with units and a worked example. The examples reproduce the
documents' own figures (ETc 4.25 mm, 375 L in 15 min, VPD 1.27 kPa, DLI 12.6, EOQ 565.7, SS 29.4 / ROP 230, OEE 0.792, Cp 1.667 / Cpk 1.333,
FAO-56 example 18 ET0 3.9 mm). Results carry a status (`OK`, `ESTIMATED`, `STALE`, `NOT_APPLICABLE`). A zero denominator gives null, not zero.

**Where they are used on the farm's own data:**

| Endpoint | What it computes | Permission |
|---|---|---|
| `GET /api/formulas`, `/selftest`, `POST /api/formulas/:id` | the registry, its worked examples, one formula with your inputs | any signed-in user |
| `GET /api/cps/water-balance` | daily Penman–Monteith ET0 from the station (18 h of readings a day, else `weather_daily`); wheat: FAO-56 root-zone balance from sowing with the soil probes fused by a Kalman filter, days to stress on the forecast, a dose and pump time; paddy: ETc + percolation against the measured water level | `cps` menu |
| `GET /api/cps/greenhouse-climate` | VPD, dew point, PPFD and DLI (estimated from lux) per greenhouse, against its limits | `cps` menu |
| `GET /api/cps/sensor-health` | flat lines, robust z against the sensor's own week and against its peers, the Kalman-smoothed value | `cps` menu |
| `GET /api/erp/sfm/inventory-policy` | EOQ, safety stock and reorder point from the year's issues and the receipt lead times, ABC/XYZ, Croston for intermittent demand | `erp_sfm` |
| `GET /api/erp/fem/reliability` | MTBF, MTTR, availability, Weibull fit per machine type, failure probability over the next 100 h, OEE | `erp_fem` |
| `GET /api/erp/qm/spc` | individuals charts with rule signals, Cp/Cpk and DPMO per quality parameter with ≥ 5 measurements | `erp_qm` |
| `GET /api/erp/mr/forecast?series=power\|water\|fuel\|fertilizer` | weekly forecast: six models compared by rolling origin, the best by WAPE, an 80 % interval with its measured coverage | `erp_mr` |
| `GET /api/erp/fi/indicators` | gross profit and margin, operating result, inventory turnover, DIO (single-entry books: no balance-sheet ratios) | `erp_fi` |
| `GET /api/orders/dispatch-analysis` | the open orders sequenced by FIFO, SPT, EDD and critical ratio; makespan and tardiness of each | `orders` |
| `GET /api/erp/mr/field-results?year=` | per accepted harvest: yield gap to the attainable yield (90th percentile of the yield history) and gross margin (E-F30); water-use efficiency per work team (E-F23) | `erp_mr` |
| `GET /api/erp/sfm/supplier-scores` | weighted supplier score from on-time delivery, days late, fill rate, price index and rating (G-4-SUP); blocked or undelivered suppliers are not scored | `erp_sfm` |

**Screens:**
- ERP:
  - Materials → *Inventory policy* and *Supplier scores*;
  - Equipment → *Reliability*;
  - Quality → *Process control*;
  - Management review → *Field results* and *Forecasts*;
  - Finance → *Indicators*.
- MES: Production → Work orders → *Sequencing*.
- CPS:
  - Data sources → *Water Balance*, *Greenhouse Climate* and *Sensor Health*;
  - Model analysis → *Formula Library*, where you can calculate any formula with your own inputs or its worked example.

The water balance marks a field *check probe* when the latest soil-probe reading is more than 3σ from what the balance predicted. This happens
for example when a probe reads below the wilting point. The balance then relies on the model, so check the probe, or set the field capacity
of that soil. Metered forecasts (power, water) leave out a last week with readings on fewer than 7 days until it is complete.
Water-use efficiency is per work team, not per field, because the irrigation allocations are not recorded per field.
Growing degree days (CPS growth, MES weather) and the greenhouse daily light integral are computed with the shared library (E-F07, E-F21).

MES *fertility* (`/api/decision/fertility`) now uses the 14-day mean Penman–Monteith ET0 in place of Hargreaves. The trained yield models
(`server/analytics/ml.py`) add an 80 % prediction interval with its held-out coverage, and PSI drift of each input (the noise of a small
sample is subtracted).

**Settings** (`sys_settings`, all optional): `farm.latitude`, `farm.elevation_m` (else the map origin, else 39° N and 50 m, and the answer says
so), `cps.field_capacity_pct` (34), `cps.irrigation_efficiency` (0.7), `cps.paddy_percolation_mm` (3), `sfm.order_cost` (40),
`sfm.holding_rate` (0.2), `sfm.service_level` (0.95), `sfm.lead_time_days` (14), `fem.risk_horizon_h` (100).

**In the registry only** (no farm data to run them on): hydroponics and aquaponics, NH3 fraction, Monte Carlo risk, MPC and PID tuning. Image
detection (YOLO and the like) and reinforcement learning are not implemented; they need labelled images and a simulator the farm does not have.

Test: `node server/tests/formulas_test.js [port]`.

### Employee profile and the SRS gap review (ERP)

- **Labour → Employees**: a directory of photo cards with search and filters; a profile (`?emp=ID`) with personal details, address, emergency
  contact, background, a career timeline, education, family, household colleagues, certificates with validity, skills and training, pay and
  attendance of the last 12 months, and safety records. Registers `family`, `education`, `career`; photo at `PUT/DELETE /api/erp/hr/employees/:id/photo`.
- **Labour → Insurance & welfare**: social insurance per employee and scheme (pension, health, accident, unemployment, maternity; one active
  cover per scheme), the active employees without any cover, monthly contributions, and welfare / living-condition measures by category (`GET /api/erp/hr/welfare`).
- **Equipment → Inspection & draught**: the inspection committee (machines, implements, draught animals, storage, usage order; numbered `EI-…`;
  a failed machine inspection puts the machine into repair) with the inspections due in 30 days, and the draught-animal register.
- **Product → Distribution**: distribution of the net harvest (state delivery, seed and feed reserves, members' share in kind by household,
  expanded reproduction, reserve); a year's distribution can never exceed its weighed net harvest (`GET /api/erp/pm/distribution`).
- **Land**: land protection (forest, river, slope) and consolidation are recorded as land works next to reclamation, improvement and agroforestry.

New tables are created at server start for databases imported from an older dump (`core/schemaUpgrade.js`).
Tests: `server/tests/hr_profile_test.ts`, `server/tests/erp_gap_test.ts`.

The mock-ups list Android Studio among the development tools. There is no Android app: phones and tablets on the farm LAN use the web app in a browser.

## Demo accounts

Every account uses the password `1234`.

| User | Organisation level | What it shows |
|---|---|---|
| `admin` | 1 · Headquarters | All pages, including the server console and ERP authority management |
| `director` | 1 · Headquarters | Approves ERP plans; annual submission, monthly and 15-day approval, land management, decision support |
| `planner` | 1 · Headquarters | Prepares ERP plans (cannot approve), land management, annual and monthly plans |
| `rice_div`, `wheat_div` | 2 · Division | Their division's 15-day plan; approve their teams' 5-day plans and ad-hoc production orders |
| `leader5` … `leader10` | 3 · Work team | 5-day plan (view), production diary; issue, schedule, release and complete the team's production orders |
| `farmer5_1` … | 3 · Work team | Dashboard, MES home, weather, growth and pests; their own production orders (`farmerN_1` has one today) |
| `newcomer` | 3 · Work team | Login refused until the administrator approves it |
| `security` | 2 · Administration Office | Security officer: authority management, the server console and backups (not restore) |
| `auditor` | 2 · Planning & Finance | Viewer role plus a direct grant for decision support |
| `hr_officer` | 2 · Administration Office | Labour management: employees, attendance, utilisation, remuneration |
| `storekeeper` | 2 · Technical Support Division | Seed & farming materials (stock, batches, purchase orders) and product management |
| `accountant` | 2 · Planning & Finance | Finance and management review |
| `qc_inspector` | 2 · Technical Support Division | Quality management, seed batches, growth and pest records |
| `agronomist` | 2 · Technical Support Division | Chief agronomist: every CPS screen, sensor management, crop surveys and decision support |
| `acs_operator` | 2 · Technical Support Division | Pump and greenhouse operator: ACS commands and E-stop, devices (view), irrigation |

The director has every ERP area. The planner adds PO, TM, FI and MR. Division heads add PM, PO and HR, and the technical head adds FEM, WM, TM and QM.

## Requirement coverage

### MES functions

| # | Requirement | Where |
|---|---|---|
| 1 | Annual → monthly → 15-day → 5-day orders, plan revision and review | `routes/plans.js`, `lib/planService.js`, `analytics.derive_plan`. Each period gets three LP-optimised variants derived from the approved parent plan. Expected yield and revenue per hectare come from the ERP plan at the root of the chain, computed as ERP planning does: each crop line's planned t/ha, and its seed output (seed recovery) times the variety's seed price. The MES annual plan therefore expects the same harvest as its ERP plan. Each process task carries its share of that (area / processes of the crop), with no extra effect for mechanisation. The LP (linear programme) chooses how much of each task to mechanise within each variant's machine capacity. It minimises labour and machine cost, plus a small timeliness credit (2 % of a task's revenue share) for finishing on time. Labour and machine prices come from the `prices` table. Pieces (seed bags, seedling trays) are rounded up per task. The Python model has no built-in defaults. Fulfilment review is in `routes/fulfilment.js`. The 15-day split can be 14, 15 or 16 days. The last 5-day period can be a six-day plan. |
| 2 | Sensor data from ACS, soil and irrigation | `POST /api/cps/ingest` (the prototype intake `POST /api/farm/sensors/ingest` answers 410 and points there). The weather page also analyses rainfall, degree-days, frost and moisture alerts. |
| 3 | Whole-process display and integration | Home, plans, fulfilment, diary and maps all share one data model. |
| 4 | Growth diagnosis and prediction, nutrition, pests, yield, self-learning, decision support | Growth model calibrated per field from survey data. Each calibration is stored in `model_params`. Nutrient diagnosis, pest spread model, BP neural network yield prediction, re-train buttons. |
| 5 | Power consumption monitoring, analysis and distribution | Power consumption page, power system page, and load-transfer proposals for faulty or overloaded nodes. |
| 6 | Redistribution of manpower, equipment and water | Resource allocation page (allocated against available). Decision support, resource tab: transport LP over the teams' current 5-day plans. |
| 7 | Water holding capacity and soil fertility by land grade | Land management page (grades, fertility, measures, water by field). Decision support, soil tab: PLS regression, available water, irrigation interval. |
| 8 | Optimised solutions to ERP (deep learning, LP, PLS, BP NN) | "Provide to ERP" buttons. The ERP interface log is in `erp_submissions`. |
| 9 | Authority management | Menu permissions per user, organisation-level rules, admin-approved logins. |
| 10 | Organisation system (hierarchy) | Authorization management, organisation tab. Three levels. |

### MES interface (requirements 1–18)

Every MES page in the specification is implemented and appears in the navigation under the headings the specification gives.
The navigation shows only the items the user's identifier is permitted to see.
The data editing rule (requirement 18) applies to pest records and daily reports. Records from earlier dates create an edit request. The change is applied only after both the person who entered it and a different manager ratify it, using **Ratification requests** in the user menu.

### CPS

| Screen | Content |
|---|---|
| Production plan simulation | Pick any MES plan variant. Left: expected yield (P10/P50/P90) from 400 Monte-Carlo weather and pest scenarios. Right: profit distribution, plus a comparison of all variants for the period. |
| Growth simulation by growth stage | Three.js plots rebuilt for each week from the MES growth model (`GET /api/cps/growth-sim`): leaves, tillers, height (surveyed height grown with the leaf number), panicles or spikes, and ripening colour. The stage follows the days after sowing against the cultivar's maturity. *Play* steps through the weeks. Three modes: <br>• **Crop averages**: rice and wheat side by side, averaged over all fields. <br>• **One field** (`/growth-sim/field/:id`): the plot also shows the field's last measurements, listed with their dates. Leaf colour comes from SPAD (pale at 25, deep green at 45). Rice shows the paddy water at the probe's level, or mud when it is below 1 cm; wheat soil darkens with moisture. Weed clumps cover the surveyed weed share. Leaves carry lesions in the share of the field damaged by pests and diseases in 30 days. Tillers are lodged at the MES-assessed lodging %. <br>• **Response measures** (`?measures=`): the field without and with the chosen measures (N top-dressing, irrigation, pest control, cold protection), from the response model, with both yields and a tiller chart. |
| Response measures simulation | CPS function 1. Choose measures; growth is predicted with and without them, using current meteorological, soil and pest data. Each measure answers a measured stress and gains only what that stress takes: irrigation the water stress of the soil probes, pest control the recorded damage, N top-dressing the nitrogen deficit from the latest SPAD (0 at 40, full at 30), cold protection the cold risk of the 10-day forecast (rice below 15 °C from panicle initiation, wheat below -12 °C). |
| Disease and pest infestation simulation | Map of fields expected to develop disease (red) or pests (yellow), with details per field and the spread over time. |

These four simulators are tabs of **Prediction & simulation** (`/cps/simulation`) since phase 5; their old addresses redirect there. The rest of the CPS is described under *CPS (phase 5)* above.

### Harvest & machinery map

MES page **Harvest & machinery map** (`/mes/machinery-map`, menu permission `machinery_map`). It is built with react-leaflet 3.1 on
`L.CRS.Simple` with metres as map units and the farm photo as an image overlay, so it needs no tile server and works offline. Code: `mes/MachineryMap.js`,
`server/backend/mes/routes/machinery.js`, `server/backend/mes/lib/machinery.js`, `server/backend/mes/lib/routing.js`.

| Layer / tab | Content |
|---|---|
| Harvest conditions | Fields coloured growing / approaching / ready / harvesting / harvested, from `harvest_conditions` (maturity, grain moisture, lodging, expected yield, harvested %). Harvested share of a field is drawn on it. The panel ranks ready fields by lodging, rain forecast and grain moisture against the crop's harvest window (`crop_types`). |
| Machinery (live) | Every machine, polled every 3 s, coloured by operating status, with heading arrow and a 5-minute trail. A machine that posted GPS to `POST /api/machinery/telemetry` in the last 2 minutes is shown where it reported. Otherwise operating machines are simulated from their latest report: field machines work the field back and forth, grain trucks shuttle between their field and the seed plant. Low fuel and lost GPS signal raise alerts. |
| Shortest path | Dijkstra over `road_nodes` / `road_edges` between two points, each a map click, a machine, a field or a facility. Choose shortest distance or fastest time. The vehicle's width and weight exclude lanes that are too narrow or weak, closed roads are never used, and mud slows wheeled machines more than tracked ones. The result lists each road with length and time and the detour forced by restrictions. |

Telemetry intake (machine terminals on the LAN, same token as the other APIs):

```
POST /api/machinery/telemetry
{ "records": [{ "equipment_id": 6, "x": 312, "y": 190, "speed_kmh": 4.5, "heading": 90, "fuel_pct": 61, "status": "operating" }] }
```

`x` and `y` are photo pixels (0–1658 × 0–949, about 2 m each, y pointing down), the same as every other map.
The seed data adds 14 machines (crawler combines, grain trucks and carts, rotary tillers, balers, a laser leveller), so there are 40 in total across 15 machine types.
react-leaflet is pinned to 3.1.0 with `@react-leaflet/core` 1.0.2 (leaflet 1.9.4). Later 3.x releases ship `??` / `?.` syntax that the webpack 4 in react-scripts 4 cannot parse.
`crop_types` also lists barley, maize, soybean and rapeseed as reference crops. Only rice and wheat are planted, because the plan, growth and pest models are built for those two crops.

## HTTPS on the farm LAN

The server speaks plain HTTP unless it is given a certificate. To serve the apps and the API over HTTPS (and the WebSocket over WSS):
1. `node server/tools/make-cert.js` makes a certificate on the farm server computer with Windows itself (PowerShell
   `New-SelfSignedCertificate`, Windows 10 / Server 2016 or later; offline). It is valid for the computer's name, its LAN
   addresses, `localhost` and `127.0.0.1`, for 5 years. Files in `server/certs`: `server.pfx` (with the private key; keep it on
   the server), `server.pfx.pass` (its random passphrase) and `server.cer` (the certificate without the key). It prints the
   SHA-256 fingerprint.
2. Start the server with `HTTPS_PFX=server/certs/server.pfx` (`HTTPS_PASSPHRASE` overrides the passphrase file). A certificate
   that cannot be opened stops the start (exit code 4) instead of falling back to HTTP.
3. On each LAN computer, install `server.cer` as trusted (`certutil -user -addstore Root server.cer`) and open
   `https://<server>:4000`. The front end uses WSS automatically when the page is HTTPS.

**In the desktop apps** (connection settings):
- *Farm server*: tick *Serve over HTTPS*. The certificate is made when you save, in `%APPDATA%SmartFarm IIMScerts`, and its
  fingerprint is shown for the other computers. The apps start the server with it and open it over HTTPS.
- *LAN computers*: enter the server's address as `https://<server>:4000` together with that fingerprint.
- The apps accept exactly that certificate, on the farm server's address only, and refuse any other (logged as *certificate
  refused*). The health checks compare the fingerprint too.
Tested by `server/tests/https_test.ts` (9 checks). Node 12 clients must pin the certificate by its fingerprint rather than pass
it as a trusted CA: trusting a self-signed certificate directly runs Node 12's client out of memory. Browsers and Electron are
not affected.

## API description

`server/api/openapi.json` describes the REST API in OpenAPI 3.0: 465 operations on 388 paths. For each it gives the path
parameters, the authentication (none, login token, or device key) and the permission keys the route checks (`x-permissions`).
`node server/tools/openapi.js` generates it from the routes themselves: it builds the Express app without starting it and records
every route and mount. `--check` fails when the file no longer matches the routes, and `npm test` runs that check.

Some routes check their permission inside the handler (ERP planning, edit requests, MES plan levels), so their `x-permissions`
is empty although they are protected. Generating the description showed two device-intake routes without any permission:
`POST /api/machinery/telemetry` now needs `hw_devices` and `POST /api/farm/sensors/ingest` needs `cps_sensors`.

## Load test

`node server/tools/loadtest.js [--clients 10] [--seconds 30] [--ingest-seconds 15] [--ingest-clients 4] [--out file.json]`
measures a running server. Signed-in clients request the common dashboards and screens without pause, giving the median,
90th and 95th percentile per endpoint. Device clients post batches of sensor readings, giving the readings stored per second.
The ingestion part writes readings, so run it on a test database (`npm run db:import` afterwards). The results of
15 December 2026 are in `SAD.md`, section 16. Sensor ingestion reached 1,450 readings/s. With 10 concurrent clients the server
answers 61 requests/s, and every endpoint stays under 500 ms at the 90th percentile.

`server/tests/perf_test.ts` keeps this from slipping: it runs the read part for 8 s with 4 clients in the test suite.
The server logs every database statement slower than 500 ms (`DB_SLOW_MS` changes the limit), grouped by statement with
count, total, maximum and last time. The console shows them on the *Database* page (`GET /api/system/slow-queries`).

## Third-party licences

`node server/tools/licenses.js` lists everything the installers ship, with the licence of each component, and writes
`server/licenses/inventory.json` and `server/licenses/THIRD-PARTY-NOTICES.txt` (the licence texts). The desktop build runs it and
installs both files with every app and with the farm server. `--check` only reports and exits with 1 on a missing licence text or
a licence that has not been reviewed. The inventory covers:
- 200 npm packages (the farm server and the front ends, with their dependencies);
- Node.js 12.22.12, Python 3.7.9, numpy, PyTorch, typing_extensions, Electron with Chromium, and the NSIS installer stub.

Node.js's licence is pinned in `server/vendor` (`node.exe` carries none).

Two findings need a decision; the check reports them:
- `react-leaflet` 3.1 and `@react-leaflet/core` (the MES machinery map and the CPS digital twin) are under the Hippocratic
  License 2.1, which restricts use by human-rights terms and is not an open-source licence. Leaflet itself is BSD-2-Clause.
- The default local language model `qwen2.5:3b` is not shipped, but its Qwen Research License allows non-commercial use only
  (`ollama show qwen2.5:3b --license`). For commercial use, choose a model with a fitting licence in `ai.model`.

## Assumptions

- **Missing CPS page.** The photographed specification lacks the first CPS interface page. The CPS screens follow the remaining text and the two CPS functions. The response-measures tab covers CPS function 1.
- **ERP plan and MES schedule.** The ERP annual plan decides crops, varieties and areas. MES turns it into scheduled variants, and "submitting to ERP" ratifies the chosen variant. The full payload is still logged in `erp_submissions`.
- **"Approved annual plan" means the annual plan submitted to and ratified by ERP.** The seed data has Variant A submitted and Variant B as a draft, so the duplicate-submission warning can be tried.
- **Decision support** hosts MES functions 6–8, which have no screen in the interface specification. It is listed under ERP.
- **Virtual data dates.** Weather, sensor, survey, pest, power and attendance data use dates relative to `CURDATE()`, so they are current whenever the file is imported. The seeded plan chain and daily reports have fixed dates for the previous and current month at the time the SQL was generated. To re-anchor them, edit those dates in `server/database/smartfarm.sql` and import again. Plans for any new period are generated automatically on first visit.
- **Seasons are compressed** in the virtual data, so rice and wheat both show visible growth at the same time.

## Testing

On the farm computer, run the suites on a scratch database so the farm data is never touched:

```
npm run test:isolated                 # imports smartfarm_test from smartfarm.sql, starts a server on port 4300, runs everything
```

The suites write records (plans, orders, accounts ...). `npm test` runs them against the server you started, so use it only on a
freshly imported database (`npm run db:import`), then:

```
npm test                              # all suites below
node server/tests/cleanup.js                 # removes test accounts, units, varieties, employees, devices and plans (2040-2094) that earlier runs left
node server/tests/routing_test.js            # machinery routing (Dijkstra), no database needed
node server/tests/ts-run.js server/tests/https_test.ts        # HTTPS: certificate, health, fingerprint, refusal, WSS, bad passphrase (9 checks)
node server/tests/ts-run.js server/tests/migrations_test.ts   # schema migrations (22 checks): order, checksums, changed or failing
                                      # migrations, gaps, backup before a marked migration, JavaScript migrations;
                                      # migration 007's foreign keys in the farm database and their 409 / 400 answers
node server/tests/ts-run.js server/tests/ownership_test.ts    # table ownership (15 checks): each SQL write by the owner or a declared link; each cross-module read shared or declared
node server/tests/ts-run.js server/tests/drivers_test.ts      # drivers (73 checks): Modbus RTU via a gateway, Modbus readings into CPS, MQTT broker, readings, commands, discovery,
                                      # MQTT over TLS with a farm certificate (pinned fingerprint; plain, wrong and unpinned clients refused),
                                      # HTTP devices (JSON paths, scale, time, header, errors logged, connection test, HTTPS pinned),
                                      # WebSocket devices (subscription, one a second, rejects, reconnection, back-off, restore), camera still images,
                                      # malformed MQTT packets, simultaneous restarts, pinning before anything is sent
node server/tests/ts-run.js server/tests/events_test.ts       # domain events (23 checks): outbox in the transaction, rollback, delivery once, retry, ERP and MES subscribers, WebSocket bridge
node server/tests/ts-run.js server/tests/weather_daily_test.ts  # daily weather from the station readings (7 checks), on the farm database
python server/analytics/selftest.py       # LP, BP NN, PLS, growth, pest and simulation models; tree models; ONNX files read back
node server/tests/system_test.js             # phase 1: map, dashboard, permissions, audit, login lockout, WebSocket, console
node server/tests/erp_test.js                # phase 2: authority, land and planning management, approval workflow, MES link, rights in account management, sessions after a password change, lockout under parallel attempts, backup folders, removal of its test plans (111 checks)
node server/tests/mes_api_test.js            # 69 MES API checks (decision support with known inputs only, device-intake permissions)
node server/tests/mes_orders_test.js         # phase 3: order generation, life cycle, permissions, delays, roll-up, monitoring, ERP report, order events on the WebSocket, parallel completions, progress reports and start against cancel, completion and date bounds, removal of its test orders (84-90 checks: some need an approved 5-day plan or a running daily order that day)
node server/tests/ts-run.js server/tests/erp_areas_test.ts   # phase 4 (TypeScript): all ten areas, role permissions, stock ledger, MES completion
                                      # hook, maintenance with parts, inspections, acquisitions, forward trace (recall), stock and purchasing under concurrent requests, settled-year lock, reviews (96 checks)
npm run typecheck                     # strict TypeScript check of the front end (with erp/, mes/, cps/), server/tests/ and server/desktop/
npm run lint                          # ESLint over .js, .ts and .tsx
npm run check                         # both of the above in one go
node server/tests/cps_api_test.js            # CPS API checks (/api/cps)
node server/tests/formulas_test.js           # formula library: the 77 worked examples, edge cases, and the endpoints built on it, as director and farmer (49 checks)
node server/tests/ts-run.js server/tests/cps_test.ts         # phase 5 (TypeScript): device intake and key, reading validation, alarms,
                                      # simulator, surveys, predictions, scenarios, recommendations, permissions, feed, gateway batches, device keys, late readings and alarms, parallel decisions, response bounds, removal of its decisions (113 checks)
node server/tests/ts-run.js server/tests/models_test.ts      # model cards and ONNX: five trained yield models, checksums against the database,
                                      # held-out flags, licences, ONNX files reproduce the stored models, refusals, AI inference log, ONNX cache, stored training data (37 checks)
node server/tests/ts-run.js server/tests/hardware_test.ts    # phase 6: device register, Modbus driver against the test unit, maintenance,
                                      # ACS validation, interlocks (a dependent stop that is not confirmed blocks the command), feedback, timeouts, override, E-stop, history, MES pump switch needs ACS control, drivers and MQTT settings, the alarms it raised acknowledged at the end (99 checks)
node server/tests/ts-run.js server/tests/notifications_test.ts # the bell of the four apps: alarms and events from the database per user rights,
                                      # one lockout alarm, a CPS threshold alarm raised, announced, acknowledged and cleared, an ACS E-stop alarm acknowledged (30 checks)
node server/tests/ts-run.js server/tests/hwprocess_test.ts   # the hardware service process: commands and events across it, a crash and restart, 503 meanwhile (12 checks)
node server/tests/ts-run.js server/tests/sync_test.ts        # offline field devices: registration, keys, withdrawal, pull, push applied once, recorded times,
                                      # conflicts (order completed meanwhile, second attendance), permissions, log, two pushes of a failed
                                      # operation at once, operations interrupted half-way, another user's operation ID, times before the start, removal of its test orders (44 checks)
node server/tests/ts-run.js server/tests/phase8_test.ts      # phase 8: the mock-up screens' APIs, permissions, validation, figures
                                      # against their registers, CSV, GeoJSON, settings (88 checks)
node server/tests/ts-run.js server/tests/erp_screens_test.ts # ERP screens: the 13 area overviews and the dashboard, permissions,
                                      # figures against the area registers, change against the period before (137 checks)
node server/tests/ts-run.js server/tests/mes_screens_test.ts # MES screens: area overviews, dashboard, service status, permissions,
                                      # figures against the equipment, irrigation and power pages and each other (104 checks)
node server/tests/ts-run.js server/tests/cps_screens_test.ts # CPS screens: dashboard and area overviews, permissions, figures against
                                      # the digital twin, model analysis, source register, reports and each other (91 checks)
node server/tests/ts-run.js server/tests/server_screens_test.ts # server console screens: dashboard and logs overview, permissions,
                                      # figures against the status, hardware and ACS pages, log filters and periods (100 checks)
node server/tests/ts-run.js server/tests/security_test.ts    # security sweep over every operation of the OpenAPI description: no token, changed, forged and
                                      # expired tokens (401), a farmer without the permission (403), no stack traces (19 checks)
node server/tests/ts-run.js server/tests/perf_test.ts        # performance: the common endpoints under 500 ms, single and at the 90th percentile
                                      # of a short read load (load tester, no ingestion), slow-query log and its permission (27 checks)
node server/tests/ts-run.js server/tests/ui_test.ts          # end-to-end UI in Electron (needs the built apps): signs in through the form and opens every
                                      # area and tab of the four apps as admin, leader7 and farmer7_1; fails on an empty or loading page,
                                      # a console error or a failed API call; times each page and a fresh dashboard load (within 3 s)
node server/tests/ts-run.js server/tests/backup_test.ts      # phase 6, run last: backups, second copy, damaged file, recovery test,
                                      # restore with maintenance answer, config / application restore, import, recovery objectives; removes the backup sets and scratch folders it made (63 checks)
node server/tests/ts-run.js server/tests/desktop_test.ts     # phase 7: the Electron apps, hidden, driven over their debugging ports: setup checks,
                                      # client mode, offline guard, farm-server mode, backup before the first start of a new
                                      # version, older version with restore, database down, two apps sharing one server
                                      # (ERP starts it, MES attaches, closing ERP keeps it, closing MES stops it), the last
                                      # app crashing, HTTPS with the farm certificate trusted by its fingerprint
                                      # (56 checks; database smartfarm_dtest, port 4100 or DESKTOP_TEST_PORT; client mode against DESKTOP_CLIENT_SERVER, default 127.0.0.1:4000)
node server/tests/ts-run.js server/tests/installer_test.ts   # phase 7, after npm run installer (npm run installer:test): silent install of both types (SmartFarm Server), the
                                      # desktop checks on the installed app, update, rollback, SmartFarm ERP next to it (takes its type),
                                      # uninstall of one app and of the last one, the third-party notices (41 checks)
```

`npm test` runs the desktop checks when Electron is installed (`node_modules/electron`). The installer test is separate, because it needs the built installer
and installs for the current Windows user, in a scratch folder. It removes everything afterwards and refuses to run when SmartFarm is already installed.
