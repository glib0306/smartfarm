# SMART FARM IIMS
## Software Architecture Document (SAD) — target architecture mapped to the implementation

**Document ID:** SF-IIMS-SAD-001
**Version:** 1.1 (v1.0, the proposed architecture, mapped to release 1.0.0 of the software)
**Status:** As built, with gaps and roadmap
**Date:** December 15, 2026

---

## How to read this document

Version 1.0 of this document proposed a target architecture. This version keeps its structure (sections 1–23) and adds, for every
section, how the current software implements it. Each section has up to four parts:

- **Target**: the requirement of v1.0, in short.
- **As built**: what SmartFarm IIMS 1.0.0 does today, with the files that do it.
- **Gap**: what is missing or different.
- **Decision**: *adopt* (keep as built or build as proposed), *adapt* (meet the goal differently), or *defer* (later stage, with the
  condition that triggers it). Roadmap items are numbered R1–R6 (section 21).

Status marks: ✅ met, 🟡 partly met, ❌ not met.

All facts are taken from the code, `README.md` and the database `smartfarm` as of 15 December 2026. Figures that were measured
say when and how.

---

# 1. Introduction

## 1.1 Purpose

This document defines the technical architecture of SmartFarm IIMS (Integrated Intelligent Management System) and the path from the
implemented system to the target architecture. It covers:
- the architectural principles;
- the components;
- the application, backend, database and AI architecture;
- hardware, GIS, offline operation and synchronisation;
- security, deployment, scalability and maintenance.

## 1.2 System vision

**Target.** A worldwide, offline-first agricultural operating system for crops, livestock, farm administration, AI, IoT, robotics,
GIS and enterprise management.

**As built.** An offline information system for **one seed farm** that grows wheat and rice. It has four applications on one server:
- **ERP**: 13 areas;
- **MES**: production plans and orders, execution;
- **CPS**: sensors, crop growth, prediction, digital twin;
- **server console**: devices, automatic control, backup.

The farm has 12 organisational units, 48 seed fields of 100 ha, 140 registered devices and 67 employees.

**Gap.** Single farm and single organisation; only two field crops are modelled in depth; there is no livestock domain (only a
draught-animal register in Equipment); there is no robotics or drone integration.

**Decision.** *Adapt.* The vision stays the long-term goal. The architecture is extended in the stages of section 21, not rebuilt.
The working system is the starting point.

## 1.3 Architectural objectives

| # | Objective | Status | As built |
|---|---|---|---|
| 1 | Complete functionality without internet | ✅ | No CDN, web font or external service at run time. The installers carry Node.js, Python, numpy and PyTorch. |
| 2 | Android, Windows and Web | 🟡 | Windows (four Electron apps) and Web (the same apps in a browser on the farm LAN). Android only through the browser; there is no native app. |
| 3 | Multiple farms and organisations | ❌ | One farm and one database. The organisation tree is the internal structure of that farm. |
| 4 | All major crops and livestock | 🟡 | Rice and wheat in depth. Crop stages and process norms are partly in code (`cps/lib/estimate.js` `STAGES`). No livestock. |
| 5 | Modular and extensible | 🟡 | Modular monolith with module folders (`erp`, `mes`, `cps`, `hardware`, `backup`) and a shared `core`. Every table has one owner that writes it (tested), and modules react to each other through domain events (section 12). Modules still read each other's tables. |
| 6 | Heterogeneous hardware | 🟡 | Device registry for 140 devices. A real Modbus TCP driver, TCP connect tests, and simulators for the rest. |
| 7 | Local AI models | ✅ | Python analytics engine, PyTorch models and an optional local language model (Ollama), all on the farm server. |
| 8 | Reliable synchronisation | 🟡 | Field devices record work offline and synchronise it with the farm server: operation IDs applied once, the endpoints' own rules, a log (section 8). No headquarters synchronisation (one farm). |
| 9 | Local data ownership | ✅ | Database, photos, models and backups stay on the farm server and the backup drives the farm chooses. |
| 10 | Long-term evolution | ✅ | Strict TypeScript front end, 30 automated test suites, pinned versions and versioned schema migrations (section 7.4, migrations 007–014). |

# 2. Architectural principles

| Principle | Status | As built | Gap → roadmap |
|---|---|---|---|
| 2.1 Offline-first | 🟡 | The farm runs without internet. The farm server is the single source of truth. Field work (orders, progress, pests, surveys, attendance) is recorded offline on phones and synchronised (section 8); the other screens need the LAN. | — |
| 2.2 Local ownership | ✅ | All data and models are local. Backups go to a second drive the farm chooses. | — |
| 2.3 Modular architecture | 🟡 | Module folders; one writer per table (`core/ownership.js`, tested); reads across modules limited to shared reference data and declared reads (tested); cross-module reactions through the domain-event bus (section 12). | 55 declared cross-module reads stay SQL; read APIs per module as modules become services |
| 2.4 API-first | ✅ | Every screen uses only the REST API under `/api` and the WebSocket `/ws`; device intake is an API too. `server/api/openapi.json` describes all 451 operations, generated from the routes and checked by `npm test`. | — |
| 2.5 Hardware independence | 🟡 | Business modules never talk to devices. The CPS only *recommends*, and only the ACS sends commands, through one safety pipeline. Drivers live in `hardware/drivers.js` behind one interface (test, read, write per interface), run in their own process (`hardware/service.js`). | Serial port on the server itself: decision (native module) |
| 2.6 AI independence | ✅ | No external inference. Python runs on the server; the language model is local and optional. | — |
| 2.7 Data integrity | ✅ | InnoDB transactions. Ledgers for stock, cash book, machine log and deviations; no negative stock; a settled year is locked. Audit trail of every change. 231 foreign keys in 113 tables (migration 007, 15 December 2026). | Ambiguous person and polymorphic columns stay without a key |
| 2.8 Extensibility | 🟡 | Varieties, process norms, prices, metric limits, devices and settings are data. | Crop stage models and some norms are code → R5 |

# 3. Architecture overview

## 3.1 Layers: target and as built

| Target layer | As built |
|---|---|
| 1. Presentation | Four React 17 apps: ERP `/erp`, MES `/mes`, CPS `/cps` and the server console `/`. They are written in strict TypeScript on Material UI 5, with one theme per app. They are shown in a browser or in four Electron 22 desktop apps. |
| 2. API and application | One Express server, port 4000: REST under `/api` and WebSocket `/ws`. Middleware for authentication (`core/auth.js`), menu permissions (`core/menus.js`), audit (`core/audit.js`) and maintenance mode. |
| 3. Business domain | `server/backend/erp`, `mes`, `cps`, `hardware`, `backup` and `routes` (dashboard, console). |
| 4. AI and intelligence | `server/analytics` (Python 3.7: planning LP, growth, PLS, BPNN, Monte-Carlo scenarios, trained yield models). `core/llm.js` reaches the local language model. |
| 5. Hardware integration | A service process of its own (`hardware/service.js`, reached through `hardware/client.js`): `devices.js` (registry, watchdog), `drivers.js`, `modbus.js`, `mqtt.js` / `mqttHub.js`, `poller.js`, `acs.js` (control loop, safety pipeline, E-stop). `cps/lib/ingest.js` (sensor intake). |
| 6. Data management | MariaDB/MySQL database `smartfarm` (147 InnoDB tables). Farm photos and images on disk; backup sets on disk. |
| 7. Infrastructure and security | Login lockout, audit log, roles and permissions, backup and recovery. Electron isolation. Server lifetime coordinated through lease files (`core/leases.js`). |

## 3.2 System architecture diagram (as built)

```mermaid
flowchart TB
    subgraph CLIENT["CLIENT APPLICATIONS"]
        WIN["Windows: SmartFarm ERP / MES / CPS / Server (Electron 22)"]
        WEB["Browser on the farm LAN (PC, tablet, phone)"]
    end

    subgraph API["APPLICATION ACCESS (one Node.js 12 process, port 4000)"]
        REST["REST /api + audit middleware"]
        AUTH["Authentication, permissions, lockout"]
        WS["WebSocket /ws (channels)"]
    end

    subgraph BUSINESS["BUSINESS MODULES"]
        ERP["ERP: authority, planning, land, HR, TM, water, stock, equipment, production, product, quality, finance, review"]
        MES["MES: plan chain, orders, execution, power, irrigation, quality"]
        CPS["CPS: sensors, environment, growth, prediction, twin, advice"]
        CON["Console: dashboard, map, services, security"]
    end

    subgraph INTEL["INTELLIGENCE"]
        PY["Python analytics engine (subprocess, JSON in/out)"]
        TORCH["numpy + PyTorch trained models"]
        LLM["Ollama local language model (optional)"]
    end

    subgraph HW["HARDWARE"]
        REG["Device registry + watchdog"]
        ACS["ACS: control loop, safety pipeline, E-stop"]
        DRV["Drivers: Modbus TCP, TCP test"]
        SIM["Hardware simulators"]
    end

    subgraph DATA["DATA"]
        DB["MariaDB / MySQL: smartfarm"]
        FILES["Photos, images, backup sets"]
    end

    WIN --> REST
    WEB --> REST
    WIN --> WS
    WEB --> WS
    REST --> AUTH
    REST --> BUSINESS
    BUSINESS --> INTEL
    BUSINESS --> DATA
    CPS --> REG
    CON --> ACS
    ACS --> DRV
    DRV --> SIM
    REG --> SIM
    INTEL --> DATA
```

## 3.3 Architecture style

**Target.** A modular monolith first. Resource-intensive or hardware-sensitive functions become independently deployable services:
AI inference, hardware integration, synchronisation and media processing.

