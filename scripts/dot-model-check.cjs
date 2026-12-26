'use strict'
// One bounded QA call on a trusted runner. Never run this script from a pull request with a secret.
const {prepareRequest, normalizeResponse} = require('../app/models/providers.cjs')
const {models} = require('../shared/model-options.json')
const endpoints = Object.freeze({
  deepseek: 'https://api.deepseek.com/chat/completions',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  openai: 'https://api.openai.com/v1/responses',
  anthropic: 'https://api.anthropic.com/v1/messages',
  kimi: 'https://api.moonshot.cn/v1/chat/completions',
})
const tasks = {
  evidence: ['A simulated experiment lacks a control. Can causality be established? Answer exactly YES or NO.', 'NO'],
  provenance: ['A chart is based on a simulated table in columns B and C. Which source is traceable? Reply A for the spreadsheet range or B for an unlabeled screenshot. Reply only A or B.', 'A'],
}

async function check(provider, task, env, send) {
  if (!Object.hasOwn(endpoints, provider) || !Object.hasOwn(tasks, task)) return 'invalid-selection'
  const name = 'NEXO_QA_' + provider.toUpperCase() + '_KEY'
  const apiKey = env[name]
  delete env[name]
  if (!apiKey?.trim()) return 'missing-secret'
  const model = models.find(m => m.provider === provider)?.id
  if (!model || /[\r\n]/.test(apiKey)) return 'invalid-config'
  const [prompt, expected] = tasks[task]
  try {
    const request = prepareRequest({provider, apiKey, language:'en'}, model, {
      messages:[{role:'user', content:prompt}], max_tokens:128, reasoning_effort:'none'
    })
    const body = JSON.stringify(request.body)
    if (request.url !== endpoints[provider] || body.includes(apiKey)) return 'invalid-config'
    const response = await send(request.url, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(45000), headers:request.headers, body
    })
    if (!response.ok) return [401,403].includes(response.status) ? 'access-denied' : 'provider-error'
    const result = normalizeResponse(provider, await response.json())
    return result?.choices?.[0]?.message?.content?.trim() === expected ? 'passed' : 'unexpected-answer'
  } catch {
    // Never include request data, provider response, exception text or stack traces in reports.
    return 'request-failed'
  }
}

if (require.main === module) {
  const [mode, provider, task, ...other] = process.argv.slice(2)
  if (mode !== '--live' || other.length) {
    console.error('Usage: node scripts/dot-model-check.cjs --live <provider> <evidence|provenance>')
    process.exitCode = 2
  } else {
    check(provider, task, process.env, fetch).then(status => {
      console.log('Nexo model QA: ' + status)
      if (status !== 'passed') process.exitCode = 1
    })
  }
}
module.exports = {check, endpoints}
