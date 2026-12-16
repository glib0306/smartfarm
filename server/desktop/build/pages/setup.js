"use strict";
// Setup page of the desktop app: farm server (database connection, create or use the smartfarm database, port, LAN,
// backup folder) or connection to the farm server on the LAN.
(function setupPage() {
    const $ = (id) => document.getElementById(id);
    const input = (id) => $(id);
    const sf = window.smartfarm;
    let info;
    let mode = 'server';
    let dbOk = false;
    let urlOk = false;
    function box(id, kind, html) {
        const b = $(id);
        b.className = 'box' + (kind ? ' ' + kind : ' hidden');
        b.innerHTML = html;
    }
    const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    function showError(msg) { box('error', msg ? 'bad' : null, esc(msg)); }
    function db() {
        return { host: input('db-host').value.trim(), port: Number(input('db-port').value) || 3306, user: input('db-user').value.trim(),
            password: input('db-password').value, database: info.server.db.database };
    }
    function refreshSave() {
        $('save').disabled = mode === 'server' ? !dbOk : !urlOk;
        $('save').textContent = mode === 'server' ? 'Save and start' : 'Save and connect';
    }
    function setMode(m) {
        mode = m;
        input('c-server').classList.toggle('on', m === 'server');
        input('c-client').classList.toggle('on', m === 'client');
        document.querySelector('input[name=mode][value=' + m + ']').checked = true;
        $('server').classList.toggle('hidden', m !== 'server');
        $('client').classList.toggle('hidden', m !== 'client');
        showError('');
        refreshSave();
    }
    async function testDb() {
        dbOk = false;
        refreshSave();
        $('db-busy').textContent = 'Connecting ...';
        $('db-test').disabled = true;
        const c = await sf.testDatabase(db());
        $('db-test').disabled = false;
        $('db-busy').textContent = '';
        if (!c.ok) {
            const hint = c.code === 'ECONNREFUSED' ? 'Is the MySQL service running on that computer and port?'
                : c.code === 'ER_ACCESS_DENIED_ERROR' ? 'Check the user and the password.' : '';
            return box('db-result', 'bad', '<b>No connection.</b> ' + esc(c.message) + (hint ? '<br>' + hint : ''));
        }
        const ver = c.server ? esc(c.server.version) + (c.server.supported ? '' : ' <b>- older than MySQL 5.6, not supported</b>') : '';
        if (c.exists && c.smartfarm) {
            dbOk = true;
            box('db-result', 'ok', '<b>SmartFarm database found</b> on ' + ver + ': ' + c.tables + ' tables, ' + c.users + ' user accounts.' +
                '<div class="row"><button class="btn btn-danger" id="db-replace">Replace it with a new database ...</button></div>');
            $('db-replace').onclick = () => importDb(true, true);
        }
        else if (c.exists) {
            box('db-result', 'warn', '<b>A database "' + esc(c.database) + '" exists but is not a SmartFarm database</b> (' + c.tables + ' tables) on ' + ver + '.' +
                '<div class="row"><button class="btn btn-danger" id="db-replace">Replace it with the SmartFarm database ...</button></div>');
            $('db-replace').onclick = () => importDb(true, false);
        }
        else {
            box('db-result', 'warn', 'Connected to ' + ver + '. <b>The SmartFarm database does not exist yet.</b>' +
                (c.can_create === false ? '<br>The user may not be allowed to create databases: use an administrator account (e.g. root) for this step.' : '') +
                '<div class="row"><button class="btn btn-primary" id="db-create">Create the SmartFarm database</button></div>' +
                '<p class="small muted">It is created with the demonstration data of the seed farm and the demo accounts (user <code>admin</code>, password <code>1234</code>). Change the passwords after setup.</p>');
            $('db-create').onclick = () => importDb(false, false);
        }
        refreshSave();
    }
    async function importDb(replace, backupFirst) {
        if (replace && !window.confirm('The existing database "' + info.server.db.database + '" will be DELETED and created again with the demonstration data.' +
            (backupFirst ? '\n\nA backup of it is taken first (in the backup folder).' : '\n\nIt is not a SmartFarm database, so no backup can be taken.') + '\n\nContinue?'))
            return;
        dbOk = false;
        refreshSave();
        box('db-result', 'ok', (backupFirst ? 'Backing up the existing database, then creating' : 'Creating') + ' the SmartFarm database ...<div class="bar"><i id="bar"></i></div><p class="small muted" id="bar-text"></p>');
        const r = await sf.importDatabase(db(), backupFirst);
        if (!r.ok)
            return box('db-result', 'bad', '<b>The database could not be created</b> (' + esc(r.step) + '): ' + esc(r.message));
        await testDb();
        const res = $('db-result');
        res.insertAdjacentHTML('afterbegin', '<p><b>Created</b> in ' + r.seconds + ' s' + (r.backup_no ? ' (the old database is in backup ' + esc(r.backup_no) + ')' : '') + '.</p>');
    }
    async function testUrl() {
        urlOk = false;
        refreshSave();
        box('url-result', 'ok', 'Connecting ...');
        const h = await sf.testServer(input('url').value, input('fingerprint').value);
        if (!h.url)
            return box('url-result', 'bad', esc(h.error));
        if (!h.reachable)
            return box('url-result', 'bad', '<b>No answer from ' + esc(h.url) + '</b> (' + esc(h.error) + '). Is SmartFarm open on the server computer, and may this computer reach it through the farm network and its firewall?');
        if (h.error)
            return box('url-result', 'bad', esc(h.error));
        urlOk = true;
        input('url').value = h.url.replace(/^http:\/\//, '');
        const problems = h.db !== 'ok' ? ' but cannot reach its database (' + esc(h.db_error || h.db) + ')' : '';
        box('url-result', problems ? 'warn' : 'ok', '<b>SmartFarm server ' + esc(h.version) + '</b> answers at ' + esc(h.url) + problems + '.');
        refreshSave();
    }
    async function save() {
        showError('');
        $('save').disabled = true;
        const r = mode === 'server'
            ? await sf.saveServer({ port: Number(input('port').value), lan: input('lan').checked, backupDir: input('backup-dir').value.trim(), db: db(), https: input('https').checked })
            : await sf.saveClient(input('url').value, input('fingerprint').value);
        if (!r.ok) {
            showError(r.error || 'Not saved');
            refreshSave();
        }
    }
    sf.onImportProgress((done, total) => {
        const bar = document.getElementById('bar');
        if (bar)
            bar.style.width = Math.round((done / total) * 100) + '%';
        const t = document.getElementById('bar-text');
        if (t)
            t.textContent = done + ' of ' + total + ' statements';
    });
    sf.setupInfo().then((i) => {
        info = i;
        $('ver').textContent = 'version ' + i.version;
        $('head').textContent = i.app + (i.firstRun ? ' setup' : ' · connection settings');
        document.title = i.app + ' · Setup';
        const logo = document.querySelector('.logo');
        if (logo) {
            logo.style.backgroundImage = 'url(icons/' + i.kind + '.png)';
            logo.style.backgroundColor = 'transparent';
            logo.style.backgroundSize = 'contain';
        }
        input('db-host').value = i.server.db.host;
        input('db-port').value = String(i.server.db.port);
        input('db-user').value = i.server.db.user;
        input('db-password').placeholder = i.server.hasPassword ? '(unchanged)' : '';
        input('port').value = String(i.server.port);
        input('lan').checked = i.server.lan;
        input('backup-dir').value = i.server.backupDir;
        input('url').value = i.client.url.replace(/^http:\/\//, '');
        input('fingerprint').value = i.client.fingerprint;
        input('https').checked = i.server.https;
        if (i.server.fingerprint) {
            $('https-note').innerHTML = 'Fingerprint of the certificate of this computer, for the other computers: <code>' + esc(i.server.fingerprint) + '</code>. ' +
                'They connect to <code>https://' + esc(i.lanAddresses[0] || 'this-computer') + ':' + esc(i.server.port) + '</code>.';
        }
        $('lan-note').textContent = i.lanAddresses.length
            ? 'Other computers connect to ' + i.lanAddresses.map((a) => a + ':' + i.server.port).join(' or ') + '. Windows may ask once to allow SmartFarm through the firewall: allow it for private networks.'
            : 'This computer has no network address at the moment.';
        if (i.installType === 'client')
            $('choice').classList.add('hidden');
        setMode(i.installType === 'client' ? 'client' : i.mode || (i.installType === 'server' ? 'server' : 'server'));
        $('cancel').textContent = i.firstRun ? 'Close' : 'Cancel';
        if (i.mode === 'server' && i.installType !== 'client')
            testDb();
        if (i.mode === 'client' && i.client.url)
            testUrl();
    });
    Array.prototype.forEach.call(document.querySelectorAll('input[name=mode]'), (r) => { r.onchange = () => setMode(r.value); });
    ['db-host', 'db-port', 'db-user', 'db-password'].forEach((id) => { input(id).oninput = () => { dbOk = false; refreshSave(); box('db-result', null, ''); }; });
    input('url').oninput = () => { urlOk = false; refreshSave(); box('url-result', null, ''); };
    input('fingerprint').oninput = () => { urlOk = false; refreshSave(); box('url-result', null, ''); };
    input('url').onkeydown = (e) => { if (e.key === 'Enter')
        testUrl(); };
    input('port').oninput = () => { $('lan-note').textContent = info.lanAddresses.map((a) => a + ':' + input('port').value).join(' or '); };
    $('db-test').onclick = testDb;
    $('url-test').onclick = testUrl;
    $('backup-browse').onclick = async () => { const f = await sf.chooseFolder(input('backup-dir').value); if (f)
        input('backup-dir').value = f; };
    $('save').onclick = save;
    $('cancel').onclick = () => sf.cancelSetup();
})();