**As built.** ✅ A modular monolith with the hardware integration as a service process of its own.
- **Analytics.** Python runs as a subprocess per request (`core/python.js`), so a long training run cannot block the server.
- **Hardware integration service** (`hardware/service.js`, done in R3 on 16 December 2026). The device watchdog, the ACS control
  loop, the Modbus poller and the MQTT hub run in a Node.js process the server starts and supervises (`hardware/client.js`):
  - routes, the CPS simulator and the console reach the hardware only through `hardware/client.js`; commands go over IPC, and
    state (control loop, watchdog, poller, greenhouse effect for the simulation) comes from a snapshot the service sends every second;
  - what the hardware publishes is passed to the server's WebSocket clients; maintenance (a restore) and saved settings are passed
    to the service;
  - a service that stops is started again (2 s, doubling up to 60 s) with an alert; meanwhile hardware commands are refused
    with 503 and the rest of the API works; the service stops with the server, also when the server is killed;
  - `HW_PROCESS=0` keeps the hardware in the server process (as before). Tested by `hwprocess_test.ts` (crash and restart).
- **Background jobs.** The CPS jobs (simulator, prediction run, advice refresh) and the backup scheduler run in the server
  process. Each can be switched off (`HW_JOBS=0`, `CPS_JOBS=0`, `BACKUP_JOBS=0`).

**Decision.** *Adopt.* Keep the monolith for the business modules. The hardware integration service is split off (above), because
it has timing and safety duties that should not share an event loop with reports. AI inference becomes a service when image
models arrive (R6). Synchronisation of the offline field devices (R4) stays in the main process: it replays operations through
the business endpoints, so a separate service would only add a hop.

# 4. Technology architecture

## 4.1 Technology stack: target, as built, decision

| Layer | Target | As built | Decision |
|---|---|---|---|
| Android | Kotlin, Jetpack Compose | — (browser on the LAN) | *Defer* to R4, when field staff must work without LAN coverage |
| Windows desktop | Electron, TypeScript | Electron 22.3.27, TypeScript ✅ | *Adopt* |
| Web | Next.js, React, TypeScript | React 17 + Material UI 5 + TypeScript, built with create-react-app 4 | *Adapt*: a single-page app is enough for a LAN; Next.js server rendering adds a second server role. Move the build to a current bundler when the platform pin allows (section 4.3). |
| Backend | Node.js, Express | Node.js 12.22.12, Express 4 ✅ | *Adopt* |
| API | REST, OpenAPI | REST ✅; OpenAPI 3.0 generated from the routes (`server/api/openapi.json`, 451 operations) ✅ | *Adopt* |
| Real-time | WebSocket | `ws` 7, channels `erp.events`, `mes.events`, `cps.events`, `acs.devices`, `system.alerts` ✅ | *Adopt* |
| Central database | PostgreSQL | MariaDB / MySQL 5.6+ | *Defer*: migration gate in R5 |
| Spatial database | PostGIS | Field outlines as text, in photo pixels; geometry in `core/geometry.js` | *Defer* to R5 |
| Mobile / desktop database | SQLite | IndexedDB in the browser (field devices) | *Changed*: the field client is a web page, so the browser's own store; SQLite with a native app |
| AI development | Python, PyTorch | Python 3.7.9, numpy 1.21.6, PyTorch 1.13.1 CPU ✅ | *Adopt* |
| AI inference | ONNX Runtime | PyTorch and pure-Python models in the analytics engine | *Defer* to R6 |
| Image processing | OpenCV | — (no image models) | *Defer* to R6 |
| GIS interface | Leaflet | Leaflet 1.9.4 with react-leaflet 3.1, plus a three.js 3D farm model ✅ | *Adopt* |
| GIS processing | GDAL, PostGIS | — | *Defer* to R5 |
| Hardware communication | Serial, USB, BLE, Modbus | Modbus TCP and RTU (RTU through a serial-to-Ethernet gateway), TCP connect tests, discovery (`hardware/`) | COM port of the server → R3 |
| IoT messaging | MQTT | MQTT 3.1.1 client and optional built-in broker (`hardware/mqtt.js`); devices may also post HTTP to `/api/cps/ingest` | *Adopt* |
| Local infrastructure | Windows / Linux | Windows 7 SP1 or later, 64-bit (installers). The server also runs from source. | *Adopt*; Linux server from source only |
| IDE | VSCode | VSCode | — |

## 4.2 Technology selection principles

| Principle | Status | As built |
|---|---|---|
| Open standards | ✅ | HTTP/REST, WebSocket, SQL, GeoJSON, Modbus TCP |
| No mandatory cloud | ✅ | None at run time |
| Pinned versions | ✅ | Exact npm versions. `server/desktop/vendor.json` pins Electron, Node.js, Python, the wheels and NSIS by SHA-256. |
| Offline package repository | ✅ | `server/vendor` holds the pinned archives and wheels; the installers are fully offline. |
| Reproducible builds | 🟡 | One command (`npm run installer`, per app `npm run installer:<app>`) with pinned inputs. Builds are not checked to be byte-identical. |
| Licence and component inventory | ✅ | `server/tools/licenses.js`: 208 components with versions and licences (`inventory.json`) and their licence texts (`THIRD-PARTY-NOTICES.txt`), shipped with every app and the farm server (15 December 2026) |
| Few proprietary dependencies | 🟡 | The runtimes and 198 of 200 npm packages are under permissive licences. Two findings: `react-leaflet` 3.1 and its core (MES machinery map, CPS digital twin) are under the Hippocratic License 2.1, which is not open source; replacing them with plain Leaflet (BSD-2-Clause) removes it. The default local model `qwen2.5:3b` (not shipped) is under the Qwen Research License, non-commercial use only. |

## 4.3 Platform constraint (added in v1.1)

The installers support **Windows 7 SP1 64-bit**. Electron 22 is the last Electron release for Windows 7, and the bundled Node.js 12
and Python 3.7 follow the same constraint.

Several target technologies need newer runtimes: current Next.js, current ONNX Runtime packages, and current bundlers. Adopting them
therefore depends on one decision: **when the farm may require Windows 10 or later**. That decision is listed as a gate in R5/R6.

# 5. Application architecture

## 5.1 Android application

**Target.** A native Kotlin app for field work, animal identification, inspection, images, sensor readings, tasks, offline entry,
local AI and synchronisation.

**As built.** ❌ There is no native app. Phones and tablets on the farm LAN use the web apps in a browser. The field-facing functions
already exist as web screens:
- production daily (orders, diary);
- growth and weed surveys;
- quality inspections;
- the irrigation and machinery maps.

**Decision.** *Defer.* Offline field work outside LAN coverage is done in the browser since R4 (MES Field Work, section 8). A native
app pays off only with device features: camera AI, RFID and Bluetooth. Its back end, the sync API, exists.

## 5.2 Windows desktop application

**As built.** ✅ Four Electron apps (SmartFarm ERP, MES, CPS, Server) built from one source (`server/desktop`):

```text
Electron desktop (server/desktop/src)
│
├── Main process          main.ts: lifecycle, menus, window state, about, rollback
│   ├── settings.ts       shared settings (%APPDATA%\SmartFarm IIMS\smartfarm.json), DB password protected with DPAPI
│   └── serverProcess.ts  shared farm server: leases, start lock, start/stop, health wait
├── Renderer              the React app of the chosen system, served by the farm server
├── Own pages             setup and status (pages/, static/)
└── Updates               offline installer update; the previous version is kept for rollback
```

| Security requirement | Status | As built |
|---|---|---|
| Context isolation | ✅ | `contextIsolation: true` |
| No Node.js in the renderer | ✅ | `nodeIntegration: false`, `sandbox: true` |
| Strict CSP | ✅ | The pages run sandboxed under a strict Content-Security-Policy; only the farm server's own address can be reached. |
| Validated IPC | ✅ | The bridge `window.smartfarm` exists only on the app's own pages, and each handler checks where the call comes from. |
| Signed installation packages | ❌ | Not code-signed; each installer comes with a `.sha256` file → R1 |

**Deviation.** The target has a local SQLite database in the desktop app. In the current design the desktop app is a client of the
farm server, or the farm server itself on that computer, and has no database of its own. This is kept until R4.

## 5.3 Web application

**As built.** ✅ The four apps are self-hosted by the farm server (`server/frontend/build/<app>`) and are open to the LAN when LAN
access is switched on. There is no public CDN, remote font, script, map service or authentication provider.

**Decision.** *Adapt* (section 4.1): keep the single-page apps.

# 6. Backend architecture

## 6.1 Backend responsibilities

| Responsibility | Status | As built |
|---|---|---|
| Authentication | ✅ | PBKDF2-SHA256 password hashes (600,000 rounds); HMAC-signed tokens (12 h); lockout after 5 failures in 30 min |
| Authorisation | ✅ | Roles and menu/permission keys checked per route (`auth.requireMenu`) |
| Business rules and validation | ✅ | In the routes and libraries of each module, and in the register metadata (`GET /api/erp/<area>/meta`) |
| Transaction management | ✅ | InnoDB transactions for multi-row operations. What two requests could do at once is serialised: outgoing stock of an item (locking read of the balance), receiving and changing a purchase order (the order's row), the numbering of registers, postings against the settlement of their year, sync operations, user saves (version), production-order status changes (only from the status checked, else 409) and progress reports (the order's row), the daily order generation of a team and day, plan approval and variant building of a department, recommendation decisions and expiry |
| API access | ✅ | REST + WebSocket |
| Device registration | ✅ | `hardware/devices.js`, register on `/server/devices` |
| AI integration | ✅ | `core/python.js`, `core/llm.js` |
| Synchronisation | ✅ | `routes/sync.js`, `core/sync.js` (section 8) |
| Audit logging | ✅ | Every POST/PUT/PATCH/DELETE in `audit_log`, with secrets removed; logins in `am_login_history` |
| Reporting | ✅ | MES reports, ERP management review, CSV export, print to PDF |

