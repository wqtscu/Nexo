'use strict';
const http = require('node:http');
const {readFileSync} = require('node:fs');
const {createHash,createCipheriv,createDecipheriv,randomBytes,hkdfSync} = require('node:crypto');
const billing = require('../../app/commercial/rates.cjs');
const {prepareRequest} = require('../../app/models/providers.cjs');
const {openLedger,fail,validUpstreamID} = require('./ledger.cjs');

const hash = value => createHash('sha256').update(value).digest('hex');
// A short encrypted retry cache allows delivery after the original connection
// drops. The ledger contains no prompts, plain responses or bearer credentials.
function replayKey(bearer,requestId) {return hkdfSync('sha256',bearer,requestId,'Nexo replay v1',32);}
function seal(value,bearer,requestId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',replayKey(bearer,requestId),iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]);
}
function unseal(record,bearer,requestId) {
  const bytes = Buffer.from(record);
  const cipher = createDecipheriv('aes-256-gcm',replayKey(bearer,requestId),bytes.subarray(0,12));
  cipher.setAuthTag(bytes.subarray(12,28));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString());
}
const maxBytes = 12 * 1024 * 1024;
async function readPayload(req) {
  let count = 0;
  const chunks = [];
  for await (const chunk of req) {
    count += chunk.length;
    if (count > maxBytes) throw fail(413,'请求附件太大，请分批发送');
    chunks.push(chunk);
  }
  try {return JSON.parse(Buffer.concat(chunks).toString());}
  catch {throw fail(400,'无效请求');}
}
function providerRequest(model,body,language,apiKey) {
  if (!body || !Array.isArray(body.messages) || !body.messages.length) throw fail(400,'缺少消息');
  const allowed = ['messages','tools','tool_choice','response_format','temperature','top_p','thinking','reasoning_effort','max_tokens','presence_penalty','frequency_penalty'];
  const args = Object.fromEntries(allowed.filter(k=>Object.hasOwn(body,k)).map(k=>[k,body[k]]));
  if (!Number.isSafeInteger(args.max_tokens) || args.max_tokens < 1 || args.max_tokens > 65536) throw fail(400,'请设置 1 至 65536 的输出上限');
  if (args.tools && (!Array.isArray(args.tools) || args.tools.some(t=>t?.type!=='function'))) throw fail(400,'仅支持客户端函数工具');
  if (JSON.stringify(args).includes('"cache_control":')) throw fail(400,'仅支持自动前缀缓存');
  return prepareRequest({apiKey,region:'cn',language},model,args);
}
function reserve(body,rate) {
  const serialized = JSON.stringify(body);
  const limit = 1048576;
  const input = Array.isArray(body.messages) && body.messages.some(m=>Array.isArray(m.content) && m.content.some(c=>c?.type==='image_url'))
    ? limit : Math.min(limit, Buffer.byteLength(serialized)*2 + 256);
  const output = (body.max_tokens ?? body.max_completion_tokens) + (body.thinking_budget ?? 0);
  return input*rate.input + output*rate.output;
}
function createGateway({ledger,accounts,keys,upstream=fetch,now=Date.now}) {
  const tokens = new Map();
  const ids = new Set();
  for (const a of accounts) {
    if (!/^[\w.-]{1,100}$/.test(a.id) || !/^[0-9a-f]{64}$/.test(a.tokenSHA256) ||
        !Number.isSafeInteger(a.limitCredits*1000) || !Number.isSafeInteger(a.limitCredits) || a.limitCredits < 0 ||
        ids.has(a.id) || tokens.has(a.tokenSHA256)) throw Error('平台账户配置无效');
    ids.add(a.id); tokens.set(a.tokenSHA256,a);
  }
  const server = http.createServer(async (req,res) => {
    function json(status,data) {
      res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});
      res.end(JSON.stringify(data));
    }
    try {
      const bearer = /^Bearer (nexo_[A-Za-z0-9_-]{32,240})$/.exec(req.headers.authorization || '')?.[1];
      const account = bearer && tokens.get(hash(bearer));
      if (!account) throw fail(401,'Nexo 账户凭证无效');
      if (req.url === '/v1/account' && req.method === 'GET') return json(200,{...ledger.status(account),models:ledger.usageByModel(account),rateVersion:billing.version});
      if (req.url !== '/v1/inference' || req.method !== 'POST') throw fail(404,'接口不存在');
      const {requestId:key,model,body,language,rateVersion} = await readPayload(req);
      if (rateVersion !== billing.version) throw fail(409,'平台费率已更新，请更新客户端');
      if (!billing.modelIDs.includes(model) || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(key)) throw fail(400,'模型或请求编号无效');
      const provider = model.startsWith('deepseek') ? 'deepseek' : 'qwen';
      if (!keys[provider]) throw fail(503,'此服务商尚未开通');
      const request = providerRequest(model,body,language,keys[provider]);
      const at = now(), rate = billing.tariff(model,at);
      const record = ledger.begin(account,{key,model,at,rate,digest:hash(JSON.stringify([model,request.body,rateVersion])),reserved:reserve(request.body,rate)});
      if (record.state === 'settled' && record.ciphertext) return json(200,{response:unseal(record.ciphertext,bearer,key),receipt:record.receipt});
      if (record.state !== 'new') return json(409,{error:record.state==='settled'?'此请求已结算':'此请求已登记',code:record.state,receipt:record.receipt});
      // Once forwarded, settle from the provider even if the desktop disconnects.
      // Uncertain transport or usage is held for reconciliation, never replayed.
      const upstreamResult = await upstream(request.url,{method:'POST',headers:request.headers,body:JSON.stringify(request.body),
        redirect:'error',signal:AbortSignal.timeout(240000)});
      if (!upstreamResult.ok) {
        if ([400,401,402,403,404,413,422,429].includes(upstreamResult.status)) ledger.decline(account,key);
        throw fail(502,'上游模型暂时无法完成请求');
      }
      const response = await upstreamResult.json();
      if (!validUpstreamID(response?.id)) return json(200,{response,receipt:null});
      let usage,receipt;
      try {usage = billing.cost(response.usage,rate,model);}
      catch { /* Keep the provider ID to match a later verified usage report. */ }
      try {
        if (usage) receipt = ledger.finish(account,key,usage,response.id,{ciphertext:seal(response,bearer,key),expires:now()+10*60000});
        else ledger.rememberUpstream(account,key,response.id);
      } catch (error) {
        if (error.status !== 409) throw error;
      }
      json(200,{response,receipt:receipt||null});
    } catch (error) {json(error.status||503,{error:error.status ? error.message : '请求状态待核对，请先刷新平台用量'});}
  });
  const purgeTimer = setInterval(()=>ledger.purgeReplay(now()),60000).unref();
  server.on('close',()=>clearInterval(purgeTimer));
  return server;
}
if (require.main === module) {
  process.umask(0o077);
  const config = JSON.parse(readFileSync(process.argv[2],'utf8'));
  const server = createGateway({accounts:config.accounts,ledger:openLedger(config.database),keys:{
    deepseek:process.env.DEEPSEEK_API_KEY,qwen:process.env.DASHSCOPE_API_KEY,
  }});
  server.listen(config.port || 8787,'127.0.0.1');
}
module.exports = {createGateway};
