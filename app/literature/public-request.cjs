'use strict';
const {setTimeout:delay}=require('node:timers/promises');
async function request(fetchImpl, url, options, {cooldowns, checkNetwork=()=>{}} = {}) {
    for (let attempt = 0; ; attempt++) {
        options.signal?.throwIfAborted();
        checkNetwork();
        await cooldowns?.check(url);
        options.signal?.throwIfAborted();
        checkNetwork();
        let response;
        try {
            response = await fetchImpl(url, options);
        } catch (error) {
            if (attempt || options.signal?.aborted) throw error;
            await delay(500, undefined, {signal:options.signal});
            continue;
        }
        if (cooldowns && [429, 503].includes(response.status)) {
            await response.body?.cancel();
            throw await cooldowns.observe(url, response);
        }
        if (attempt || ![502,503,504].includes(response.status) || response.headers.has('retry-after')) return response;
        await response.body?.cancel();
        await delay(700, undefined, {signal:options.signal});
    }
}
async function metadata(url, {signal, fetchImpl, checkNetwork, cooldowns, maxBytes=1024*1024}) {
    const response = await request(fetchImpl, url, {
        signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),
        redirect:'error',credentials:'omit',headers:{Accept:'application/json'}
    }, {cooldowns,checkNetwork});
    if (response.status===404) {
        await response.body?.cancel();
        return null;
    }
    if (!response.ok) {
        await response.body?.cancel();
        throw Error(`开放题录查询失败 (HTTP ${response.status})`);
    }
    const chunks=[];
    let size=0;
    for await (const chunk of response.body) {
        size+=chunk.length;
        if (size>maxBytes) throw Error('开放题录响应超过大小限制');
        chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw Error('开放题录响应无法解析'); }
}
module.exports={request,metadata};