## 6.2 Backend modules: target module → current location

| Target module | Current location | Status |
|---|---|---|
| organization | `erp/routes/am` (organisation, users, roles, permissions) | ✅ |
| farm | `erp/routes/lm` (land, fields), `routes/dashboard.js` | ✅ |
| crop | `erp/routes/pl` (planning), `mes/` (plan chain, orders), `cps/` (growth, prediction) | ✅ |
| livestock | — (draught animals only, in `erp/routes/fem`) | ❌ |
| soil | `erp/routes/lm`, `mes/routes/decision.js` (fertility, PLS) | ✅ |
| irrigation | `erp/routes/wm`, MES irrigation, ACS pump station | ✅ |
| greenhouse | ACS greenhouses A/B, CPS greenhouse targets | ✅ |
| pest-disease | MES pest monitoring, CPS pest risk and simulation | ✅ |
| machinery | `erp/routes/fem`, `mes/lib/machinery.js`, machinery map | ✅ |
| iot | `cps/routes/sensors.js`, `cps/lib/ingest.js`, `hardware/` | ✅ |
| gis | `routes/dashboard.js` (`/api/map`, GeoJSON export), `core/geometry.js` | 🟡 |
| inventory | `erp/routes/sfm`, `erp/lib/stock.js` (stock ledger) | ✅ |
| finance | `erp/routes/fi`, `erp/lib/finance.js` (cash book, settled years) | ✅ |
| workforce | `erp/routes/hr`, `erp/routes/tm` | ✅ |
| supply-chain | `erp/routes/sfm`, `erp/routes/pm` (procurement with receiving, harvest to dispatch, seed batch trace back to the field and seed, and forward to every later generation, the stock on hand and the customers for a recall) | ✅ |
| reporting | MES reports, `erp/routes/mr` | ✅ |
| formulas / analytics | `core/formulas/` (registry of 77 formulas of the two engineering references, `/api/formulas`), `cps/lib/et0.js`, `cps/routes/engine.js`, `erp/lib/analytics.js` | ✅ |
| synchronization | `routes/sync.js`, `core/sync.js` (offline field devices, section 8) | ✅ |

The folder layout is `server/backend/<system>/{routes,lib}` rather than `src/modules/<domain>`. Moving folders brings no function and
would break the documented paths, so the layout is kept (section 18).

## 6.3 Module isolation

**Target.** Each module owns its logic, validation, data access, API, events, authorisation and tests, and modules communicate only
through interfaces and domain events.

**As built.** 🟡
- **Owned per module:** logic, validation, API, authorisation and tests.
- **Cross-module calls:** calls to the owner's library (for example the MES pump switch and the CPS simulator → `hardware/acs.js`).
  MES order completion, plan submission and actuals reach ERP as domain events (section 12).
- **Cross-module data access:** reads across modules are limited and checked (`core/ownership.js`, `ownership_test.ts`):
  - every module reads the shared reference data (fields, departments, users, equipment, cultivars, crop types, machine types,
    pumps, process norms, prices, crop seasons, canals, daily weather);
  - platform (core, server console, summaries) and backup read any table;
  - every other read of another module's table is declared in `READS` by reader, owner and tables, with its reason (10
    declarations, 55 module-table pairs; for example ERP costs and pays what MES executed, MES executes the ERP plan);
  - the model store and the backup list are read through their owners' functions (`core/models.js` `latest`, `trainedToday`;
    `backup.lastGood`), and the forward trace through `sfm.recall`.
  The test fails on an undeclared cross-module read and on a declaration no longer used, so the coupling can only shrink or be stated.

**Decision.** *Adopt* the target gradually (R2):
1. ~~Write down the owner of each table~~ (done, section 7.3).
2. ~~Route writes across domains through the owner's library~~ (done, section 7.3).
3. ~~Replace the direct hooks with domain events~~ (done for MES → ERP, section 12).
4. ~~Declare and check the reads across modules~~ (done: shared reference data, declared reads, owner read functions).
5. Replace the declared reads with owner read functions or read-only views, owner by owner; the list in `READS` is the work
   list. Open: 55 pairs, most of them ERP reporting on MES orders and MES screens showing ERP plans and resources.

Reads across domains may stay as read-only SQL views.

# 7. Database architecture

## 7.1 Database topology

| Target profile | As built |
|---|---|
| A: standalone (SQLite) | 🟡 The "farm server + desktop app" install type on one computer uses MariaDB/MySQL, not SQLite. |
| B: server-based (PostgreSQL + PostGIS, SQLite on devices) | 🟡 A farm server with MariaDB/MySQL and LAN clients without a local database. |

The rule "no shared SQLite file over the network" is met: there is no SQLite at all.

**Decision.** *Adapt.* Keep one MariaDB/MySQL server for both profiles; it is transactional, multi-user and already deployed (XAMPP).
- **PostgreSQL/PostGIS:** reconsidered at the R5 gate (multi-farm, real geodata).
- **SQLite:** with a native app. The offline field client of R4 is a web page and keeps its queue in the browser's IndexedDB.

## 7.2 Logical domains

The 147 tables carry the SRS prefixes:

| Domain | Main tables / prefixes |
|---|---|
| Organisation and identity | `am_*` (roles, permissions, login history), `users`, `departments` |
| Farm geography | `fields`, `lm_*`, `road_*`, `irrigation_canals`, `cps_greenhouses` |
| Crop production | `pl_*`, `production_plans`, `plan_*`, `mes_*`, `po_*`, `cultivars`, `crop_types`, `yield_history` |
| Livestock | — |
| Soil and water | field soil columns, `lm_soil_tests`, `irrigation_*`, `wm_*` |
| Greenhouse operations | `acs_*` (greenhouse controllers), CPS greenhouse targets |
| Hardware and telemetry | `iot_devices`, `iot_device_groups`, `iot_comm_log`, `cps_sensors`, `cps_readings`, `acs_*`, `machine_telemetry` |
| AI models and predictions | `model_params`, `ai_notes`, `cps_predictions`, `cps_simulations`, `cps_recommendations` |
| Inventory | `sfm_materials`, `sfm_warehouses`, `sfm_stock_moves` (ledger) |
| Finance | `fi_transactions` (cash book), `fi_settlements`, `fi_budgets`, `fi_funding` |
| Supply chain and traceability | `sfm_procurements`, `sfm_suppliers`, `sfm_seed_batches`, `pm_harvests`, `pm_weighings`, `pm_dispatches`, `pm_distributions` |
| Workforce | `hr_*` (15 tables), `attendance`, `tm_*` |
| Audit and synchronisation | `audit_log`, `am_login_history`, `sys_backups`, `sys_restores`, `sys_schema_migrations`; no sync tables |

## 7.3 Data ownership

**Foreign keys.** Since migration 007, 231 foreign keys in 113 tables enforce the references between domains. Deleting a record that is still used is refused, and the API answers 409 naming the table that uses it.

**As built (R2).** ✅ `server/backend/core/ownership.js` gives each of the 147 tables one owning module (ERP, MES, CPS,
hardware, backup or platform). Only the owner's code writes a table. Another module that needs a change calls the owner's library
or announces an event the owner subscribes to (section 12):

| Change | Asked by | Done by the owner's code |
|---|---|---|
| Variety sown on a field (MES variety layout) | MES | `erp/lib/land.js` `setFieldCultivar`; it also notes the change in the land history as a cropping event, which the direct write skipped |
| Self-registration | MES | `erp/lib/accounts.js` `registerApplicant`; it now applies the ERP user name and password rules, which the MES route skipped |
| Live position and state of a machine | MES telemetry | `erp/lib/equipment.js` `setLivePositions` |
| Calibration dates of a CPS sensor | hardware | `cps/lib/sensors.js` `setCalibration` |
| Trained model parameters | CPS, MES, growth model | `core/models.js` `save` (the shared model store) |
| Order actuals, plan submission, actual results | MES | ERP subscribers of the MES events (`erp/events.js`) |

Four declared exceptions remain, each with its reason: sign-in stamps the last login and re-hashes old passwords in `users`
(platform), and a restore keeps the settings and access rights of the running system (`sys_settings`, `am_role_permissions`,
`user_permissions`, backup). A database restore replays the whole dump and writes every table by design.

The test `server/tests/ownership_test.ts` scans the server code for SQL writes, including the generic registers and writes through a
table name held in a variable (declared with a `// writes:` comment). It fails on a write that is neither the owner's nor a declared
exception, on an exception no longer used, and on a database table without an owner.

While the map was drawn up, three undeclared cross-module writes were removed:
- the MES pump switch wrote `irrigation_pumps` directly, bypassing the ACS interlocks; it now sends the command through `hardware/acs.js`;
- the prototype MES admin routes wrote users and departments; they are read-only now, and writes answer 410 with the ERP AM address;
- the prototype sensor intake `POST /api/mes/sensors/ingest` wrote `micro_climate` and `soil_readings`; it answers 410 and points to `/api/cps/ingest`.

## 7.4 Database migration

**As built.** ✅
- **Baseline.** The whole schema and the demonstration data are one file, `server/database/smartfarm.sql` (34,058 lines).
- **Version table.** The file is organised in six sections, `001_system_foundation` to `006_hardware_backup`. Each is recorded
  with its SHA-256 checksum in `sys_schema_migrations` when the file is imported.
- **Upgrades.** `core/schemaUpgrade.js` creates missing tables, columns and reference rows at server start (idempotent).
- **Before an update.** The installer takes a backup, and an update can be rolled back.

