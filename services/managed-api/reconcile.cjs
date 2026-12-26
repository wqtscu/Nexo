'use strict';
const {readFileSync} = require('node:fs');
const {openLedger} = require('./ledger.cjs');
const {cost} = require('../../app/commercial/rates.cjs');

const [configPath, action, accountID, key, evidencePath] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configPath,'utf8'));
const ledger = openLedger(config.database);
try {
  const pending = ledger.pending();
  if (action === 'list') {
    console.log(JSON.stringify(pending.map(({account,key,model,started,reserved,upstreamID})=>({account,key,model,started,upstreamID,reservedMilliCredits:reserved}))));
  } else {
    const account = config.accounts.find(row=>row.id===accountID);
    const request = pending.find(row=>row.key===key && row.account===accountID);
    if (!request || !account) throw Error('没有匹配的待对账请求');
    const evidence = JSON.parse(readFileSync(evidencePath,'utf8'));
    if (evidence.requestId!==key || evidence.account!==accountID || evidence.model!==request.model) throw Error('对账凭据与请求不一致');
    if (action==='settle' && typeof evidence.upstreamID==='string' && evidence.upstreamID.length) {
      console.log(JSON.stringify(ledger.finish(account,key,cost(evidence.usage,JSON.parse(request.rates),request.model),evidence.upstreamID)));
    } else if (action==='waive' && evidence.waive===true) {
      ledger.decline(account,key);
      console.log('已释放该笔预留，平台承担可能产生的费用。');
    } else { throw Error('请使用 list、settle 或 waive。'); }
  }
} finally {ledger.close();}
