// Virtual demonstration data, labour and farming equipment (SRS 3.3 HR, 3.8 FEM): the employee profiles (photo, education,
// career, family, social insurance), welfare measures, more training sessions with attendees, labour safety records of 2025,
// acquisition requests, the draught animals of the work teams and the inspection committee's records. Everything is derived
// from the employees, households, units, machines and work orders of smartfarm.sql; only the random generator of ctx is used.
'use strict';
var zlib = require('zlib');

var FARM = 'SmartFarm Seed Farm'; // the organisation of the current position, as the profile page names it

// ------------------------------------------------------------------ small PNG portraits (a JPEG / PNG / WebP data URL is what PUT /photo accepts)
var CRC = (function () {
  var t = [];
  for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t.push(c >>> 0); }
  return t;
})();
function crc32(buf) { var c = 0xFFFFFFFF; for (var i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function chunk(type, data) {
  var len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  var td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  var crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
/** an indexed-colour PNG of size x size; pix(x, y) gives the palette index */
function png(size, palette, pix) {
  var raw = Buffer.alloc((size + 1) * size);
  for (var y = 0; y < size; y++) { raw[y * (size + 1)] = 0; for (var x = 0; x < size; x++) raw[y * (size + 1) + 1 + x] = pix(x, y); }
  var ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 3; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  var plte = Buffer.from([].concat.apply([], palette));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('PLTE', plte),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function hex(h) { return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; }
/** a head-and-shoulders portrait on a plain studio background (an ID-card style placeholder photo) */
function portrait(ctx, female) {
  var bg = ctx.pick(['#cfdbe6', '#d9e4d3', '#e5ddd0', '#d6d3e3', '#dfe3e6', '#c9d8d4']);
  var skin = ctx.pick(['#e8c4a0', '#dcb38f', '#d2a47c', '#eccbaa']);
  var hair = ctx.pick(['#1e1b18', '#2b2420', '#3a2f28', '#262626']);
  var shirt = ctx.pick(['#2f4a6b', '#3d5a3a', '#5b4636', '#44475a', '#6b2f2f', '#2e5e63', '#55606b']);
  var collar = '#f2f2f2';
  var S = 96, cx = 48;
  var img = png(S, [hex(bg), hex(skin), hex(hair), hex(shirt), hex(collar)], function (x, y) {
    var dx = x - cx;
    // shoulders: an ellipse rising from the bottom edge
    var sh = (dx * dx) / (40 * 40) + ((y - 104) * (y - 104)) / (34 * 34) <= 1;
    // neck
    var neck = Math.abs(dx) <= 8 && y >= 52 && y <= 76;
    var collarV = y >= 70 && y <= 82 && Math.abs(dx) <= 13 - (y - 70) && Math.abs(dx) >= 2;
    // head
    var hd = (dx * dx) / (17 * 17) + ((y - 42) * (y - 42)) / (21 * 21) <= 1;
    var hairTop = (dx * dx) / (19 * 19) + ((y - 39) * (y - 39)) / (23 * 23) <= 1 && y <= 30 - Math.floor(Math.abs(dx) / 5);
    var hairLong = female && (dx * dx) / (21 * 21) + ((y - 44) * (y - 44)) / (27 * 27) <= 1 && Math.abs(dx) >= 14 && y <= 64;
    if (hairTop) return 2;
    if (hd) return 1;
    if (hairLong) return 2;
    if (sh) return collarV ? 4 : 3;
    if (neck) return 1;
    return 0;
  });
  return 'data:image/png;base64,' + img.toString('base64');
}

// ------------------------------------------------------------------ names in the style of the hand-written data ("Jong Su")
var SURNAMES = ['Kim', 'Ri', 'Pak', 'Choe', 'Jong', 'Kang', 'Han', 'Hwang', 'Ryu', 'Yun', 'Jang', 'So', 'Song', 'Mun', 'O', 'Paek', 'Jo', 'Sin'];
var MALE = ['Chol', 'Hyok', 'Gwang', 'Su', 'Nam', 'Il', 'Jin', 'Song', 'Myong', 'Ho', 'Guk', 'Bom', 'Yong', 'Chan', 'Sok'];
var FEMALE = ['Ok', 'Hui', 'Sun', 'Hyang', 'Mi', 'Gyong', 'Yong', 'Un', 'Ae', 'Jong', 'Rim', 'Hwa', 'Ran', 'Sil'];
function given(ctx, g) { return ctx.pick(g === 'F' ? FEMALE : MALE); }

module.exports = async function (ctx) {
  var T = ctx.TODAY, Y = +T.slice(0, 4);
  function d10(v) { return v instanceof Date ? ctx.fmtDate(new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()))) : v ? String(v).slice(0, 10) : null; }
  function yearOf(s) { return +String(s).slice(0, 4); }
  function ageAt(birth, day) { var a = yearOf(day) - yearOf(birth); return String(day).slice(5) < String(birth).slice(5) ? a - 1 : a; }
  function minD(a, b) { return a < b ? a : b; }
  function maxD(a, b) { return a > b ? a : b; }
  function dateIn(a, b) { return ctx.addDays(a, ctx.int(0, Math.max(0, ctx.daysBetween(a, b)))); }
  function ymd(y, m, d) { return y + '-' + ctx.pad(m) + '-' + ctx.pad(d); }
  function money(v) { return Math.round(v * 100) / 100; }
  function phone() { return '0312-' + ctx.int(1000, 9999); }

  var emps = (await ctx.q('SELECT e.*, d.name AS dept_name, d.code AS dept_code FROM hr_employees e JOIN departments d ON d.id = e.department_id ORDER BY e.id'))
    .map(function (e) { e.birth_date = d10(e.birth_date); e.hire_date = d10(e.hire_date); return e; });
  var depts = await ctx.q('SELECT * FROM departments ORDER BY id');
  var deptById = {}; depts.forEach(function (d) { deptById[d.id] = d; });
  var households = await ctx.q('SELECT * FROM hr_households ORDER BY id');
  var users = await ctx.q('SELECT id, full_name FROM users');
  var empByUser = {}; emps.forEach(function (e) { if (e.user_id) empByUser[e.user_id] = e; });
  var empById = {}; emps.forEach(function (e) { empById[e.id] = e; });
  // the employee erp_gap_test.ts takes first (the first active one of the directory) gets a pension there: none here
  var firstInDir = (await ctx.q("SELECT e.id FROM hr_employees e JOIN departments d ON d.id = e.department_id WHERE e.status = 'active' ORDER BY d.sort_order, e.full_name LIMIT 1"))[0];
  var noPension = firstInDir ? firstInDir.id : 0;
  function byDept(id, filter) { return emps.filter(function (e) { return e.department_id === id && (!filter || filter(e)); }); }
  function surnameOf(e) {
    var w = e.full_name.split(' ')[0];
    if (SURNAMES.indexOf(w) >= 0) return w;
    if (!e._sur) e._sur = ctx.pick(SURNAMES); // employees recorded under their role ("Farm Director")
    return e._sur;
  }
  // role of the employee for schooling and earlier jobs
  function roleOf(e) {
    var n = e.full_name, p = e.position;
    if (/Director|Planner|Division Head/.test(n) || /Division head|director|planner/i.test(p)) return 'manager';
    if (n === 'Chief Agronomist') return 'agronomist';
    if (n === 'Seed Quality Inspector') return 'inspector';
    if (n === 'Farm Auditor' || n === 'Chief Accountant') return 'finance';
    if (n === 'Labour Officer') return 'labour';
    if (n === 'Chief Storekeeper') return 'store';
    if (n === 'Security Officer') return 'security';
    if (n === 'Pump & Greenhouse Operator') return 'electric';
    if (p === 'Team leader') return e.dept_code === 'MACH' ? 'leader_mach' : e.dept_code === 'IRR' ? 'leader_irr' : 'leader';
    if (p === 'Machine operator') return 'operator';
    if (p === 'Irrigation technician') return 'irrigation';
    if (p === 'Seasonal worker') return 'seasonal';
    return 'worker';
  }
  emps.forEach(function (e) { e.role = roleOf(e); });

  // ================================================================ photos
  var photos = emps.map(function (e) {
    var day = maxD(e.hire_date, '2026-03-02') === e.hire_date ? ctx.addDays(e.hire_date, ctx.int(1, 6)) : dateIn('2026-03-02', '2026-03-13');
    return { employee_id: e.id, image: portrait(ctx, e.gender === 'F'), updated_at: ctx.at(minD(day, T), 9, 16) };
  });
  await ctx.add('hr_employee_photos', photos);

  // ================================================================ education (all of it finished before the hire)
  var EDU = {
    manager: [['bachelor', 'University of Agriculture', 'Agronomy', 4]],
    agronomist: [['bachelor', 'University of Agriculture', 'Agronomy', 4], ['master', 'Academy of Agricultural Science', 'Plant breeding and seed science', 2]],
    inspector: [['bachelor', 'University of Agriculture', 'Seed science', 4]],
    finance: [['bachelor', 'University of Economics', 'Accounting', 4]],
    labour: [['college', 'Provincial College of Economics', 'Labour administration', 3]],
    store: [['college', 'Provincial College of Commerce', 'Logistics and warehousing', 3]],
    security: [['vocational', 'County Vocational School', 'Fire safety and security', 2]],
    electric: [['vocational', 'County Vocational School', 'Electrical fitting', 2]],
    leader: [['college', 'Provincial Agricultural College', 'Crop production', 3]],
    leader_mach: [['vocational', 'Agricultural Machinery Vocational School', 'Tractor and combine operation', 2], ['college', 'Provincial Agricultural College', 'Agricultural mechanisation', 3]],
    leader_irr: [['college', 'Provincial College of Water Resources', 'Irrigation and drainage', 3]],
    operator: [['vocational', 'Agricultural Machinery Vocational School', 'Tractor and combine operation', 2]],
    irrigation: [['vocational', 'County Vocational School', 'Electrical fitting', 2], ['college', 'Provincial College of Water Resources', 'Irrigation and drainage', 3]],
    worker: [['vocational', 'County Agricultural Vocational School', 'Crop production', 2]],
    seasonal: []
  };
  var MGR_FIELD = { 'Chief Planner': 'Agricultural economics', 'Technical Division Head': 'Agricultural mechanisation' };
  var AWARD = { vocational: 'Vocational certificate', college: 'College diploma', bachelor: 'Bachelor of Agricultural Science', master: 'Master of Agricultural Science' };
  var SCHOOLS = ['Farm Primary School', 'Hamlet Primary School No. 2', 'County Primary School'];
  var SEC = ['County Secondary School No. 1', 'County Secondary School No. 3', 'Farm Secondary School', 'Riverside Secondary School'];
  var edu = [];
  emps.forEach(function (e) {
    var by = yearOf(e.birth_date);
    var last = +e.hire_date.slice(5, 7) >= 8 ? yearOf(e.hire_date) : yearOf(e.hire_date) - 1; // the last school year that ended before the hire
    var rows = [];
    if (ctx.chance(0.3)) rows.push({ level: 'primary', institution: ctx.pick(SCHOOLS), field_of_study: null, from_year: by + 6, to_year: by + 10, award: null, result: null, notes: null });
    rows.push({ level: 'secondary', institution: ctx.pick(SEC), field_of_study: null, from_year: by + 10, to_year: by + 16, award: 'Secondary school certificate', result: ctx.pick(['Graduated', 'Good', 'Very good']), notes: null });
    var plan = EDU[e.role].slice();
    if (e.role === 'worker' && ctx.chance(0.55)) plan = [];
    if (e.role === 'irrigation') plan = [ctx.pick(plan)];
    var y = by + 16;
    plan.forEach(function (p) {
      var start = y + (ctx.chance(0.35) ? ctx.int(1, 3) : 0); // some worked or served first
      if (start + p[3] > last) return;
      var field = e.role === 'manager' && MGR_FIELD[e.full_name] ? MGR_FIELD[e.full_name] : p[2];
      rows.push({ level: p[0], institution: p[1], field_of_study: field, from_year: start, to_year: start + p[3],
        award: p[0] === 'bachelor' || p[0] === 'master' ? AWARD[p[0]] + ' (' + field + ')' : AWARD[p[0]],
        result: ctx.pick(p[0] === 'master' || p[0] === 'bachelor' ? ['Good', 'Excellent', 'With distinction'] : ['Satisfactory', 'Good', 'Very good', 'Excellent']),
        notes: p[0] === 'master' ? 'Thesis on seed purity in hybrid rice lines' : null });
      y = start + p[3];
    });
    e.eduEnd = y; // year the last school ended
    rows.forEach(function (r) { edu.push(Object.assign({ employee_id: e.id }, r)); });
  });
  await ctx.add('hr_education', edu);

  // ================================================================ career: earlier employers, then the positions on this farm
  var EXT = {
    manager: [['Seed Research Institute', 'Research assistant', 'Rice breeding laboratory'], ['County Machine Tractor Station', 'Engineer', 'Workshop'], ['County Agricultural Management Committee', 'Agronomist', 'Crop department']],
    agronomist: [['Seed Research Institute', 'Research assistant', 'Seed testing laboratory']],
    inspector: [['State Seed Inspection Agency', 'Seed inspector', 'County office']],
    finance: [['County Agricultural Management Committee', 'Accountant', 'Finance section'], ['County Audit Office', 'Assistant auditor', null]],
    labour: [['County Labour Office', 'Labour clerk', 'Labour allocation']],
    store: [['County Grain Procurement Office', 'Storekeeper', 'Grain store']],
    security: [['County Fire Brigade', 'Fire fighter', null]],
    electric: [['Provincial Power Distribution', 'Electrician', 'Rural lines']],
    leader: [['Taesong Cooperative Farm', 'Farm worker', 'Rice work team'], ['Sinhung Cooperative Farm', 'Sub-work-team leader', 'Work team 3']],
    leader_mach: [['County Machine Tractor Station', 'Tractor driver', 'Tractor brigade']],
    leader_irr: [['County Irrigation Management Office', 'Pump station attendant', 'East canal']],
    operator: [['County Machine Tractor Station', 'Tractor driver', 'Tractor brigade'], ['County Transport Company', 'Truck driver', 'Freight']],
    irrigation: [['County Irrigation Management Office', 'Pump station attendant', 'East canal'], ['Provincial Power Distribution', 'Electrician', 'Rural lines']],
    worker: [['Sinhung Cooperative Farm', 'Farm worker', 'Rice work team'], ['Taesong Cooperative Farm', 'Farm worker', 'Vegetable team'], ['County Vegetable Farm', 'Vegetable grower', null], ['Provincial Orchard Farm', 'Orchard worker', null]],
    seasonal: [['Sinhung Cooperative Farm', 'Seasonal farm hand', null], ['County Livestock Farm', 'Stockman', null], ['County Vegetable Farm', 'Seasonal picker', null], ['Taesong Cooperative Farm', 'Farm worker', null]]
  };
  var DUTIES = {
    'Farm worker': 'Transplanting, weeding and harvest work in the sub-team', 'Sub-work-team leader': 'Led a sub-team of 12; plans and work-point records',
    'Vegetable grower': 'Greenhouse cabbage and cucumber', 'Orchard worker': 'Pruning and apple harvest', 'Seasonal farm hand': 'Transplanting and harvest seasons',
    'Stockman': 'Feeding and care of the cattle herd', 'Seasonal picker': 'Vegetable harvest', 'Agronomist': 'Crop plans and field surveys of the county farms',
    'Research assistant': 'Field trials and laboratory tests', 'Engineer': 'Repair planning of the tractor fleet', 'Seed inspector': 'Field and laboratory seed certification',
    'Accountant': 'Ledgers and settlements of the county farms', 'Assistant auditor': 'Audits of cooperative farms', 'Labour clerk': 'Labour allocation and records',
    'Storekeeper': 'Receipt and issue of grain', 'Fire fighter': 'Fire prevention and rescue', 'Electrician': 'Low-voltage lines and transformer stations',
    'Tractor driver': 'Ploughing, puddling and haulage', 'Truck driver': 'Freight haulage', 'Pump station attendant': 'Operation of the canal pumps'
  };
  var CUR_DUTIES = {
    manager: 'Management of the unit, production plans and reporting', agronomist: 'Cultivation techniques, field surveys and seed production plans',
    inspector: 'Field and laboratory inspection of the seed lots', finance: 'Accounts, settlements and internal control', labour: 'Labour records, attendance and remuneration',
    store: 'Stores, issues and stock records', security: 'Guarding, fire safety and access', electric: 'Pumps, greenhouse climate and power supply',
    leader: 'Leads the work team: daily assignments, work points and field records', leader_mach: 'Leads the machinery team: assignments, maintenance and fuel',
    leader_irr: 'Leads the irrigation and power team: pumps, canals and power lines', operator: 'Operation and daily care of tractors and combines',
    irrigation: 'Pumps, gates and irrigation schedules', worker: 'Field work in the seed fields: transplanting, roguing, harvest', seasonal: 'Transplanting and harvest seasons'
  };
  var EARLIER = { manager: 'Agronomist', leader: 'Seed farm worker', leader_mach: 'Machine operator', leader_irr: 'Irrigation technician', agronomist: 'Agronomist' };
  var LEAVE_LAST = ['Recruited by the seed farm', 'Transferred to the seed farm', 'Moved with the family', 'Assigned by the county labour office'];
  var LEAVE_MID = ['Contract ended', 'Moved with the family', 'Offered a better position', 'Unit closed'];
  var career = [];
  emps.forEach(function (e) {
    var start = ymd(e.eduEnd, 7, 1);
    start = ctx.addDays(start, ctx.int(20, 90));
    var endExt = ctx.addDays(e.hire_date, -ctx.int(3, 30));
    var pool = EXT[e.role];
    var rows = [];
    var gap = ctx.daysBetween(start, endExt);
    if (gap > 200 && pool.length) {
      var n = gap > 2500 && pool.length > 1 ? 2 : 1;
      var orgs = ctx.shuffle(pool).slice(0, n).sort(function (a, b) { return pool.indexOf(a) - pool.indexOf(b); }); // the junior post first
      var cut = n === 2 ? ctx.addDays(start, Math.round(gap * ctx.num(0.35, 0.65))) : endExt;
      orgs.forEach(function (o, i) {
        var a = i === 0 ? start : ctx.addDays(cut, ctx.int(10, 40));
        var b = i === n - 1 ? endExt : cut;
        if (b <= a) return;
        rows.push({ employee_id: e.id, kind: 'external', from_date: a, to_date: b, organisation: o[0], position: o[1], unit: o[2],
          duties: DUTIES[o[1]] || null, leaving_reason: i === n - 1 ? ctx.pick(LEAVE_LAST) : ctx.pick(LEAVE_MID) });
      });
    }
    // this farm: an earlier position (promotion) or another team (transfer) for the long-serving, then the current one
    var curFrom = e.hire_date;
    var years = ctx.daysBetween(e.hire_date, T) / 365;
    if (EARLIER[e.role] && years > 4 && ctx.chance(0.85)) {
      curFrom = ctx.addDays(e.hire_date, Math.round(365 * ctx.num(1.5, Math.min(8, years - 1))));
      var unit = /leader/.test(e.role) ? e.dept_name : e.department_id === 1 ? 'Rice Seed Division' : e.dept_name;
      rows.push({ employee_id: e.id, kind: 'internal', from_date: e.hire_date, to_date: ctx.addDays(curFrom, -1), organisation: FARM, position: EARLIER[e.role], unit: unit,
        duties: CUR_DUTIES[e.role === 'manager' ? 'agronomist' : e.role === 'leader' ? 'worker' : e.role === 'leader_mach' ? 'operator' : e.role === 'leader_irr' ? 'irrigation' : e.role],
        leaving_reason: 'Promoted to ' + e.position.toLowerCase() });
    } else if ((e.role === 'worker' || e.role === 'operator') && years > 6 && ctx.chance(0.35)) {
      var others = depts.filter(function (d) { return d.org_type === 'workteam' && d.crop && d.id !== e.department_id; });
      curFrom = ctx.addDays(e.hire_date, Math.round(365 * ctx.num(2, years - 2)));
      rows.push({ employee_id: e.id, kind: 'internal', from_date: e.hire_date, to_date: ctx.addDays(curFrom, -1), organisation: FARM, position: e.position,
        unit: e.role === 'operator' ? 'Machinery Team' : ctx.pick(others).name, duties: CUR_DUTIES[e.role], leaving_reason: 'Transferred to ' + e.dept_name });
    }
    rows.push({ employee_id: e.id, kind: 'internal', from_date: curFrom, to_date: null, organisation: FARM, position: e.position, unit: e.dept_name,
      duties: CUR_DUTIES[e.role], leaving_reason: null });
    rows.forEach(function (r) { career.push(r); });
  });
  await ctx.add('hr_career', career);

  // ================================================================ family
  var KID_JOBS = [['Farm worker', 'Sinhung Cooperative Farm'], ['Soldier', 'Military service'], ['Nurse', 'County hospital'], ['Teacher', 'County Secondary School No. 3'],
    ['Factory worker', 'County food factory'], ['Driver', 'County Transport Company']];
  var SPOUSE_JOBS = [['Farm worker', 'Sinhung Cooperative Farm'], ['Teacher', 'Farm Secondary School'], ['Nurse', 'Farm clinic'], ['Kindergarten teacher', 'Farm kindergarten'],
    ['Factory worker', 'County food factory'], ['Clerk', 'County post office'], ['Home duties', null], ['Shop assistant', 'Farm shop']];
  var family = [];
  var youngKids = []; // { employee, child birth } for childcare and maternity
  // the first employee of a household whose head is not employed: the head is that employee's spouse
  var headSpouse = {};
  households.forEach(function (hh) {
    var members = emps.filter(function (e) { return e.household_id === hh.id; });
    if (!members.length || members.some(function (e) { return e.full_name === hh.head_name; })) return;
    headSpouse[members[0].id] = hh.head_name;
  });
  emps.forEach(function (e) {
    var age = ageAt(e.birth_date, T);
    var sur = surnameOf(e);
    var rows = [];
    var spouseSur = null;
    var married = headSpouse[e.id] || (age >= 27 && ctx.chance(age >= 35 ? 0.88 : 0.6));
    var otherG = e.gender === 'F' ? 'M' : 'F';
    if (married) {
      var sName = headSpouse[e.id] || (ctx.pick(SURNAMES.filter(function (s) { return s !== sur; })) + ' ' + given(ctx, otherG));
      spouseSur = sName.split(' ')[0];
      var sAge = age + (e.gender === 'F' ? ctx.int(0, 4) : -ctx.int(0, 4));
      var sb = ymd(yearOf(T) - sAge - 1, ctx.int(1, 12), ctx.int(1, 28));
      var job = sAge >= 62 ? ['Retired', null] : ctx.pick(SPOUSE_JOBS);
      rows.push({ full_name: sName, relation: 'spouse', birth_date: sb, occupation: job[0], workplace: job[1], phone: ctx.chance(0.7) ? phone() : null,
        same_household: 1, dependent: job[0] === 'Home duties' || job[0] === 'Retired' ? 1 : 0, notes: headSpouse[e.id] ? 'Head of the household' : null });
      // children: born when the employee was 24 .. 36, none in the future
      var kids = ctx.int(0, age >= 30 ? 3 : 1);
      var kidSur = e.gender === 'F' ? spouseSur : sur;
      var kb = ctx.addDays(e.birth_date, Math.round(365.25 * ctx.num(24, 30)));
      for (var k = 0; k < kids && rows.length < 4; k++) {
        if (kb > ctx.addDays(T, -60)) break;
        var kAge = ageAt(kb, T);
        var g = ctx.chance(0.5) ? 'M' : 'F';
        var occ, wp, same = 1, dep = kAge < 18 ? 1 : 0;
        if (kAge < 6) { occ = 'Pre-school'; wp = 'Farm kindergarten'; }
        else if (kAge < 10) { occ = 'Pupil'; wp = 'Farm Primary School'; }
        else if (kAge < 17) { occ = 'Pupil'; wp = 'Farm Secondary School'; }
        else if (kAge < 21 && ctx.chance(0.5)) { occ = 'Student'; wp = ctx.pick(['Provincial Agricultural College', 'University of Agriculture', 'Provincial Medical College']); same = 0; dep = 1; }
        else { var kj = ctx.pick(KID_JOBS); occ = kj[0]; wp = kj[1]; same = kj[0] === 'Soldier' || ctx.chance(0.5) ? 0 : 1; }
        rows.push({ full_name: kidSur + ' ' + given(ctx, g), relation: 'child', birth_date: kb, occupation: occ, workplace: wp,
          phone: kAge >= 18 && ctx.chance(0.5) ? '0311-' + ctx.int(1000, 9999) : null, same_household: same, dependent: dep, notes: null });
        if (kAge < 6) youngKids.push({ e: e, birth: kb });
        kb = ctx.addDays(kb, Math.round(365.25 * ctx.num(2, 5)));
      }
    }
    // a parent: younger employees, or one living with them
    if (rows.length < 4 && (age < 45 ? ctx.chance(0.65) : ctx.chance(0.2))) {
      var pg = ctx.chance(0.5) ? 'M' : 'F';
      var pAge = age + ctx.int(23, 33);
      if (pAge <= 88) {
        var pName = pg === 'M' ? sur + ' ' + given(ctx, 'M') : ctx.pick(SURNAMES) + ' ' + given(ctx, 'F');
        var living = !married || ctx.chance(0.35);
        rows.push({ full_name: pName, relation: pg === 'M' ? 'father' : 'mother', birth_date: ymd(yearOf(T) - pAge - 1, ctx.int(1, 12), ctx.int(1, 28)),
          occupation: pAge >= 60 ? 'Retired' : ctx.pick(['Farm worker', 'Factory worker']), workplace: pAge >= 60 ? null : 'Sinhung Cooperative Farm',
          phone: living ? null : '0312-' + ctx.int(1000, 9999), same_household: living ? 1 : 0, dependent: living && pAge >= 65 ? 1 : 0,
          notes: pAge >= 75 && living ? 'Needs care at home' : null });
      }
    }
    // a sibling for some of the single ones
    if (!married && rows.length < 3 && ctx.chance(0.5)) {
      var bAge = Math.max(14, age + ctx.int(-6, 6));
      rows.push({ full_name: sur + ' ' + given(ctx, ctx.chance(0.5) ? 'M' : 'F'), relation: 'sibling', birth_date: ymd(yearOf(T) - bAge - 1, ctx.int(1, 12), ctx.int(1, 28)),
        occupation: bAge < 17 ? 'Pupil' : ctx.pick(KID_JOBS)[0], workplace: null, phone: null, same_household: bAge < 18 ? 1 : 0, dependent: bAge < 18 ? 1 : 0, notes: null });
    }
    rows.forEach(function (r) { family.push(Object.assign({ employee_id: e.id }, r)); });
  });
  await ctx.add('hr_family_members', family);

  // ================================================================ social insurance from the hire date
  var PAY = { manager: 500, agronomist: 470, inspector: 440, finance: 450, labour: 410, store: 400, security: 360, electric: 370, leader: 420, leader_mach: 430,
    leader_irr: 420, operator: 380, irrigation: 375, worker: 340, seasonal: 300 };
  var CODE = { pension: 'PN', health: 'HL', accident: 'AC', unemployment: 'UN', maternity: 'MT' };
  var RATE = { pension: [0.03, 0.07], health: [0.01, 0.02], accident: [0, 0.015], unemployment: [0.005, 0.01], maternity: [0, 0.008] };
  var OFFICE = ['manager', 'agronomist', 'inspector', 'finance', 'labour', 'store', 'security'];
  var ins = [];
  emps.forEach(function (e) {
    var pay = PAY[e.role] * ctx.num(0.95, 1.05);
    var schemes;
    var kid = youngKids.filter(function (y) { return y.e.id === e.id && y.birth > ctx.addDays(e.hire_date, 120) && y.birth >= '2023-01-01'; })[0];
    if (e.role === 'seasonal' || ctx.daysBetween(e.hire_date, T) < 60) schemes = ctx.chance(0.5) ? ['accident', 'health'] : ['accident'];
    else if (e.id === noPension) schemes = ['health', 'unemployment'];
    else if (e.gender === 'F' && kid) schemes = ['pension', 'maternity'];
    else schemes = ['pension', OFFICE.indexOf(e.role) >= 0 ? 'health' : 'accident'];
    schemes.forEach(function (s) {
      var start = e.hire_date, end = null, status = 'active', note = null;
      if (s === 'maternity') {
        start = ctx.addDays(kid.birth, -ctx.int(50, 70)); end = ctx.addDays(kid.birth, ctx.int(150, 240));
        status = end <= T ? 'ended' : 'active'; note = 'Maternity leave cover';
      } else if (s === 'unemployment') note = 'Voluntary cover';
      else if (s === 'pension' && e.hire_date < '2012-01-01') { start = '2012-01-01'; note = 'Enrolled when the farm scheme started in 2012'; }
      ins.push({ employee_id: e.id, scheme: s, policy_no: CODE[s] + '-' + e.employee_no.slice(4), start_date: start, end_date: end,
        employee_share: money(pay * RATE[s][0]), farm_share: money(pay * RATE[s][1]), status: status, notes: note });
    });
  });
  await ctx.add('hr_social_insurance', ins);

  // ================================================================ welfare 2025-2026 (planned when after today)
  var teams = depts.filter(function (d) { return d.org_type === 'workteam'; });
  var cropTeams = teams.filter(function (d) { return d.crop; });
  var all = emps.length;
  var welfare = [];
  function wf(day, cat, desc, empId, hhId, depId, people, amount) {
    var st = day > T ? 'planned' : (empId || hhId) && ctx.chance(0.06) ? 'cancelled' : 'provided'; // farm-wide measures were all held
    welfare.push({ record_date: day, category: cat, employee_id: empId || null, household_id: hhId || null, department_id: depId || null,
      description: desc, beneficiaries: people, amount: money(amount), status: st });
  }
  function empOfHousehold(hh, day) { var m = emps.filter(function (e) { return e.household_id === hh.id && e.hire_date <= day; }); return m.length ? ctx.pick(m) : null; }
  [2025, 2026].forEach(function (y) {
    wf(ymd(y - 1, 12, ctx.int(27, 30)), 'holiday', 'New Year gifts for all staff families (rice, oil, confectionery)', null, null, 1, all, all * ctx.num(14, 18));
    wf(ymd(y, 9, ctx.int(10, 25)), 'holiday', 'Harvest festival: meal and gifts for the work teams', null, null, 1, all, all * ctx.num(8, 11));
    cropTeams.forEach(function (d) {
      var n = byDept(d.id).length;
      if (d.crop === 'rice') {
        wf(ymd(y, 5, ctx.int(12, 22)), 'canteen', 'Field canteen during transplanting (' + d.name + ')', null, null, d.id, n, n * ctx.num(9, 13));
        wf(ymd(y, 10, ctx.int(1, 15)), 'canteen', 'Field canteen during the rice harvest (' + d.name + ')', null, null, d.id, n, n * ctx.num(10, 14));
      } else {
        wf(ymd(y, 6, ctx.int(18, 28)), 'canteen', 'Field canteen during the wheat harvest (' + d.name + ')', null, null, d.id, n, n * ctx.num(9, 13));
      }
    });
    wf(ymd(y, 6, ctx.int(2, 12)), 'medical', 'Annual medical check-up of all staff at the county hospital', null, null, 1, all, all * ctx.num(11, 14));
    wf(ymd(y, 5, ctx.int(1, 5)), 'culture', 'Sports day of the work teams', null, null, 1, all, ctx.num(250, 420));
    wf(ymd(y, 8, ctx.int(5, 25)), 'culture', ctx.pick(['Excursion to the provincial museum', 'Excursion to the coast for the families']), null, null, ctx.pick(teams).id, ctx.int(18, 35), ctx.num(300, 650));
    // housing: repairs and winter coal for some households
    ctx.shuffle(households).slice(0, ctx.int(3, 5)).forEach(function (hh) {
      var day = ymd(y, ctx.int(4, 9), ctx.int(1, 28)), e = empOfHousehold(hh, day);
      wf(day, 'housing', ctx.pick(['Roof repair after the rainy season', 'New kitchen stove and flue', 'Window replacement and insulation', 'Repair of the water supply']),
        e && e.id, hh.id, null, hh.members, ctx.num(150, 900));
    });
    var coal = ymd(y, 11, ctx.int(5, 25));
    households.filter(function (hh) { return hh.members >= 5 || hh.labour_capable * 3 <= hh.members; }).slice(0, ctx.int(3, 5)).forEach(function (hh) {
      wf(coal, 'housing', 'Winter coal briquettes (1.5 t) for the household', null, hh.id, null, hh.members, ctx.num(90, 130));
    });
    // hardship: large households with few earners
    ctx.shuffle(households.filter(function (hh) { return hh.members >= 4 && hh.labour_capable <= 1; })).slice(0, 2).forEach(function (hh) {
      var day = ymd(y, ctx.int(2, 11), ctx.int(1, 28)), e = empOfHousehold(hh, day);
      wf(day, 'hardship', ctx.pick(['Hardship grant: illness of the main earner', 'Hardship grant: household of ' + hh.members + ' with one earner', 'Hardship grant after a house fire']),
        e && e.id, hh.id, null, hh.members, ctx.num(150, 420));
    });
    // medical support for individual employees
    ctx.shuffle(emps.filter(function (e) { return e.hire_date < y + '-01-01'; })).slice(0, 2).forEach(function (e) {
      wf(ymd(y, ctx.int(1, 11), ctx.int(1, 28)), 'medical', ctx.pick(['Hospital stay paid by the farm', 'Spectacles and dental treatment', 'Rehabilitation after an operation']),
        e.id, e.household_id, null, 1, ctx.num(80, 350));
    });
    // childcare: kindergarten places for the young children of staff
    youngKids.filter(function (yk) { return yk.e.hire_date <= ymd(y, 9, 1) && ageAt(yk.birth, ymd(y, 9, 1)) >= 1 && ageAt(yk.birth, ymd(y, 9, 1)) < 6; }).slice(0, 6).forEach(function (yk) {
      wf(ymd(y, 9, 1), 'childcare', 'Farm kindergarten place ' + y + '/' + (y + 1), yk.e.id, yk.e.household_id, null, 1, ctx.num(220, 320));
    });
    wf(ymd(y, 3, ctx.int(1, 20)), 'other', ctx.pick(['Bicycles for staff living in the far hamlets', 'Work clothes laundry service']), null, null, ctx.pick(cropTeams).id, ctx.int(6, 12), ctx.num(200, 500));
  });
  // planned after today
  wf('2026-12-29', 'holiday', 'New Year gifts for all staff families (rice, oil, confectionery)', null, null, 1, all, all * 17);
  households.filter(function (hh) { return hh.members >= 4 && hh.labour_capable <= 1; }).slice(0, 3).forEach(function (hh) {
    wf('2026-12-18', 'housing', 'Second coal delivery (1 t) for the cold months', null, hh.id, null, hh.members, 80);
  });
  wf('2027-01-15', 'medical', 'Winter vaccination of the staff and their children', null, null, 1, all + 25, 380);
  welfare.sort(function (a, b) { return a.record_date < b.record_date ? -1 : a.record_date > b.record_date ? 1 : 0; });
  // the New Year gifts of 2025/26 are recorded on 27-30 December of the year before: keep within 2025 .. 2026 plus the planned ones
  welfare = welfare.filter(function (w) { return w.record_date >= '2025-01-01' || w.category !== 'holiday'; });
  await ctx.add('hr_welfare', welfare);

  // ================================================================ training: earlier sessions and the next ones
  var docId = {};
  (await ctx.q('SELECT id, code FROM tm_documents ORDER BY id')).forEach(function (d) { if (!docId[d.code]) docId[d.code] = d.id; });
  var rice = byDept(5).concat(byDept(6)), wheat = byDept(7).concat(byDept(8));
  var leaders = emps.filter(function (e) { return /leader/.test(e.role); });
  var animalKeepers = []; // filled below, before the animal-care training
  var TR = [
    ['TRN-2025-01', 'Seed rice nursery management', 'Cultivation', '2025-03-12', 0, 6, 'Seed Research Institute', 'Office & laboratory', 'TD-CULT-R', function () { return rice; }],
    ['TRN-2025-02', 'Safe operation of tractors and transplanters', 'Machinery', '2025-04-15', 1, 12, 'Machine Tractor Station', 'Machinery workshop', null, function () { return byDept(9).concat(leaders.slice(0, 2)); }],
    ['TRN-2025-03', 'Wheat disease control and seed dressing', 'Plant protection', '2025-05-07', 0, 6, 'Plant Protection Station', 'Field F-12', 'TD-PEST-W', function () { return wheat; }],
    ['TRN-2025-04', 'Greenhouse climate control', 'Cultivation', '2025-08-20', 0, 6, 'Technical Support Division', 'Greenhouse complex', null, null],
    ['TRN-2025-05', 'Seed drying and storage', 'Post-harvest', '2025-09-03', 0, 6, 'Seed Research Institute', 'Seed processing plant', 'TD-STORE', function () { return byDept(4).concat(leaders); }],
    ['TRN-2025-06', 'Laboratory seed testing: germination, purity, moisture', 'Quality', '2025-11-12', 1, 12, 'State Seed Inspection Agency', 'Office & laboratory', 'TD-INSP', function () { return byDept(4).concat(leaders.slice(0, 4)); }],
    ['TRN-2025-07', 'Electrical safety at pump stations', 'Safety', '2025-12-03', 0, 6, 'Power Supply Bureau', 'Pump station P-1', null, function () { return byDept(10).concat(byDept(9).slice(0, 2)); }],
    ['TRN-2026-06', 'Draught animal care and harness work', 'Animal husbandry', '2026-10-14', 0, 6, 'County Veterinary Station', 'Rice Work Team 1 yard', null, function () { return animalKeepers; }],
    ['TRN-2026-07', 'Winter maintenance of farm machinery', 'Machinery', '2026-12-21', 2, 18, 'Machine Tractor Station', 'Machinery workshop', 'TD-MACH-CH', function () { return byDept(9); }],
    ['TRN-2027-02', 'Seed production plan 2027 for team leaders', 'Planning', '2027-02-10', 0, 6, 'Chief Planner', 'Office & laboratory', 'TD-SEED-PR', function () { return leaders.concat([empById[2]]); }]
  ];

  // ================================================================ draught animals of the work teams (defined before the trainings: the keepers attend one)
  var SPECIES = [['ox', 0.3, 0.42], ['ox', 0.3, 0.42], ['cow', 0.2, 0.3], ['horse', 0.32, 0.5]];
  var ANAMES = { ox: ['Hwangso', 'Dolsoe', 'Geomdung', 'Bawi', 'Chilsong', 'Taesan', 'Busok', 'Uri', 'Bongsu', 'Ttolttori', 'Changsoe', 'Bukdu', 'Muljji', 'Sanmaru', 'Hanul', 'Gureum'], cow: ['Bomi', 'Nuri', 'Sunduk', 'Ippuni', 'Kkotsun'], horse: ['Baekma', 'Pungsan', 'Jeokto', 'Bitnal'], donkey: ['Kkami', 'Dongi'], mule: ['Gomi'] };
  var used = {};
  function animalName(sp) { var free = ANAMES[sp].filter(function (n) { return !used[n]; }); var n = free.length ? ctx.pick(free) : null; if (n) used[n] = 1; return n; }
  var animals = [];
  var tagNo = 101;
  cropTeams.forEach(function (d) {
    var keepers = ctx.shuffle(byDept(d.id, function (e) { return (e.role === 'worker' || e.role === 'seasonal') && e.hire_date < '2025-01-01'; }));
    var n = ctx.int(4, 5);
    for (var i = 0; i < n; i++) {
      var s = i < 2 ? SPECIES[i] : ctx.pick(SPECIES);
      var keeper = keepers[i % keepers.length];
      animals.push({ tag_no: 'DA-' + tagNo++, name: animalName(s[0]), species: s[0], born_year: ctx.int(2013, 2022), department_id: d.id, keeper_id: keeper.id,
        work_ha_day: ctx.num(s[1], s[2], 2), condition: 'good', notes: null });
    }
  });
  // carting at the stores and the pump stations
  animals.push({ tag_no: 'DA-' + tagNo++, name: animalName('horse'), species: 'horse', born_year: 2016, department_id: 4, keeper_id: emps.filter(function (e) { return e.full_name === 'Chief Storekeeper'; })[0].id,
    work_ha_day: null, condition: 'good', notes: 'Cart horse for haulage between the stores and the seed plant' });
  var irrKeepers = ctx.shuffle(byDept(10, function (e) { return e.role === 'irrigation' && e.hire_date < '2025-01-01'; }));
  animals.push({ tag_no: 'DA-' + tagNo++, name: animalName('donkey'), species: 'donkey', born_year: 2019, department_id: 10, keeper_id: irrKeepers[0].id,
    work_ha_day: 0.12, condition: 'good', notes: 'Carries tools and pipes along the canals' });
  animals.push({ tag_no: 'DA-' + tagNo++, name: animalName('mule'), species: 'mule', born_year: 2017, department_id: 10, keeper_id: irrKeepers[1].id,
    work_ha_day: 0.2, condition: 'good', notes: 'Pulls the canal-cleaning scoop' });
  // the condition of a few: an old ox retired, one lame, one thin, one with a cough
  var IMPL = { ox: 'Works with the mouldboard plough and the paddy harrow', cow: 'Light harrowing and carting', horse: 'Cart and seed-bed harrow' };
  animals.forEach(function (a) { if (!a.notes) a.notes = IMPL[a.species] || null; });
  var crops = animals.filter(function (a) { return a.department_id >= 5 && a.department_id <= 8; });
  var oxen = crops.filter(function (a) { return a.species === 'ox'; });
  var old = oxen[1], sick = oxen[4], fair = crops.filter(function (a) { return a !== old && a !== sick; });
  old.condition = 'retired'; old.born_year = 2009; old.work_ha_day = null; old.notes = 'Retired from draught work in 2026; kept on the farm';
  sick.condition = 'sick'; sick.notes = 'Lame on the left fore hoof; treated by the county veterinary station';
  fair[8].condition = 'fair'; fair[11].condition = 'poor'; fair[11].notes = 'Lost weight over the summer; extra feed ration';
  animals = await ctx.add('fem_draught_animals', animals);
  animals.forEach(function (a) { if (a.keeper_id && animalKeepers.indexOf(empById[a.keeper_id]) < 0) animalKeepers.push(empById[a.keeper_id]); });

  var trainings = TR.map(function (t) {
    var status = t[3] > T ? 'planned' : t[9] ? 'done' : 'cancelled';
    return { code: t[0], title: t[1], topic: t[2], start_date: t[3], end_date: ctx.addDays(t[3], t[4]), hours: t[5], trainer: t[6], location: t[7],
      document_id: t[8] ? docId[t[8]] || null : null, status: status };
  });
  trainings = await ctx.add('hr_trainings', trainings);
  var att = [];
  trainings.forEach(function (t, i) {
    if (!TR[i][9]) return;
    var seen = {};
    TR[i][9]().forEach(function (e) {
      if (!e || seen[e.id] || e.hire_date > t.start_date) return;
      seen[e.id] = 1;
      var r = ctx.rng();
      att.push({ training_id: t.id, employee_id: e.id, result: t.status === 'planned' ? 'enrolled' : r < 0.62 ? 'passed' : r < 0.9 ? 'attended' : 'failed' });
    });
  });
  await ctx.add('hr_training_attendees', att);

  // ================================================================ labour safety 2025 (and a few in 2026)
  var safety = [];
  emps.filter(function (e) { return e.hire_date >= '2024-01-01' && e.hire_date < '2026-01-01'; }).forEach(function (e) {
    safety.push({ record_date: e.hire_date, employee_id: e.id, department_id: e.department_id, kind: 'induction', description: 'Safety induction on hiring', severity: 'none', action_taken: null });
  });
  safety.push({ record_date: '2025-03-18', employee_id: null, department_id: 9, kind: 'inspection', description: 'Workshop safety inspection: guards, extinguishers, first aid kit', severity: 'none', action_taken: 'Guard of the bench grinder replaced' });
  safety.push({ record_date: '2025-04-07', employee_id: null, department_id: 5, kind: 'ppe', description: 'Protective kits issued for the spraying season', severity: 'none', action_taken: null });
  safety.push({ record_date: '2025-04-07', employee_id: null, department_id: 7, kind: 'ppe', description: 'Protective kits issued for the spraying season', severity: 'none', action_taken: null });
  safety.push({ record_date: '2025-06-12', employee_id: null, department_id: 1, kind: 'medical', description: 'Annual medical check of pesticide applicators', severity: 'none', action_taken: null });
  var rt = byDept(6, function (e) { return e.hire_date < '2025-05-01' && e.role === 'worker'; });
  safety.push({ record_date: '2025-05-16', employee_id: ctx.pick(rt).id, department_id: 6, kind: 'incident', description: 'Sprained ankle on a paddy bund during transplanting', severity: 'minor', action_taken: 'First aid; three days of light work' });
  var op = byDept(9, function (e) { return e.role === 'operator' && e.hire_date < '2025-07-01'; });
  safety.push({ record_date: '2025-07-02', employee_id: ctx.pick(op).id, department_id: 9, kind: 'incident', description: 'Heat exhaustion in the combine cab during the wheat harvest', severity: 'minor', action_taken: 'Rest and fluids; cab fan repaired; water breaks every two hours' });
  var irr = byDept(10, function (e) { return e.role === 'irrigation' && e.hire_date < '2025-08-01'; });
  safety.push({ record_date: '2025-08-21', employee_id: ctx.pick(irr).id, department_id: 10, kind: 'incident', description: 'Electric shock from a damaged pump cable at P-2', severity: 'serious', action_taken: 'Hospital check, no lasting harm; cable replaced; residual-current breakers fitted at all pump stations' });
  var kp = animals.filter(function (a) { return a.condition === 'sick'; })[0];
  safety.push({ record_date: '2026-04-09', employee_id: kp.keeper_id, department_id: kp.department_id, kind: 'incident', description: 'Kicked on the shin while harnessing ' + kp.species + ' ' + kp.tag_no, severity: 'minor', action_taken: 'First aid; harnessing by two people' });
  safety.push({ record_date: '2025-11-20', employee_id: null, department_id: 1, kind: 'ppe', description: 'Winter work clothes and gloves issued', severity: 'none', action_taken: null });
  safety.push({ record_date: '2026-11-19', employee_id: null, department_id: 1, kind: 'ppe', description: 'Winter work clothes and gloves issued', severity: 'none', action_taken: null });
  safety.push({ record_date: '2026-10-14', employee_id: null, department_id: 5, kind: 'inspection', description: 'Animal stables: harness, halters and footing checked', severity: 'none', action_taken: 'Worn halters replaced' });
  safety.sort(function (a, b) { return a.record_date < b.record_date ? -1 : a.record_date > b.record_date ? 1 : 0; });
  await ctx.add('hr_safety_records', safety);

  // ================================================================ acquisition requests (numbers continue each year's series)
  var maxNo = {};
  (await ctx.q('SELECT request_no FROM fem_acquisitions')).forEach(function (r) { var y = r.request_no.slice(4, 8), n = +r.request_no.slice(9); maxNo[y] = Math.max(maxNo[y] || 0, n); });
  function acqNo(day) { var y = day.slice(0, 4); maxNo[y] = (maxNo[y] || 0) + 1; return 'ACQ-' + y + '-' + ('000' + maxNo[y]).slice(-4); }
  var uDir = 2, uRice = 4, uWheat = 5, uTech = 6;
  var acq = [
    ['Power weeder', 3, 1250, 'Hand weeding of the nursery fields takes 40 worker-days a season', '2025-04-02', uRice, 'rejected', uDir, '2025-04-16'],
    ['Water pump', 2, 3400, 'Standby pumps for the east canal in dry spells', '2025-06-18', uTech, 'rejected', uDir, '2025-07-03'],
    ['Grain dryer', 1, 36000, 'Grain dryer #2 (2011) cannot keep up with the rice harvest; seed moisture held too long', '2026-10-28', uTech, 'approved', uDir, '2026-11-18'],
    ['Straw baler', 1, 7800, 'Straw baler #2 is worn out; straw left on the wheat fields delays sowing', '2026-11-16', uWheat, 'requested', null, null],
    ['Tractor', 1, 42000, 'Tractor #2 (2010) and #3 (2012) are often in repair at puddling time', '2026-12-08', uRice, 'requested', null, null]
  ].map(function (a) {
    return { request_no: acqNo(a[4]), equipment_type: a[0], qty: a[1], est_unit_cost: a[2], justification: a[3], requested_on: a[4], requested_by: a[5], status: a[6], decided_by: a[7], decided_on: a[8] };
  });
  await ctx.add('fem_acquisitions', acq);

  // ================================================================ inspection committee 2025-2026
  var equipment = (await ctx.q('SELECT id, designation, type, status, acquired_on FROM equipment ORDER BY id')).map(function (q) { q.acquired_on = d10(q.acquired_on); return q; });
  var eqById = {}; equipment.forEach(function (q) { eqById[q.id] = q; });
  var IMPLEMENTS = ['Boom sprayer', 'Grain drill', 'Fertiliser spreader', 'Rotary tiller', 'Straw baler', 'Laser leveller', 'Grain cart'];
  var techHead = emps.filter(function (e) { return e.full_name === 'Technical Division Head'; })[0];
  var machLead = byDept(9, function (e) { return e.position === 'Team leader'; })[0];
  var store = emps.filter(function (e) { return e.full_name === 'Chief Storekeeper'; })[0];
  var labour = emps.filter(function (e) { return e.full_name === 'Labour Officer'; })[0];
  var director = empById[1], planner = empById[2];
  var ops = byDept(9, function (e) { return e.role === 'operator'; });
  function members(list) { var s = []; list.forEach(function (e) { if (e && s.indexOf(e.full_name) < 0) s.push(e.full_name); }); return s.join(', '); }
  var insp = [];
  function addInsp(r) { insp.push(r); }
  var annual = await ctx.q("SELECT equipment_id, reported_on, mechanic_id FROM fem_work_orders WHERE description LIKE 'Annual safety%' AND status = 'done' ORDER BY reported_on");
  // the committee sits in on most annual technical inspections of 2026
  annual.forEach(function (w) {
    if (!ctx.chance(0.5)) return;
    var q = eqById[w.equipment_id], day = d10(w.reported_on);
    var mech = empByUser[w.mechanic_id];
    var res = ctx.chance(0.82) ? 'pass' : 'conditional';
    addInsp({ insp_date: day, scope: IMPLEMENTS.indexOf(q.type) >= 0 ? 'implement' : 'machine', equipment_id: q.id, animal_id: null,
      chair_id: ctx.chance(0.6) ? techHead.id : machLead.id, members: members([machLead, mech, ctx.pick(ops)]), result: res,
      findings: res === 'pass' ? 'Brakes, lights, guards and hydraulics in order' : ctx.pick(['Worn tyres on the rear axle', 'Oil seep at the hydraulic pump', 'PTO guard cracked', 'Seat belt missing']),
      actions: res === 'pass' ? null : 'Fix within 60 days and present again', next_due: ctx.addDays(day, res === 'pass' ? 365 : 60) });
  });
  // 2025: a smaller round before the season, mostly older machines
  ctx.shuffle(equipment.filter(function (q) { return q.acquired_on < '2025-01-01' && q.status !== 'repair'; })).slice(0, 8).forEach(function (q) {
    var day = dateIn('2025-02-10', '2025-04-25');
    var res = ctx.chance(0.75) ? 'pass' : 'conditional';
    addInsp({ insp_date: day, scope: IMPLEMENTS.indexOf(q.type) >= 0 ? 'implement' : 'machine', equipment_id: q.id, animal_id: null,
      chair_id: techHead.id, members: members([machLead, ctx.pick(ops), store]), result: res,
      findings: res === 'pass' ? 'Fit for the season' : ctx.pick(['Steering play above the limit', 'Leaking fuel line', 'Blade set worn', 'Lights not working']),
      actions: res === 'pass' ? null : 'Repair before field use; re-inspection', next_due: ctx.addDays(day, res === 'pass' ? 365 : 45) });
  });
  // a conditional result is followed by a re-inspection once the defects are fixed (when that day has come)
  insp.filter(function (r) { return r.result === 'conditional' && r.equipment_id; }).forEach(function (r) {
    var day = ctx.addDays(r.insp_date, ctx.int(20, 40));
    if (day > ctx.addDays(T, -3)) return;
    addInsp({ insp_date: day, scope: r.scope, equipment_id: r.equipment_id, animal_id: null, chair_id: machLead.id, members: members([techHead, ctx.pick(ops)]),
      result: 'pass', findings: 'Re-inspection: the defects found on ' + r.insp_date + ' are fixed', actions: null, next_due: ctx.addDays(r.insp_date, 365) });
  });
  // failed: the two machines that stand in repair with an engine fault
  [[16, '2026-11-30'], [24, '2026-12-02']].forEach(function (f) {
    if (!eqById[f[0]] || eqById[f[0]].status !== 'repair') return;
    var q = eqById[f[0]];
    addInsp({ insp_date: f[1], scope: IMPLEMENTS.indexOf(q.type) >= 0 ? 'implement' : 'machine', equipment_id: q.id, animal_id: null,
      chair_id: techHead.id, members: members([machLead, ctx.pick(ops)]), result: 'fail', findings: 'Engine fault: no compression on one cylinder; not fit for use',
      actions: 'Taken out of use; engine overhaul by the workshop', next_due: ctx.addDays(f[1], 30) });
  });
  // animals: before spring ploughing and after the harvest; the condition follows the latest finding
  var heads = {}; depts.forEach(function (d) { var l = byDept(d.id, function (e) { return e.position === 'Team leader'; })[0]; if (l) heads[d.id] = l; });
  var divHead = { 5: empById[3], 6: empById[3], 7: empById[4], 8: empById[4] };
  function animalInsp(a, day, res, findings, actions, gap) {
    addInsp({ insp_date: day, scope: 'animal', equipment_id: null, animal_id: a.id, chair_id: (divHead[a.department_id] || techHead).id,
      members: members([heads[a.department_id], empById[a.keeper_id]]), result: res, findings: findings, actions: actions, next_due: gap ? ctx.addDays(day, gap) : null });
  }
  ctx.shuffle(animals).slice(0, 5).forEach(function (a) { animalInsp(a, dateIn('2025-03-03', '2025-03-21'), 'pass', 'Fit for draught work; hooves and harness sound', null, 365); });
  animals.forEach(function (a) {
    var spring = dateIn('2026-03-02', '2026-03-20');
    if (a.condition === 'retired') {
      animalInsp(a, spring, 'fail', 'Age 17, stiff joints; no longer fit for the plough', 'Retire from draught work; light carting only', null);
    } else if (a.condition === 'sick') {
      animalInsp(a, spring, 'pass', 'Fit for draught work', null, 365);
      animalInsp(a, dateIn('2026-11-02', '2026-11-20'), 'fail', 'Lame on the left fore hoof', 'No work until healed; veterinary treatment', 30);
    } else if (a.condition === 'poor' || a.condition === 'fair') {
      animalInsp(a, spring, 'pass', 'Fit for draught work', null, 365);
      animalInsp(a, dateIn('2026-09-21', '2026-10-09'), 'conditional', a.condition === 'poor' ? 'Under weight after the season' : 'Small harness sores on the shoulders',
        a.condition === 'poor' ? 'Extra feed ration; weigh again in 8 weeks' : 'New collar padding', 60);
    } else if (ctx.chance(0.5)) {
      animalInsp(a, spring, 'pass', 'Fit for draught work; hooves and harness sound', null, 365);
      if (ctx.chance(0.3)) animalInsp(a, dateIn('2026-09-21', '2026-10-09'), 'pass', 'Good condition after the season', null, 182);
    }
  });
  // storage and the use of the machines
  [['2025-11-18', 'pass', 'Implements cleaned, greased and under roof for the winter', null], ['2026-05-12', 'conditional', 'Fuel store: two extinguishers out of date', 'Extinguishers replaced within the week'],
    ['2026-11-24', 'pass', 'Machine shed: winter storage of the implements in order', null]].forEach(function (s) {
    addInsp({ insp_date: s[0], scope: 'storage', equipment_id: null, animal_id: null, chair_id: store.id, members: members([machLead, techHead, labour]), result: s[1], findings: s[2], actions: s[3], next_due: ctx.addDays(s[0], 180) });
  });
  [['2025-07-08', 'pass', 'Machine logbooks and fuel issues match the use orders of the wheat harvest', null], ['2026-07-14', 'conditional', 'Three use orders without the operator’s signature; one machine used without an order', 'Use orders signed before issue; operators reminded'],
    ['2026-10-27', 'pass', 'Use orders, logbooks and fuel issues of the rice harvest in order', null]].forEach(function (s) {
    addInsp({ insp_date: s[0], scope: 'usage', equipment_id: null, animal_id: null, chair_id: s[0] < '2026-01-01' ? planner.id : director.id, members: members([techHead, machLead, labour]), result: s[1], findings: s[2], actions: s[3], next_due: ctx.addDays(s[0], 365) });
  });
  // numbered per year in date order, like the register numbers them (EI-YYYY-NNNN)
  insp.sort(function (a, b) { return a.insp_date < b.insp_date ? -1 : a.insp_date > b.insp_date ? 1 : 0; });
  var seq = {};
  var maxEI = await ctx.q("SELECT insp_no FROM fem_inspections");
  maxEI.forEach(function (r) { var y = r.insp_no.slice(3, 7); seq[y] = Math.max(seq[y] || 0, +r.insp_no.slice(8)); });
  insp = insp.map(function (r) {
    var y = r.insp_date.slice(0, 4); seq[y] = (seq[y] || 0) + 1;
    return Object.assign({ insp_no: 'EI-' + y + '-' + ('000' + seq[y]).slice(-4) }, r);
  });
  await ctx.add('fem_inspections', insp);
};