**Done 15 December 2026** (`core/migrations.js`, `server/database/migrations/`, test `migrations_test.ts`): the runner below is built and runs at every server start; `db-setup.js status | migrate` run it by hand. Migrations are SQL files or, when they must look at the data first, JavaScript files. The first one, `007_foreign_keys.js`, adds 231 foreign keys (section 7.3).

**Gap (before).** No code read `sys_schema_migrations` or applied a migration. Changes are made by editing `smartfarm.sql` and
re-importing it, or by the idempotent upgrade, so a destructive change cannot be expressed safely.

**Decision.** R1:
- a migration runner over `server/database/migrations/NNN_name.sql` that uses the existing `sys_schema_migrations` table
  (version, name, checksum) and refuses a changed checksum;
- `smartfarm.sql` stays the baseline (versions 1–6);
- the next schema change is version 7, and the column additions of `schemaUpgrade.js` move into migrations;
- a backup before every destructive migration, as the installer already does before updates.

# 8. Offline-first architecture

## 8.1 Operational model

**As built.** The **farm** is offline-first: nothing needs the internet. Since 15 December 2026 (R4) a **field device** is too, for
the work done in the field. A phone or tablet is registered once while on the farm LAN (MES > Production Daily > Field Work, or
`/mes/field`). It fetches the signed-in user's work for the coming days, and in the field it records order actions (start, pause,
resume, complete), order progress, pest and disease reports, growth surveys and attendance into a queue on the device. The queue
is sent when the connection is back: by itself when the browser reports the connection, every minute while connected, or with
"Synchronise now". The rest of the applications still work online against the farm server.

| Piece | Where |
|---|---|
| Sync API | `server/backend/routes/sync.js` at `/api/sync`: devices, kinds, pull, push, log |
| Operation kinds and replay | `server/backend/core/sync.js`: what a device may record, the endpoint each goes through, validation |
| Device store and queue | `mes/field/fieldSync.ts`: IndexedDB `sf-field` (device key, last pull, operations) |
| Field page | `mes/FieldWork.tsx`; opens by itself, without the MES frame, when the app starts without a server (`AppDef.offline`) |
| App shell offline | `server/frontend/public/field-sw.js`: service worker of `/mes/` (HTTPS or localhost only, see 8.4) |
| Administration | Server console > Security & Users > Offline Devices: devices, withdrawal, synchronisation log |
| Tables | `sys_sync_devices`, `sys_sync_ops` (migration 013), owned by the platform |

## 8.2 Offline data requirements

**Decision (changed in R4).** The plan was to add sync columns (UUID, farm ID, device ID, version, operation ID, tombstone) to
every table a client writes. As built, **no business table changed**. Every operation a device records carries its own UUID
(`op_id`, made on the device), its kind, the time it was recorded and its data. On push the server replays it through the
same REST endpoint the screens use, as the signed-in user, on a private listener on 127.0.0.1 with a secret header. So the
permissions, validation, life-cycle rules, events and audit of that endpoint apply unchanged, and there is one code path per
write. The operation log `sys_sync_ops` (keyed by `op_id`) gives idempotency and the audit trail. The recorded time reaches the
endpoint as `X-Sync-At`; `sync.recordedAt(req)` makes it the time of the record, e.g. `actual_start` of an order started offline
and `reported_at` of progress.

Why: a column set on each table would have meant a second write path per table, with its own validation and permission checks,
for five kinds of record. Reference and planning data stay server-owned; the device only reads them (pull).

| Kind | Endpoint | |
|---|---|---|
| `order.progress` | `POST /api/orders/:id/progress` | quantity, hours, notes |
| `order.action` | `POST /api/orders/:id/start|pause|resume|complete` | pause needs a reason; complete the actual quantity |
| `pest.report` | `POST /api/quality/pests` | field, pest from the catalogue, count, damaged area |
| `growth.survey` | `POST /api/cps/g/r/surveys` | the form is built from the register's own definition |
| `attendance` | `POST /api/erp/hr/r/attendance` | team leaders and HR only (the pull says "not permitted" otherwise) |

Pull answers the user's active orders from yesterday to three days ahead with the actions they may take, the fields, the pest
catalogue and the survey and attendance forms, each through the screens' own endpoint, so a user gets only what they may see.

## 8.3 Conflict management

The server decides, at push time, with the rules of the endpoint. An operation is **applied** (2xx), **rejected** (4xx, with the
endpoint's reason, kept in the device's outbox and in the log), **failed** (the sign-in had expired, so nothing was done; sent again
later) or **unknown** (a server error or no answer: the endpoint may have saved the work before the error, so the device does not send it
again by itself; the person checks with the office and sends it again or discards it). An operation still being applied after 10 minutes
(the server stopped half-way) also becomes unknown. An operation ID is applied at most once: a second push of the same ID answers the
first result, a failed operation is taken up by one push only, and the same ID from another device or another user is refused. A
recorded time earlier than the order's start (someone started it online later) is moved to the start, so an order never ends before it
began. Operations older than `sync.max_age_days` (7) or more than 5 minutes in the future are refused. The log is kept
`sync.keep_days` (180).

| Data type | Target strategy | As built |
|---|---|---|
| Sensor readings | Append-only | ✅ Append-only. A duplicate (same sensor, metric and time) is reported and skipped; rejected values are kept with the reason. |
| Financial transactions | Immutable corrections | 🟡 Cash book entries; a settled year is locked. Corrections inside an open year can be edits (audited). Not offline. |
| Inventory movements | Transactional reconciliation | ✅ Stock ledger in transactions; no negative stock. Not offline. |
| Animal identification | Unique identifiers | — (no livestock) |
| Crop observations | History and versions | ✅ Surveys and pest reports are appended as history, also from devices; never overwritten |
| Production orders | (not in the target table) | ✅ The order life cycle decides: an action no longer allowed (e.g. the leader completed the order while a worker was offline) is refused with the reason; progress only on running orders |
| Attendance | (not in the target table) | ✅ The first record of an employee and day wins; a second one is refused for the office to settle |
| Configuration | Administrator resolution | ✅ Only administrators change settings; every change is audited. Not offline. |
| User profile | Version-based | ✅ Each user has a `version` (migration 016), raised by every change through account management (profile, roles, status, password; not sign-in). The editor and the role matrix send the version they opened; a save on an older one is refused (409, with the current version) instead of overwriting, also when two saves arrive at once. Audited. Not offline. |

The device shows what it recorded with the server's answer. A refused operation can be sent again (as a new operation, e.g. after
the leader reopened an order) or discarded. The device's own view of an order (status, quantity done) includes what still waits
to be sent; the server's answer replaces it at the next pull.

## 8.4 Synchronisation security

| Control | As built |
|---|---|
| Device authentication | ✅ Each device has its own random key (24 bytes), shown once at registration and kept in the device's IndexedDB; the server keeps its SHA-256 and compares in constant time. A withdrawn device gets 403 on pull and push. |
| Authorisation of each operation | ✅ Every operation also needs the user's sign-in, and runs through the endpoint's own permission checks as that user. Operations of another user on a shared device wait for that user's sign-in. |
| Schema validation | ✅ Kind, UUID, recorded time and fields (`core/sync.js`), then the endpoint's validation |
| Duplicate operation IDs | ✅ Applied once; a failed one is taken up by one push only; the same ID from another device or user is refused; after a server error or an interruption the outcome is *unknown* and not repeated automatically |
| Audit trail | ✅ `sys_sync_ops`: device, user, kind, endpoint, recorded and received time, result, reason; plus the endpoint's own audit |
| Encrypted transport | 🟡 HTTPS when the farm turns on R1 HTTPS. Browsers run the service worker (the app opening with no connection) only over HTTPS or on localhost; over plain HTTP the queue still works while the page stays open. |

# 9. AI architecture

## 9.1 AI subsystem

| Target component | As built |
|---|---|
| Model registry | ✅ `model_params` keeps every training run with time, samples, RMSE, SHA-256 and the SmartFarm version; a model card per model in use (section 9.4). |
| Installation manager | 🟡 The Python runtime and wheels come with the installer. The local language model is installed with `ollama pull`. |
| Model validation | ✅ Leave-one-season-out validation (`ml.py`). CPS predictions are reconciled with what is measured later (MAE, MAPE, share inside the range). |
| Inference gateway | 🟡 `core/python.js` (JSON in/out subprocess) and `core/llm.js` |
| Image processing | ❌ |
| Prediction engine | ✅ Growth, yield (factor model, BPNN, ridge, MLP), pest spread, Monte-Carlo scenarios, LP allocation |
| Feature extraction | ✅ `core/growthInput.js`, `core/pestInput.js` |
| Evaluation | ✅ Model analysis screen (CPS), training RMSE (MES decision support) |
| Prediction history | ✅ Daily CPS prediction runs, simulations and recommendations are stored |

## 9.2 AI model families

| Domain | Target | As built |
|---|---|---|
| Pest detection | YOLO | Pest risk from weather, leaf wetness and presence on neighbouring fields; spread simulation. No image detection. |
| Disease identification | EfficientNet, MobileNet | Risk model only |
| Weed detection | YOLO | Weed surveys entered by staff |
| Animal recognition / body condition | YOLO, CNN | — |
| Crop classification | CNN, ViT | — |
| Yield prediction | XGBoost, LightGBM | CPS factor model (live); BPNN (MES); in the trained-model comparison (288 recorded seasons, leave-one-season-out): ridge regression, MLP, random forest and gradient-boosted trees |
| Soil classification | Random Forest | PLS regression of fertility on grade, water holding capacity, organic matter and pH |
| Anomaly detection | Isolation Forest | Rule-based reading validation (range, jump, staleness); sensor health: flat lines, robust z against own history and peers, Kalman smoothing (`/api/cps/sensor-health`) |
| Forecasting | ARIMA, Prophet | Rolling-origin comparison of naive, moving average, SES, Holt, Croston-SBA and ARIMA(1,1,0) per weekly series, with an empirical 80 % interval (`/api/erp/mr/forecast`) |
| Language assistant | Local language model | `qwen2.5:3b` through Ollama writes the model-analysis notes. Every number in a note is checked against the data. |

