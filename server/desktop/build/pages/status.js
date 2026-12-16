"use strict";
// Status page of the desktop app: starting the server, backups and restores around updates, errors with what to do.
(function statusPage() {
    const LABELS = {
        retry: 'Try again', 'restart-server': 'Restart the farm server', settings: 'Settings', logs: 'Open the log folder', quit: 'Close', restore: 'Restore the backup', continue: 'Continue',
        rollback: 'Roll back', 'skip-backup': 'Continue without a backup'
    };
    const BUSY = ['starting', 'backup', 'restoring', 'stopping'];
    const $ = (id) => document.getElementById(id);
    let lastLog = '';
    function render(s) {
        document.title = 'SmartFarm IIMS · ' + s.title;
        $('title').textContent = s.title;
        $('message').textContent = s.message;
        $('detail').textContent = s.detail || '';
        const mark = $('mark');
        mark.className = BUSY.indexOf(s.phase) >= 0 ? 'spinner' : s.phase === 'error' || s.phase === 'offline' ? 'err-mark' : '';
        mark.textContent = s.phase === 'error' || s.phase === 'offline' ? '!' : '';
        const acts = $('actions');
        acts.innerHTML = '';
        s.actions.forEach((a, i) => {
            const b = document.createElement('button');
            b.className = 'btn' + (i === 0 ? ' btn-primary' : '') + (a === 'skip-backup' ? ' btn-danger' : '');
            b.textContent = (s.labels && s.labels[a]) || LABELS[a];
            b.onclick = () => {
                Array.prototype.forEach.call(acts.querySelectorAll('button'), (x) => { x.disabled = true; });
                window.smartfarm.action(a);
            };
            acts.appendChild(b);
        });
        acts.classList.toggle('hidden', !s.actions.length);
        const log = $('log');
        const text = s.log.join('\n');
        log.classList.toggle('hidden', !s.log.length);
        if (text !== lastLog) {
            const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 20;
            log.textContent = text;
            lastLog = text;
            if (atEnd)
                log.scrollTop = log.scrollHeight;
        }
    }
    window.smartfarm.onStatus(render);
    window.smartfarm.status().then(render);
    window.smartfarm.setupInfo().then((i) => {
        $('ver').textContent = 'version ' + i.version;
        const h = document.querySelector('.card-head h1');
        if (h)
            h.textContent = i.app;
        document.title = i.app;
        const logo = document.querySelector('.logo');
        if (logo) {
            logo.style.backgroundImage = 'url(icons/' + i.kind + '.png)';
            logo.style.backgroundColor = 'transparent';
            logo.style.backgroundSize = 'contain';
        }
    });
})();
