'use strict';
const rates = require('./rates.cjs');
const {redact} = require('../runtime/secrets.cjs');
function createGatewayClient(origin, token) {
  if (!origin) return undefined;
  let base;
  try {base = new URL(origin);} catch {return undefined;}
  if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(base.hostname))) ||
      base.username || base.password || base.search || base.hash || base.pathname !== '/') return undefined;
  async function call(route, payload, signal) {
    const bearer = token();
    if (!bearer) throw Error('请先设置 Nexo 账户凭证');
    const response = await fetch(new URL('/v1/' + route,base),{
      method:payload ? 'POST' : 'GET', headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},
      body:payload ? JSON.stringify(payload, (_,v) => typeof v === 'string' ? redact(v) : v) : undefined,
      signal:signal ?? AbortSignal.timeout(12000), redirect:'error',
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(Error(data.error || '平台服务暂不可用'),{code:data.code,status:response.status});
    return data;
  }
  return {
    credentialID:'nexo-managed-' + require('node:crypto').createHash('sha256').update(base.origin).digest('hex'),
    ready:() => Boolean(token()),
    status:() => call('account'),
    async request({requestId,model,body,signal,language}) {
      const payload = {requestId,model,body,language,rateVersion:rates.version};
      // An interrupted connection is ambiguous; the gateway owns idempotency.
      // Never repeat an HTTP failure or use a fresh key for a transport retry.
      try {return await call('inference',payload,signal);}
      catch (e) {
        if (!(e instanceof TypeError) || signal?.aborted) throw e;
        return call('inference',payload,signal);
      }
    },
  };
}
module.exports = {createGatewayClient};