**Decision.**
- Keep the current models. They match the data the farm has: tabular season records, surveys and sensor time series.
- Tree ensembles are in the trained-model comparison since 15 December 2026 (R6): a random forest and gradient-boosted trees
  written in numpy (`server/analytics/trees.py`), with fixed settings, so no new package enters the offline repository and
  the pinned Python 3.7 keeps working. XGBoost or LightGBM would add speed and features the farm's 288 records do not need.
  On those records gradient boosting has the lowest held-out error (RMSE 0.186 t/ha, against 0.216 for ridge regression).
- Image models wait for labelled images of the farm's own pests, diseases and weeds (R6). A model without such data would produce
  figures that are not grounded in the farm, which this project does not allow.

## 9.3 Inference workflow

| Step | As built |
|---|---|
| 1–3 Receive, validate, preprocess | ✅ Sensor intake validation. Input builders take only recorded data: since 15 December 2026 the MES BPNN uses only inputs known for the current season and states the ones it leaves out. |
| 4 Select model | ✅ Per use: factor model for live predictions, BPNN per input set (fields past tillering or not), trained models for comparison |
| 5 Local inference | ✅ |
| 6 Confidence | ✅ Ranges (P10–P90, factor-model range); training RMSE shown |
| 7 Validation rules | ✅ The language model's numbers are checked; prediction runs are reconciled with measurements |
| 8 Save | ✅ |
| 9 Present | ✅ Every number shows its basis: *measured*, *predicted*, *simulated*, *forecast* or *planned* |
| 10 Verified feedback | ✅ Reconciliation of predictions with later measurements and harvests |

## 9.4 Model governance

| Item | Status |
|---|---|
| Version | ✅ run number, training time and the SmartFarm version that trained it (`model_params.app_version`, migration 014) |
| Dataset provenance | ✅ per card: source table, records, seasons, fields, crops and the range of every input it learned from; a card says when the records changed since the run |
| Training configuration | ✅ stored with the run (tree and network settings, input sets) |
| Evaluation metrics | ✅ RMSE, MAE, MAPE, leave-one-season-out |
| Supported classes / limitations | ✅ stated on the screens (for example the BPNN lists the inputs it cannot use this season) |
| Checksum | ✅ SHA-256 of the stored parameters (`model_params.checksum`), checkable against the database |
| Licence | ✅ per card: the parameters are the farm's; libraries with version and licence (PyTorch, numpy: BSD-3-Clause; Python: PSF-2.0). The local language model's licence is still open (decision) |
| Export | ✅ ONNX (opset 13) of the neural network and the ridge regression, made by `torch.onnx`; before it is handed out the server reads the file back and checks it against the stored model on all recorded seasons. Tree models stay JSON: ONNX keeps tree ensembles in the `ai.onnx.ml` domain, which `torch.onnx` does not write and no runtime on the farm server could check |
| Deployment requirements | ✅ in the README; libraries and licences on each model card |

"Do not train production models automatically from unverified feedback" is met. Retraining is a user action (*Re-train*, *Retrain*)
and learns only from recorded harvests.

**As built (R6).** A model card per stored model (CPS › Model analysis › *Model Cards*; `GET /api/cps/models/cards`,
`server/backend/core/modelCards.js`): purpose, intended use and what it is not for, method and settings, inputs and output, data
and ranges (stored with the training run, with a SHA-256 of its records: any later change marks the card stale), evaluation (held out or on its training data, said plainly), checksum, licences and exports. ONNX download:
`GET /api/cps/models/ml/onnx?model=mlp|ridge` (`server/analytics/onnx_export.py`).

# 10. Hardware integration architecture

## 10.1 Hardware abstraction

| Target component | As built |
|---|---|
| Device registry | ✅ 140 devices with unique ID, type, group, maker, model, serial, firmware, interface, address, `key=value` configuration, interval, location, links, maintenance and calibration |
| Connection manager | ✅ Watchdog every minute: late after 1.5 intervals, offline after 3; communication log for 90 days |
| Protocol / driver manager | ✅ `hardware/drivers.js`: test and write per interface; `GET /api/hw/drivers` lists what each interface can do |
| Adapters: Modbus | ✅ Modbus TCP and Modbus RTU (function codes 1, 3, 4, 5, 6) in `hardware/modbus.js`. RTU goes through a serial-to-Ethernet gateway, one request at a time per gateway. Tested against `server/tools/modbus-sim.js` (TCP and `--rtu`) |
| Reading measurements | ✅ `hardware/poller.js` reads mapped registers (`point.<metric>=input:0:s16*0.1`) of real devices into their CPS sensor through the CPS intake |
| MQTT | ✅ MQTT 3.1.1 client and built-in broker (`hardware/mqtt.js`, `mqttHub.js`): readings in through the CPS intake, ACS commands out with the device's confirmation as feedback, sign-in with user name and password, MQTT over TLS (`mqtts://`) |
| Discovery | ✅ `hardware/discovery.js`, `POST /api/hw/discover`: Modbus TCP hosts on a range or /24 (at most 256), units 1–247 behind an RTU gateway, and MQTT publishers not in the register. It lists what answers; nothing is registered automatically |
| Adapters: HTTP | ✅ JSON readings over HTTP or HTTPS (`hardware/httpDevice.js`): a device whose settings name its readings URL is read at its interval into its CPS sensor, with `json.<metric>=<path>` mappings or the MQTT formats; HTTPS devices with their own certificate are trusted by fingerprint. Devices that post to `/api/cps/ingest` keep doing so |
| Adapters: WebSocket | ✅ JSON readings streamed over a WebSocket (`hardware/wsHub.js`, in the hardware service): one connection per device whose settings name its URL, optional headers and subscription message, at most one stored message a second, reconnection with back-off; `wss` devices with their own certificate trusted by fingerprint |
| Adapters: camera | ✅ Still images (`hardware/camera.js`): a camera with a snapshot URL is tested by fetching one JPEG or PNG, and the server console shows it (`GET /api/hw/devices/{id}/snapshot`). Video streams (RTSP) are not decoded on the server |
| Adapters: TCP | 🟡 Connect test only: a raw TCP device has no common protocol to read |
| Adapters: USB, serial port on this computer, PLC, LoRa, BLE, RFID, GPS | ❌ The test says there is no driver, and how to connect the device where there is a way (a serial-to-Ethernet gateway) |

**Decision.** R3: ~~a driver per interface keyed by the device's `interface`~~ (done), ~~MQTT with a local broker~~ (done), ~~Modbus RTU~~ (done, through a
gateway; tested by `server/tests/drivers_test.ts`). Still open: a COM port of the server itself (needs a native serial module, so a new
dependency and a rebuild per Electron version). ~~Device discovery~~ (done). ~~Moving the hardware loops out of the main server process~~
(done: hardware service process, section 3.3).

## 10.2 Device lifecycle

| Step | Status |
|---|---|
| Discovery | ✅ Search a range for Modbus TCP devices, the units behind an RTU gateway, or unknown MQTT publishers (Devices > Drivers & MQTT > Find devices); the user registers what is found |
| Registration, configuration | ✅ |
| Authentication / pairing | ✅ A key of each device's own (migration 008, 15 December 2026): shown once, kept as a SHA-256 hash, posts for its own sensor only. The shared key `cps.device_key` works while `cps.shared_device_key` = 1. Pairing by discovery is not built. |
| Monitoring, acquisition, validation, storage, alerts, disconnection | ✅ |

## 10.3 Industrial automation and safety

**As built.** ✅ for the IIMS side.
- **One pipeline.** Every command (operator, program, schedule, E-stop, fail-safe) passes through authorisation, validation, safety
  checks, transmission and feedback, and is kept in `acs_commands`, refused ones included.
- **E-stop and fail-safe.** E-stop for one or all controllers, with a reset by `acs_admin` and a reason. Fail-safe values when a
  controller goes offline. Local (hand) override is respected.
- **AI never controls equipment.** CPS recommendations never operate equipment: accepting one only informs the planners.

**Fixed 15 December 2026.** The control loop reloads its cache of controllers and points every 15 s. A reload that read the
database while a command was being applied could put the old value back, so a following command was checked against a stale
output state: a confirmed fan was taken as stopped and the burner refused. Reloads now keep a snapshot only when no write ran
meanwhile, and update the cached objects in place (`hardware/acs.js`).

**Fixed 16 December 2026 (independent review of the pipeline).**
- A command is refused when an output that depends on it does not confirm its own stop (refused, timed out or wrong
  feedback): a booster no longer runs dry because its stop got lost, and a `not_with` pair is never on together.
- A command that was waiting for its feedback when an E-stop latched puts its point back to the safe value at once.
- The dry-running check uses only a reservoir reading of the last 30 min (`acs.reservoir_max_age_min`); an older one counts
  as unknown and the pump is not started.
- A schedule ends at its own start + duration, across midnight too, and at once when it is disabled; a running schedule
  cannot be deleted. A refused start is not followed by an end command.
- Commands left `sent` by a restart of the hardware service are marked failed at start.
- Command numbers stay unique when two controllers start a command at midnight.
- Analogue outputs carry a write scale (migration 018): the raw register value is checked against 0..65535 instead of being
  clamped, the read-back is converted back, and the value kept is the one the device confirmed.
