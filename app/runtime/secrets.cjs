'use strict';
// Shared by model-bound file excerpts and error boundaries. Never log credentials.
const PRIVATE_NAME=/(?:^(?:node_modules|private|research-service|research-memory|knowledge[.]sqlite|keychains|user[._ -]?(?:inf|info)|institution[._ -]?credentials?|credentials?|secrets?|passwords?|tokens?|auth|model-keys)(?:[._ -]|$)|(?:^|[._ -])(?:api[._ -]?key|(?:openai|deepseek|anthropic|qwen|kimi)[._ -]?(?:key|token)|id_rsa|id_ed25519)(?:[._ -]|$))/i;
const privateName=name=>String(name).startsWith('.')||PRIVATE_NAME.test(String(name));
function redact(value){
 return String(value).replace(/\bsk-(?:ant-)?[a-zA-Z0-9_-]{16,}/g,'[REDACTED_API_KEY]')
  .replace(/\bnexo_[A-Za-z0-9_-]{32,240}/g,'[REDACTED_NEXO_TOKEN]')
  .replace(/([?&]id_token_hint=)[^&\s"']+/gi,'$1[REDACTED_SECRET]')
  .replace(/(\b(?:authorization|api[_ -]?key|(?:access|refresh|id)[_ -]?token|secret[_ -]?key)\s*["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[a-zA-Z0-9_./+=-]{12,}/gi,'$1[REDACTED_SECRET]')
  .replace(/\bBearer\s+[a-zA-Z0-9_./+=-]{12,}/gi,'Bearer [REDACTED_SECRET]')
  .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]+-----|$)/g,'[REDACTED_PRIVATE_KEY]');
}
function workerEnvironment(source=process.env){
 const result={};
 for(const name of ['PATH','HOME','TMPDIR','LANG','LC_ALL','LC_CTYPE','SYSTEMROOT','WINDIR'])if(source[name])result[name]=source[name];
 return {...result,PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8',PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1',PYTHONUNBUFFERED:'1',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',MKL_NUM_THREADS:'1'};
}
module.exports={privateName,redact,workerEnvironment};
