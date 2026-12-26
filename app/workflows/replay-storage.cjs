'use strict';
const c = require('./contract.cjs');

// Local only. Identical bytes are stored once, but access is always through the
// verified run and its input port. None of these snapshots are included in packages.
function replayStorage(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS replay_blobs(hash TEXT PRIMARY KEY, content BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS replay_bindings(run TEXT NOT NULL, port TEXT NOT NULL, hash TEXT NOT NULL,
            PRIMARY KEY(run,port));
        CREATE TABLE IF NOT EXISTS replay_reports(original TEXT NOT NULL, request TEXT NOT NULL, created INTEGER NOT NULL,
            intent TEXT NOT NULL, report TEXT NOT NULL, PRIMARY KEY(original,request));
        CREATE INDEX IF NOT EXISTS replay_reports_latest ON replay_reports(original,created DESC);`);
    const put = db.prepare('INSERT OR IGNORE INTO replay_blobs VALUES (?, ?)');
    const bind = db.prepare('INSERT INTO replay_bindings VALUES (?, ?, ?)');
    const lookup = db.prepare('SELECT b.content FROM replay_bindings a JOIN replay_blobs b ON b.hash=a.hash WHERE a.run=? AND a.port=?');
    const insert = db.prepare('INSERT INTO replay_reports VALUES (?, ?, ?, ?, ?)');
    const request = db.prepare('SELECT intent,report FROM replay_reports WHERE original=? AND request=?');
    const latest = db.prepare('SELECT report FROM replay_reports WHERE original=? ORDER BY created DESC,rowid DESC LIMIT 1');
    return {
        capture(receipt, workflow, inputs, parameters, example) {
            for (const [port,value] of Object.entries(inputs)) {
                const file = workflow.inputs[port].type === 'file';
                if (!file && c.digest(parameters[port]) === receipt.inputs[port].sha256) continue;
                if (example && c.own(example,port) && c.digest(example[port]) === c.digest(value)) continue;
                const bytes = file ? Buffer.from(value.base64,'base64') : Buffer.from(JSON.stringify(value));
                const hash = c.sha256(bytes);
                put.run(hash, bytes);
                bind.run(receipt.id,port,hash);
            }
        },
        read(run,port) {
            const row = lookup.get(run,port);
            return row ? Buffer.from(row.content) : undefined;
        },
        latest(original) {
            const row = latest.get(original);
            return row ? JSON.parse(row.report) : undefined;
        },
        existing(original,id,intent) {
            const row = request.get(original,id);
            if (!row) return undefined;
            c.requireThat(row.intent === intent,'此请求已用于其他输入，请重新发起复核');
            return JSON.parse(row.report);
        },
        save(id,intent,report) {
            insert.run(report.originalRunId,id,report.createdAt,intent,JSON.stringify(report));
        }
    };
}

module.exports = {replayStorage};