- The MES pump switch needs the ACS control right (`acs_control`) as well as the irrigation screen.

**Gap.** The interlocks are enforced in the IIMS server, and the controllers are simulators. The target requires the **local
controllers** to enforce safety on their own.

**Decision.** This is a deployment requirement for real equipment, not a software change. Every real controller must implement its
interlocks, limits, E-stop and fail-safe in its own logic (PLC). The IIMS checks remain a second line of defence.

# 11. GIS architecture

| Target | As built |
|---|---|
| Leaflet | ✅ Every map is drawn over the farm's bird's-eye photo (1658 × 949 px, about 2 m per pixel), using Leaflet `CRS.Simple`. |
| GeoJSON | ✅ Export in local metres, or WGS84 when the photo corner is georeferenced |
| 3D | ✅ A three.js model generated from the photo and the field outlines |
| PostGIS, GDAL, GeoPackage | ❌ |
| Offline tiles, raster/vector datasets, drone imagery | ❌ One photo; no tiles |
| Coordinate reference systems | 🟡 Pixel CRS plus a corner georeference for export |

**Decision.** *Defer* to R5:
- GDAL import of GeoPackage and Shapefile;
- WGS84/UTM outlines stored beside the pixel outlines;
- local tile pyramids for drone imagery;
- PostGIS when spatial queries are needed.

The pixel CRS remains the display system for the photo.

# 12. Real-time event architecture

**As built.** ✅ internal bus, ✅ WebSocket fed from the bus
- **Delivery to clients.** WebSocket channels deliver events to clients (`realtime.js`). Every committed domain event goes out on
  the channel of the module that emitted it (`core/eventsLive.js`): `mes.order.progress` is sent on `mes.events` as
  `order-progress` with its payload, `event_id` and `type`. An event whose transaction rolls back is never sent, and nothing is sent
  before the commit. Not domain events, and still published directly by their owner: high-rate telemetry (readings, device,
  sensor and controller states on `acs.devices` and `cps.events`), system alerts (security, backup, server start), generic register
  refreshes (`register-changed`) and the audited-change feed.
- **Alarms and notifications (the bell of the four apps).** The bell reads the database, not the WebSocket buffer:
  `GET /api/notifications` (`core/notifications.js`) returns the user's alarms and the recent farm events, filtered by the
  user's rights. The WebSocket only tells the bell to read the list again; telemetry (readings, device states) is neither stored
  in the live buffer nor a reason to reload.
  - *Alarms* are open conditions: CPS alarms (`cps_alarms`, open or acknowledged), unacknowledged serious and critical ACS
    events of the last 7 days (`acs_events`), devices in service that are offline (`iot_devices`), failed or failed-check
    backups of the last 7 days (`sys_backups`) and the sign-in lockouts of the last 24 hours as one alarm (a warning while one
    is in force). Sorted by severity, then time. A CPS or ACS alarm can be acknowledged from the bell by a user with
    `cps_sensors` or `acs_control`; it leaves the bell when its condition clears (CPS) or once acknowledged (ACS).
  - *Farm events* are the latest `sys_events` of the systems the user may open, each turned into a sentence; request lines
    (`POST /…`) are never shown.
  - Checked by `server/tests/notifications_test.ts` (visibility per user, a CPS threshold alarm and an ACS E-stop end to end).
- **Internal event bus** (`server/backend/core/events.js`, migration 010). A module announces what has happened with
  `emit(q, type, payload)` inside its own transaction. The event (ID, type `<module>.<thing>.<what happened>`, source, reference,
  user, time, JSON payload) goes into the outbox table `sys_events` with the same connection, so it exists only if the change commits.
  - *Transactional subscribers* (`on`) run in the same transaction; what they return (warnings) goes back to the emitter, and a
    subscriber that fails rolls the whole change back.
  - *After-commit subscribers* (`after`) are run by a dispatcher once the transaction commits. Each delivery is recorded per event
    and subscriber in `sys_event_deliveries`, so none is made twice, a failure is retried with back-off (5 tries), and what a stop
    left over is delivered after the restart. Events are kept 30 days.
  - *Live watchers* (`live`) see every event once, right after its commit, in memory (no retry): the WebSocket bridge is one.
    Each transaction has its own commit hooks (`q.onCommit`), so events of concurrent transactions never mix.
  - The server console lists the subscribers, pending and given-up deliveries and recent events: `GET /api/system/events`.
- **Events in use.**

| Event | Emitted by | Subscriber (ERP, `erp/events.js`) |
|---|---|---|
| `mes.order.completed` | MES order completion | stock issues, machine logbook and engine hours, quality deviation; in the transaction, warnings back to MES |
| `mes.plan.submitted` | MES annual schedule submitted | a `mes_submitted` line in the ERP plan history; in the transaction |
| `mes.actuals.reported` | MES actual results reported | a `mes_actuals` line in the ERP plan history (in the transaction); the ERP screens are told after commit |

  MES therefore no longer calls ERP code or writes ERP tables for these three; the link `pl_plan_history` ← MES is gone from the
  ownership map (section 7.3). Tested by `server/tests/events_test.ts`.
- **Business events on the bus** (sent to the screens by the bridge): ERP `erp.plan.created|submitted|approved|rejected`,
  `erp.harvest.accepted`, `erp.goods.dispatched|received`, `erp.stock.moved`, `erp.inspection.recorded`, `erp.seed.certified`,
  `erp.work_order.done`, `erp.year.settled`, `erp.payroll.settled`, `erp.land.changed`, `erp.organisation.created`,
  `erp.flood.warning`, `erp.water.low`; MES `mes.orders.issued`, `mes.order.status_changed|progress|delayed|completed`;
  CPS `cps.recommendation.decided` (MES shows an accepted one: `mes/events.js`), `cps.recommendations.refreshed`,
  `cps.prediction.run`, `cps.simulation.recorded`. Tested by `events_test.ts` (also that ERP, MES and CPS code publishes no other
  business event directly) and end to end by `mes_orders_test.js`.
- **Still open.** Event schema versions; the remaining declared links of section 7.3 are not yet events.


# 13. Security architecture

| Item | Status | As built | Roadmap |
|---|---|---|---|
| Password hashing | ✅ | PBKDF2-SHA256, 600,000 rounds (`PASSWORD_ITERATIONS`), 16-byte salt, constant-time comparison, computed off the main thread. An unknown user name costs the same time as a wrong password. Hashes of the earlier form (10,000 rounds) are upgraded at the next login. | done (R1, 15 December 2026) |
| Role-based authorisation | ✅ | Roles, permission keys, menu checks on every route. Account management is no way to more rights: nobody changes their own roles or permissions; a non-administrator grants only permissions it holds (directly, through a role, or added to a role), never the administrator role, and cannot change, reset or approve an administrator's account; the last active administrator cannot be deactivated, unapproved or demoted (since 16 December 2026, after an internal review) | — |
| Session expiry | ✅ | Tokens expire after 12 h. A password change ends the sessions opened before it, on the API and the WebSocket (tokens carry their issue time; `password_changed_at` to the ms, migration 017). The WebSocket makes the same account checks as an API request | — |
| Lockout | ✅ | 5 failures in 30 min → locked (HTTP 423) with an alert. Attempts for one user name are taken one after the other, so attempts sent at once cannot get past the limit; attempts refused while locked do not extend the lock. A wrong password for an account on the older hash costs as long as one for an unknown name. Anyone can still lock a known user name by failing on purpose: that comes with locking by name (a per-address limit is a farm decision) | — |
| Token secret | ✅ | The desktop apps pass a random secret per installation. Without `TOKEN_SECRET` the server makes a random secret at its first start and keeps it in `server/token.secret`; the built-in default is gone. | done (R1, 15 December 2026) |
| Database password | ✅ | Stored with Windows DPAPI by the desktop apps | — |
| HTTPS / TLS on the LAN | ✅ | Opt-in since 15 December 2026. `make-cert.js` makes a certificate with Windows (offline), and `HTTPS_PFX` serves the apps, API and WebSocket over HTTPS / WSS. The desktop apps turn it on in their settings and trust the farm certificate by its SHA-256 fingerprint. | — |
| TLS for MQTT | ✅ | Since 15 December 2026. The built-in broker speaks MQTT over TLS only when *Built-in broker TLS* is on (`hw.mqtt_broker_tls`), with the farm certificate of HTTPS (`HTTPS_PFX`), and shows its SHA-256 fingerprint for the devices. The server connects to `mqtts://` brokers and trusts a farm certificate by its fingerprint (`hw.mqtt_fingerprint`; its own broker automatically), any other by the usual certificate check. Plain MQTT stays the default for devices that cannot do TLS | — |
| Network segmentation | — | Deployment matter: put the controllers on their own network | deployment guide |
| Audit | ✅ | Every change and every login | — |
| Backup protection | 🟡 | SHA-256 manifests, second drive, recovery test; not encrypted. Backup folders are chosen by an administrator and never inside a folder the server publishes; importing a backup made elsewhere and restoring an imported one are for administrators (its SQL runs as the database administrator); when a restore and its roll-back both fail, maintenance stays on | Optional encryption → R1 |
| Signed updates | ❌ | `.sha256` files; no code signing | → R1 |
| Version validation, offline install, administrator authorisation, rollback | ✅ | The installer warns on version change, keeps the previous version and backs up first | — |

# 14. Deployment architecture

| Target | As built |
|---|---|
| 14.1 Standalone | ✅ The "farm server + desktop app" install type on one Windows computer: the app, Node.js, Python with numpy and PyTorch, the server and `smartfarm.sql`, with MariaDB/MySQL (for example XAMPP). |
| 14.2 Small farm | ✅ One farm server plus LAN clients ("desktop app only" installs, or a browser). The server runs while any SmartFarm app on its computer is open. |
| 14.3 Enterprise (headquarters + farms) | ❌ → R5 |

