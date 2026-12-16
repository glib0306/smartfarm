"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.appInfo = exports.appKind = exports.KINDS = void 0;
// Which of the four SmartFarm desktop apps this is: SmartFarm ERP, MES, CPS or Server. One desktop source builds all four;
// tools/build-desktop.js writes "smartfarmApp" into each app's package.json. In development: SMARTFARM_APP=erp|mes|cps|server
// (npm run desktop -- defaults to the server app).
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
exports.KINDS = ['erp', 'mes', 'cps', 'server'];
const INFO = {
    erp: { name: 'SmartFarm ERP', about: 'Seed farm resource planning: crops, seasons, plans, purchasing, sales, finance.', start: '/erp/', color: '#2563eb' },
    mes: { name: 'SmartFarm MES', about: 'Seed production execution: annual to 5-day plans, work orders, daily reports, quality.', start: '/mes/', color: '#1f9d4c' },
    cps: { name: 'SmartFarm CPS', about: 'Cyber-physical farm: sensors, crop growth, models and the farm map.', start: '/cps/', color: '#7c3aed' },
    server: { name: 'SmartFarm Server', about: 'The farm server console: users, devices, backups, system settings.', start: '/', color: '#0d9488' }
};
function fromPackage() {
    try {
        return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).smartfarmApp;
    }
    catch (e) {
        return undefined;
    }
}
function appKind() {
    const k = String(process.env.SMARTFARM_APP || fromPackage() || 'server').toLowerCase();
    return exports.KINDS.indexOf(k) >= 0 ? k : 'server';
}
exports.appKind = appKind;
function appInfo(kind = appKind()) { return { kind, ...INFO[kind] }; }
exports.appInfo = appInfo;
