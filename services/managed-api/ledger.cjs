'use strict';
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { version } = require('../../app/commercial/rates.cjs');
const fail = (status, message) => Object.assign(Error(message), {status});
const validUpstreamID = id => typeof id === 'string' && id.length > 0 && id.length <= 200 && id.trim() === id;

function openLedger(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, spent INTEGER NOT NULL DEFAULT 0,
      held INTEGER NOT NULL DEFAULT 0, CHECK(spent>=0 AND held>=0));
    CREATE TABLE IF NOT EXISTS requests(account TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL,
      model TEXT NOT NULL, started INTEGER NOT NULL, tariff TEXT NOT NULL, rates TEXT NOT NULL,
      reserved INTEGER NOT NULL, state TEXT NOT NULL, receipt TEXT, PRIMARY KEY(account,key));
    CREATE TABLE IF NOT EXISTS replay(account TEXT NOT NULL,key TEXT NOT NULL,expires INTEGER NOT NULL,
      ciphertext BLOB NOT NULL, PRIMARY KEY(account,key));`);
  function atomic(action) {
    db.exec('BEGIN IMMEDIATE');
    try {const value = action(); db.exec('COMMIT'); return value;}
    catch (error) {db.exec('ROLLBACK'); throw error;}
  }
  atomic(() => {
    if (!db.prepare('PRAGMA table_info(requests)').all().some(column=>column.name==='upstream_id')) {
      db.exec("ALTER TABLE requests ADD COLUMN upstream_id TEXT; UPDATE requests SET upstream_id=json_extract(receipt,'$.upstreamID') WHERE receipt IS NOT NULL");
    }
    db.exec('CREATE INDEX IF NOT EXISTS requests_upstream ON requests(upstream_id,model) WHERE upstream_id IS NOT NULL');
  });
  function status(account) {
    const row = db.prepare('SELECT spent,held FROM accounts WHERE id=?').get(account.id) || {spent:0,held:0};
    return {spentMilliCredits:row.spent, heldMilliCredits:row.held, limitCredits:account.limitCredits,
      remainingMilliCredits:Math.max(0,account.limitCredits*1000 - row.spent - row.held)};
  }
  function usageByModel(account) {
    return db.prepare(`SELECT model, COUNT(*) AS requests,
      SUM(json_extract(receipt,'$.inputTokens')) AS inputTokens,
      SUM(json_extract(receipt,'$.cachedTokens')) AS cachedTokens,
      SUM(json_extract(receipt,'$.outputTokens')) AS outputTokens,
      SUM(json_extract(receipt,'$.chargedMilliCredits')) AS chargedMilliCredits
      FROM requests WHERE account=? AND state='settled' GROUP BY model ORDER BY model`).all(account.id);
  }
  const find = db.prepare('SELECT * FROM requests WHERE account=? AND key=?');
  function begin(account, {key,digest,model,at,rate,reserved}) {
    return atomic(() => {
      db.prepare('DELETE FROM replay WHERE expires < ?').run(at);
      const previous = find.get(account.id,key);
      if (previous) {
        if (previous.digest !== digest) throw fail(409,'请求编号已用于其他内容');
        return {state:previous.state, receipt:JSON.parse(previous.receipt),ciphertext:db.prepare('SELECT ciphertext FROM replay WHERE account=? AND key=?').get(account.id,key)?.ciphertext};
      }
      db.prepare('INSERT OR IGNORE INTO accounts(id) VALUES (?)').run(account.id);
      if (reserved > status(account).remainingMilliCredits) throw fail(402,'剩余 Nexo Token 无法覆盖本次请求上限');
      db.prepare('UPDATE accounts SET held=held+? WHERE id=?').run(reserved,account.id);
      db.prepare('INSERT INTO requests(account,key,digest,model,started,tariff,rates,reserved,state) VALUES(?,?,?,?,?,?,?,?,?)').run(account.id,key,digest,model,at,version,JSON.stringify(rate),reserved,'pending');
      return {state:'new'};
    });
  }
  // Called under BEGIN IMMEDIATE by both live settlement and reconciliation.
  // Previously settled rows also participate, including those from older ledgers.
  function attachUpstream(event, upstreamID) {
    if (!event || event.state !== 'pending') throw fail(409,'本次请求已处理');
    if (!validUpstreamID(upstreamID)) throw fail(409,'缺少可核对的供应商回执编号');
    if (event.upstream_id && event.upstream_id !== upstreamID) throw fail(409,'供应商回执与该请求已记录的编号不一致');
    const providerModels = event.model.startsWith('deepseek-') ? 'deepseek-*' : 'qwen*';
    const other = db.prepare('SELECT 1 FROM requests WHERE upstream_id=? AND model GLOB ? AND NOT (account=? AND key=?) LIMIT 1')
      .get(upstreamID,providerModels,event.account,event.key);
    if (other) throw fail(409,'此供应商回执已关联其他请求');
    if (!event.upstream_id) db.prepare('UPDATE requests SET upstream_id=? WHERE account=? AND key=?').run(upstreamID,event.account,event.key);
  }
  function rememberUpstream(account, key, upstreamID) {
    atomic(()=>attachUpstream(find.get(account.id,key),upstreamID));
  }
  function finish(account, key, usage, upstreamID, replay) {
    return atomic(() => {
      const event = find.get(account.id,key);
      attachUpstream(event,upstreamID);
      const before = status(account).spentMilliCredits;
      // The server covers amounts in excess of the reservation, never the customer.
      const debit = Math.min(event.reserved,usage.milliCredits);
      const receipt = {id:randomUUID(), requestId:key,model:event.model,rateVersion:event.tariff,
        rates:JSON.parse(event.rates), upstreamID, inputTokens:usage.input, cachedTokens:usage.cached,
        outputTokens:usage.output, chargedMilliCredits:debit,
        chargedCredits:Math.floor((before+debit)/1000)-Math.floor(before/1000),at:event.started};
      db.prepare('UPDATE accounts SET spent=spent+?, held=held-? WHERE id=?').run(debit,event.reserved,account.id);
      db.prepare("UPDATE requests SET state='settled',receipt=? WHERE account=? AND key=?").run(JSON.stringify(receipt),account.id,key);
      if (replay) db.prepare('INSERT INTO replay VALUES(?,?,?,?)').run(account.id,key,replay.expires,replay.ciphertext);
      return receipt;
    });
  }
  function decline(account,key) {
    atomic(() => {
      const event = find.get(account.id,key);
      if (!event || event.state !== 'pending') return;
      db.prepare('UPDATE accounts SET held=held-? WHERE id=?').run(event.reserved,account.id);
      db.prepare("UPDATE requests SET state='declined' WHERE account=? AND key=?").run(account.id,key);
    });
  }
  const pending = () => db.prepare("SELECT account,key,model,started,tariff,rates,reserved,upstream_id AS upstreamID FROM requests WHERE state='pending' ORDER BY started").all();
  const purgeReplay = at => db.prepare('DELETE FROM replay WHERE expires<=?').run(at);
  return {begin,finish,rememberUpstream,decline,status,usageByModel,pending,purgeReplay,close:()=>db.close()};
}
module.exports = {openLedger,fail,validUpstreamID};