# 15. Backup and recovery architecture

**As built.** ✅ Pure Node backup engine (`server/backend/backup/index.js`).

**Kinds:** database, configuration, application data, or full.

**Each backup set:**
- SHA-256 manifests;
- a copy on a second drive, with both copies checked;
- verification;
- a recovery test into a scratch database.

**Restores:**
- restore with a safety backup first, and automatic rollback on failure;
- schedules, with catch-up of missed runs;
- retention;
- import of sets from external media.

**Gaps:**
- AI models and GIS data are covered only as far as they live in the database or the image folder.

**Recovery objectives** ✅ (`backup/objectives.js`, migration 012, 15 December 2026). Each deployment sets its targets in the server
console; the server checks them every minute and raises an alert when one is missed.

| Objective | Target (setting, default) | Compared with |
|---|---|---|
| RPO, planned | `backup.rpo_target_h`, 24 h | longest gap between enabled database / full schedules in a week (seeded: 24 h) |
| RPO, now | same | age of the last database backup that did not fail verification |
| RTO | `backup.rto_target_min`, 120 min | `backup.rto_allowance_min` (30 min to have the server, MariaDB and the backup drive ready) + database load time measured by the latest recovery test or database restore (`sys_backups.verify_seconds`, `sys_restores`), scaled to the rows of the latest backup |

Measured on the development computer, 15 December 2026: a database restore of about 55,000 rows took 8–10 s, so the estimate is
about 30 min, almost all of it the allowance. A shorter RPO needs more frequent database backups; a farm whose allowance is long
(no spare computer) should keep one. The defaults are starting points: each farm records its own values when it is installed.

# 16. Performance and scalability

**Measured** on the development computer on 14 December 2026: single client on the server computer, demonstration database, repeated
requests.

| Endpoint | Median | 90th percentile | Max |
|---|---|---|---|
| `/api/health` | 4 ms | 8 ms | 9 ms |
| `/api/map` | 18 ms | 35 ms | 37 ms |
| `/api/erp/dashboard` | 98 ms | 215 ms | 290 ms |
| `/api/cps-feed` | 146 ms | 363 ms | 386 ms |
| `/api/cps/dashboard` | 311 ms | 460 ms | 509 ms |
| `/api/cps/summary/yield` | 436 ms | 731 ms | 868 ms |

The common endpoints meet the 500 ms target. The CPS yield summary does not at the 90th percentile, because it computes the field
analysis on every call.

**Load test** (`server/tools/loadtest.js`, 15 December 2026, the same computer). It ran while other programs, including other
builds, used most of the machine's memory, so the figures are conservative.

*10 signed-in clients for 30 s*: 457 requests (14.7/s), no errors.

| Endpoint | Median | 90th percentile | Target met at p90 |
|---|---|---|---|
| `/api/health` | 36 ms | 97 ms | ✅ |
| `/api/map` | 192 ms | 367 ms | ✅ |
| `/api/erp/summary/pl`, `/sfm` | 223–240 ms | 365–392 ms | ✅ |
| `/api/orders` (one month) | 198 ms | 377 ms | ✅ |
| `/api/mes/summary/production` | 416 ms | 713 ms | ❌ |
| `/api/cps-feed` | 709 ms | 945 ms | ❌ |
| `/api/erp/dashboard` | 808 ms | 1,394 ms | ❌ |
| `/api/cps/dashboard` | 1,275 ms | 1,739 ms | ❌ |
| `/api/cps/summary/yield` | 2,159 ms | 2,812 ms | ❌ |
| `/api/system/overview` | 387 ms | 2,925 ms | ❌ |

**Sensor ingestion** (4 device clients posting batches of 200 one-reading records):
- *Before*: 24.5 readings/s. Each record ran the whole intake (sensor, limits, last values, duplicates, insert, status, alarm check,
  MES copy) on its own.
- *After* (15 December 2026): 1,450 readings/s, all stored, no failed batch, which meets the target of 1,000/s. The batch route now
  takes the records of a sensor in one intake and gives the results back per record.

The same work fixed a weakness of the jump check: it compared a new reading with the latest one *received*. A late reading from a
gateway therefore became the reference and switched the check off. It now compares with the latest one *measured*.

**In the browser** (UI walk in Electron, `server/tests/ui_test.ts`, 15 December 2026, the server computer). The time from the click to
the last answer of the page's data, and a fresh load of each app's dashboard while signed in (page = HTML and scripts to the load
event; data = to the last answer). Pages that fetch no data are left out.

| App (user) | Dashboard, fresh load: page / data | Page switch: median / p90 / max | Slowest page |
|---|---|---|---|
| Server console (admin) | 87 / 285 ms | 83 / 211 / 417 ms | Logs |
| ERP (admin) | 73 / 240 ms | 48 / 117 / 173 ms | Planning › 15-Day Plan |
| MES (admin) | 95 / 437 ms | 53 / 84 / 457 ms | Quality › Growth Forecast |
| CPS (admin) | 128 / 343 ms | 105 / 170 / 288 ms | Reports |
| MES (team leader / farmer) | 76–81 / 337–363 ms | 50–51 / 78–93 / 460–486 ms | Quality › Growth Forecast |

The walk checks every run that each dashboard is ready within 3 s (no target is set in the SRS; this one catches a regression).

**Not yet measured:** LAN clients (the test runs on the server computer).

**Dashboards (15 December 2026).** The slow endpoints ran their database queries one after the other, so on a busy machine the
latencies added up. Changed, with the answers checked to be identical before and after:
- **CPS field analysis** (`cps/lib/estimate.js` `context()`, behind the CPS dashboard, summaries, digital twin and feed): its 15
  queries now run at the same time. Measured side by side on the same machine: 0.26–0.82 s instead of 1.8–2.4 s.
- **ERP dashboard**: its sections (key figures, production, utilisation, tasks, alerts) run at the same time. Median 312 → 115–206 ms
  and 90th percentile 965 → 197–701 ms, measured while an installer build was running. Compared for 8 users × 3 date ranges.
- **Server overview**: the drive list (PowerShell) and the Python check, cached for a minute, used to make the request that found the
  cache expired wait for a new process; with several clients, each started its own. Now the cached answer is returned at once and
  one refresh runs in the background.

Then (same day):
- **CPS field analysis, shared:** callers reuse one copy for up to 5 s, and callers that ask during a load wait for that one load.
  Every change made through the API (users and devices) starts a new copy at once (`core/audit` `onChange`), so a saved survey or
  decision shows immediately. Each caller gets its own copy, so one request cannot alter another's data.
- **Standard scenarios of the CPS yield summary (4 × 300 Monte-Carlo runs):** reused for up to 60 s while nothing changed.
- **CPS dashboard and data-source list:** their independent reads run at the same time.

**Load test after these changes** (10 signed-in clients, 30 s, the same computer with about 1.4 GB of memory free): **61.2
requests/s** (was 14.7), no errors. Every endpoint meets the target at the 90th percentile:

| Endpoint | Median | 90th percentile (before) |
|---|---|---|
| `/api/cps/summary/yield` | 180 ms | 319 ms (2,812 ms) |
| `/api/cps/dashboard` | 153 ms | 251 ms (1,739 ms) |
| `/api/cps-feed` | 121 ms | 215 ms (945 ms) |
| `/api/erp/dashboard` | 112 ms | 193 ms (1,394 ms) |
| `/api/system/overview` | 171 ms | 302 ms (2,925 ms) |
| `/api/mes/summary/production` | 239 ms | 356 ms (713 ms) |
| `/api/map`, ERP summaries, orders | 125–175 ms | 189–276 ms |

Single requests: CPS dashboard 82 ms, CPS yield summary 78 ms, sign-in check 6 ms.

# 17. Logging and monitoring

| Log | As built |
|---|---|
| Application / server log | ✅ `logs\server.log` (desktop), server console *Logs* |
| API log | ✅ API statistics (`core/apiStats.js`, console *API & WebSocket*), audit of every change |
| Database log | ✅ Health check with a 3 s limit; slow-query log in `core/db.js` (statements over 500 ms, or `DB_SLOW_MS`, grouped by statement with count, total, maximum and last time; `GET /api/system/slow-queries`, console *Database*) |
| AI inference log | ✅ `ai_inference_log` (migration 015, `core/inferenceLog.js`): every run of the analytics engine and every answer of the local language model, with task, time, result or error and sizes in and out, no inputs, kept 90 days (`GET /api/system/inference-log`, console *Logs → AI Runs*); prediction runs, `ai_notes`, model runs in `model_params` |
| Hardware log | ✅ Device communication log (90 days), `acs_commands`, ACS events and alarms |
| Synchronisation log | ✅ Every push and pull of an offline field device, with applied, conflicting and refused operations (console *Security → Offline Devices*) |
| Security log | ✅ `am_login_history`, lockouts on `system.alerts` |
| Audit log | ✅ `audit_log` |

System health is visible on the server console's dashboard, services, database and security pages.

# 18. Development architecture and repository

| Target folder | Current folder |
|---|---|
| `apps/desktop` | `server/desktop` |
| `apps/web` | `erp/`, `mes/`, `cps/` (screens) and `server/frontend/` (shell, console, build) |
| `apps/android`, `apps/edge` | — |
| `backend/` | `server/backend/` |
| `ai/` | `server/analytics/` |
| `hardware/` | `server/backend/hardware/`, `server/tools/modbus-sim.js` |
| `database/` | `server/database/smartfarm.sql` (sections 001–006; migration runner → R1) |
| `gis/` | `server/assets/farm-aerial.png`, `core/geometry.js` |
| `shared/` | `server/frontend/src/components` (UI kit, theme), `core/` (server) |
| `infrastructure/` | `server/installer/`, `server/tools/build-desktop.js`, `server/vendor/` |
| `tests/` | `server/tests/` |
| `documentation/` | `README.md`, `SAD.md`, `userguide.docx`, `PHDthesis.docx`, `SCIjournal.docx` |

