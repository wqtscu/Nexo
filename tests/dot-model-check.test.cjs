'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {check, endpoints} = require('../scripts/dot-model-check.cjs')
const {randomUUID} = require('node:crypto')

test('model QA uses one scoped secret and a fixed prompt, without forwarding private data', async () => {
  for (const provider of Object.keys(endpoints)) {
    const name = 'NEXO_QA_' + provider.toUpperCase() + '_KEY'
    const value = randomUUID()
    const env = {[name]:value, HOME:'/private-sentinel', OTHER_KEY:randomUUID()}
    let calls = 0
    const status = await check(provider,'evidence',env,async (url, options) => {
      calls++
      assert.equal(url,endpoints[provider])
      assert.equal(options.redirect,'error')
      assert.ok(JSON.stringify(options.headers).includes(value))
      assert.equal(env[name],undefined)
      for (const secret of [value,env.OTHER_KEY,env.HOME]) assert.ok(!options.body.includes(secret))
      assert.match(options.body,/causality/)
      return {ok:true,json:async()=>({
        status:'completed',output:[{type:'message',content:[{type:'output_text',text:'NO'}]}],
        content:[{type:'text',text:'NO'}],stop_reason:'end_turn',choices:[{message:{content:'NO'}}]
      })}
    })
    assert.equal(calls,1,provider)
    assert.equal(status,'passed',provider)
  }
})

test('missing secrets, custom targets and arbitrary prompts cause no traffic', async () => {
  let sent = false
  const request = () => {sent=true}
  assert.equal(await check('openai','evidence',{},request),'missing-secret')
  assert.equal(await check('https://example.invalid','evidence',{},request),'invalid-selection')
  assert.equal(await check('deepseek','user-data',{},request),'invalid-selection')
  assert.equal(sent,false)
})

test('only an enumerated status leaves the runner even on provider errors or echoed credentials', async () => {
  const secret = randomUUID()
  for (const [status,send] of [
    ['request-failed',async()=>{throw Error(secret)}],
    ['access-denied',async()=>({ok:false,status:403})],
    ['unexpected-answer',async()=>({ok:true,json:async()=>({choices:[{message:{content:secret}}]})})],
  ]) {
    assert.equal(await check('deepseek','provenance',{NEXO_QA_DEEPSEEK_KEY:secret},send),status)
  }
})
