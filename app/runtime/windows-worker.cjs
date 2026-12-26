'use strict';

const {win32} = require('node:path');
const {execFile, spawnSync} = require('node:child_process');

// A Windows venv can launch a second python.exe. Signal the entire tree by PID,
// never by image name. An app shutdown cannot depend on asynchronous callbacks.
function terminateTree(child, exiting = false, env = process.env) {
    if (!Number.isSafeInteger(child.pid) || child.pid < 1 || child.exitCode != null || child.signalCode != null) return;
    const fallback = () => {
        if (child.exitCode == null && child.signalCode == null) {
            try { child.kill('SIGKILL'); } catch {}
        }
    };
    const root = env.SystemRoot || env.SYSTEMROOT || env.WINDIR;
    if (!root || !win32.isAbsolute(root)) return fallback();
    const command = win32.join(root, 'System32', 'taskkill.exe');
    const args = ['/PID', String(child.pid), '/T', '/F'];
    const options = {shell:false, windowsHide:true, timeout:1200, env:{SYSTEMROOT:root, WINDIR:root}};
    try {
        if (exiting) {
            if (spawnSync(command, args, {...options, stdio:'ignore'}).status !== 0) fallback();
        } else {
            execFile(command, args, options, error => { if (error) fallback(); });
        }
    } catch { fallback(); }
}

module.exports = {terminateTree};