**Decision.** *Keep the layout.* The screens import the shell by relative paths (create-react-app 4 has no import aliases), and the
installer, tests and documents refer to the current paths. A move would bring no function. New parts follow the target names inside
the current layout, for example `server/database/migrations/` (R1) and `server/backend/hardware/adapters/` (R3).

# 19. Quality assurance architecture

| Test kind | As built |
|---|---|
| Unit | ✅ Routing library, analytics self-test |
| API / integration | ✅ ERP, MES, CPS, hardware, backup and system suites (`npm test`: 33 suites; 1,724 checks passed in the full run of 16 December 2026 on the database with the generated demonstration data, none failed) |
| Database | ✅ Through the suites: ledger rules, locks, restore into a scratch database |
| AI model validation | ✅ Leave-one-season-out, prediction reconciliation, number checks of the language model |
| Hardware integration | ✅ Modbus TCP against the test unit; ACS safety pipeline and E-stop |
| Backup and restore | ✅ Backup suite (verification, recovery test, restore, import) |
| Installation / desktop | ✅ Installer test (40 checks), desktop test (51 checks), run on 15 December 2026 |
| Static checks | ✅ Strict TypeScript (`npm run typecheck`) and ESLint (`npm run lint`), both with `npm run check` |
| End-to-end UI | ✅ `ui_test.ts`: Electron signs in through the login form and opens every area and tab of the four apps as admin, a team leader and a farmer; fails on an empty or still-loading page, a console error or a failed API call (about 230 pages) |
| Offline / sync | ✅ `sync_test.ts` (44 checks): registration, keys, withdrawal, pull, push applied once, conflicts, permissions, log, simultaneous pushes (no lock errors), interrupted operations, recorded times before the start |
| Security | 🟡 `security_test.ts` sweeps all operations of the OpenAPI description: each protected one refuses a missing, changed, forged or expired token, and a farmer gets 403 wherever a permission is missing; no stack traces or X-Powered-By. Permission and lockout checks in the other suites. No penetration test by an outside party |
| Independent code review | ✅ Reviews by separate agents that read the code and tried it on the running server, each finding fixed and covered by a check: money and stock, sign-in and backup (15 December 2026); MES orders and plan chain, CPS models and recommendations, the ACS safety pipeline, HR and labour (16 December 2026). Fixed on 16 December: parallel status changes, progress reports, daily generation and plan approval (see transaction management, section 13); completion figures, order dates and assigned workers checked; the 15-day period change no longer deletes plans with derived plans or for people who cannot approve; field states recomputed for each reloaded snapshot; late sensor readings no longer clear alarms; the response horizon and measures bounded; impossible calendar dates refused in every register (they were stored as 0000-00-00); skill grades follow deleted and moved assessments; attendance hours follow the status and the employment period; report periods checked and capped; the ACS items in section 10.3 |
| Performance | ✅ Measured under load (section 16); `perf_test.ts` in the suite: every common endpoint under 500 ms as a single request and at the 90th percentile of a short read load, and the slow-query log |

# 20. Architectural decisions

| Decision | Target | As built | v1.1 decision |
|---|---|---|---|
| Architecture | Modular monolith | Modular monolith | Adopt |
| Android | Native Kotlin | Browser | Defer (R4) |
| Desktop | Electron | Electron 22 | Adopt |
| Web | Next.js | React SPA (CRA 4) + MUI | Adapt |
| Backend | Node.js + Express | Node.js 12 + Express 4 | Adopt |
| AI | Python service | Python subprocess engine | Adopt; service with R6 |
| Main database | PostgreSQL | MariaDB / MySQL | Defer (R5 gate) |
| Local database | SQLite | IndexedDB (field devices) | Browser store until a native app |
| Spatial database | PostGIS | Pixel outlines | Defer (R5) |
| API | REST | REST + OpenAPI 3.0 | Adopt |
| Live communication | WebSocket | WebSocket | Adopt |
| IoT | MQTT + adapters | MQTT, Modbus TCP/RTU, HTTP intake | Adopt |
| GIS | Leaflet + GDAL | Leaflet + three.js | Adopt Leaflet; GDAL in R5 |
| AI inference | ONNX Runtime | PyTorch / pure Python | Defer (R6) |
| Deployment | Local-first | Local-first | Adopt |
| Synchronisation | Explicit LAN sync | Operation push/pull over the LAN | Done (R4) |
| Platform floor (added) | — | Windows 7 SP1 | Decide before R5/R6 |

# 21. Implementation priorities (roadmap)

The target's stages 1–6 are mapped to what exists. Stage 2 (core business platform) and most of stage 3 are built, except livestock.
The roadmap below orders the remaining work. Each step keeps the system working and the tests green; none is a rewrite.

| Step | Content | Why first |
|---|---|---|
| **R1 Hardening** | ~~PBKDF2 rounds raised with rehash on login~~ (done); ~~migration runner on the existing `sys_schema_migrations`~~ (done); ~~foreign keys after an orphan check~~ (done, migration 007); ~~no default token secret~~ (done); ~~per-device keys~~ (done, migration 008); ~~HTTPS/WSS with a local certificate~~ (done, browsers and desktop apps); ~~OpenAPI description~~ (done); code-signed installers; optional backup encryption; ~~licence inventory~~ (done); ~~load test~~ (done); ~~RPO/RTO per deployment~~ (done: targets per farm, checked against schedules and measured restores) | Closes the integrity and security gaps without changing behaviour |
| **R2 Module boundaries** | ~~Table ownership~~ (done, with a test); ~~writes through the owner's library~~ (done); ~~outbox-backed internal event bus; hooks become subscribers~~ (done, section 12); ~~WebSocket fed from the bus~~ (done) | Precondition for services and sync |
| **R3 Hardware adapters** | ~~Driver per interface; Modbus TCP and RTU; Modbus readings into CPS; local MQTT broker and adapter; discovery; HTTP, WebSocket and camera adapters~~ (done); ~~hardware service split from the main process~~ (done); serial port of the server itself (needs a native module: decision) | Real devices beyond Modbus TCP |
| **R4 Offline clients** | ~~Operation IDs and an operation log instead of sync fields on each table (section 8.2)~~ (done, migration 013); ~~sync API with per-kind conflict policies (section 8.3)~~ (done); ~~offline web client with IndexedDB and a service worker~~ (done, MES Field Work); native Android when device features (camera AI, RFID) are needed | Field work outside LAN coverage |
| **R5 Data platform and scope** | Gate: multi-farm or real geodata. Then PostgreSQL + PostGIS migration, GDAL import, georeferenced outlines, drone imagery tiles; headquarters synchronisation hub; crop stage models as data; livestock domain | Worldwide and enterprise scope |
| **R6 Intelligence** | ~~Model cards (version, data range, checksum, licence)~~ (done, migration 014); ~~tree-ensemble yield models in the comparison~~ (done, numpy); ~~ONNX export for inference~~ (done: network and ridge); image models when labelled farm images exist; AI inference service | Needs the platform floor decision and real image data |

**Gate before R5/R6:** decide whether Windows 7 SP1 support can end. The newer runtimes those steps need do not run on it.

# 22. Architectural acceptance criteria

| # | Criterion | Status |
|---|---|---|
| 1 | All three platforms use the common business platform | 🟡 Windows and Web share one platform; Android uses the web apps |
| 2 | Installed and operated without internet | ✅ |
| 3 | All primary data stored locally | ✅ |
| 4 | Android devices create and retain offline records | ✅ in the browser (MES Field Work: IndexedDB queue; the app itself offline over HTTPS); no native app |
| 5 | Disconnected farms continue operating | ✅ for a single farm (no headquarters link exists) |
| 6 | Synchronisation preserves integrity | ✅ for field devices: operations applied once, through the endpoints' own rules, refusals kept with the reason (section 8.3) |
| 7 | AI models execute locally | ✅ |
| 8 | Hardware adapters independent of business modules | ✅ Business modules never call drivers; the drivers sit behind one interface in the hardware service process (R3) |
| 9 | GIS datasets work offline | ✅ for the photo base map; other datasets with R5 |
| 10 | Critical operations auditable | ✅ |
| 11 | Backup and recovery tested | ✅ Automated backup suite and recovery test |
| 12 | Modular expansion | ✅ Table ownership is tested and modules react to each other through domain events (R2) |

# 23. Conclusion

SmartFarm IIMS 1.0.0 already follows the core of the target architecture:
- a local-first modular monolith on Node.js and Express;
- Electron desktop apps;
- local Python AI;
- Leaflet GIS;
- WebSocket updates;
- a strict safety boundary for control;
- tested backup and recovery.

It runs one farm completely without the internet.

The gaps are of three kinds:
1. **Hardening** of the existing system (R1–R2).
2. **New capabilities** that the target expects: hardware adapters and MQTT, offline clients and synchronisation (R3–R4).
3. **Scope** beyond one seed farm: PostgreSQL/PostGIS, multi-farm, livestock, image AI (R5–R6). These depend on the platform floor
   and on real data.

The roadmap reaches the target by extending the working system step by step, keeping the tests green, rather than by rebuilding it.

**Final architectural principle:** SmartFarm IIMS remains a fully functional agricultural system when the internet, cloud services
and external connectivity are completely unavailable. This holds for the farm server and its LAN and, since R4, for field
work on phones and tablets outside LAN coverage; the other screens still need the LAN.
