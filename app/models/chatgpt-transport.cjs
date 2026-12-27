'use strict';

const {setTimeout: delay} = require('node:timers/promises');
const delayMs = 500;
const languages = ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko'];
const notices = {
    tls: ['无法与 ChatGPT 建立安全连接，请检查网络或代理。', '無法與 ChatGPT 建立安全連線，請檢查網路或代理伺服器。',
        'Secure connection to ChatGPT failed. Check your network or proxy.',
        'ChatGPT に安全に接続できません。ネットワークやプロキシを確認してください。', 'ChatGPT 보안 연결에 실패했습니다. 네트워크나 프록시를 확인하세요.'],
    reset: ['ChatGPT 连接中断，请检查网络或代理。', 'ChatGPT 連線中斷，請檢查網路或代理伺服器。',
        'ChatGPT disconnected. Check your network or proxy.',
        'ChatGPT との接続が切れました。ネットワークやプロキシを確認してください。', 'ChatGPT 연결이 끊겼습니다. 네트워크나 프록시를 확인하세요.'],
    network: ['无法连接 ChatGPT，请检查网络或代理。', '無法連接 ChatGPT，請檢查網路或代理伺服器。',
        'Cannot connect to ChatGPT. Check your network or proxy.',
        'ChatGPT に接続できません。ネットワークやプロキシを確認してください。', 'ChatGPT에 연결할 수 없습니다. 네트워크나 프록시를 확인하세요.'],
    timeout: ['ChatGPT 请求超时，请检查网络或代理。', 'ChatGPT 請求逾時，請檢查網路或代理伺服器。',
        'ChatGPT timed out. Check your network or proxy.',
        'ChatGPT のリクエストがタイムアウトしました。ネットワークやプロキシを確認してください。', 'ChatGPT 요청 시간이 초과되었습니다. 네트워크나 프록시를 확인하세요.'],
    cancelled: ['已取消 ChatGPT 请求。', '已取消 ChatGPT 請求。', 'ChatGPT request cancelled.',
        'ChatGPT のリクエストをキャンセルしました。', 'ChatGPT 요청이 취소되었습니다.'],
    changed: ['ChatGPT 授权已变化，请重新发送。', 'ChatGPT 授權已變更，請重新傳送。',
        'ChatGPT authorization changed. Send the request again.',
        'ChatGPT の認証が変わりました。もう一度送信してください。', 'ChatGPT 인증이 변경되었습니다. 다시 보내 주세요.'],
};
const notice = (kind,language) => notices[kind][languages.indexOf(language)] ?? notices[kind][0];

// Only unwrap fetch's ordinary TypeError. A transport code with another
// underlying cause is ambiguous, including on individual address failures.
function connectionCause(error) {
    if (!error || error.name === 'AbortError' || error.name === 'TimeoutError') return;
    const cause = error instanceof TypeError && !error.code ? error.cause ?? error : error;
    if (cause.cause != null || cause.name === 'AbortError' || cause.name === 'TimeoutError') return;
    return cause;
}

function failedAddress(cause) {
    if (!cause || cause instanceof AggregateError) return false;
    if (cause.code === 'EAI_AGAIN') return !cause.syscall || cause.syscall === 'getaddrinfo';
    return (cause.code === 'UND_ERR_CONNECT_TIMEOUT' && (!cause.syscall || cause.syscall === 'connect')) ||
        (cause.syscall === 'connect' && ['ETIMEDOUT','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH'].includes(cause.code));
}

function notConnected(error) {
    const cause = connectionCause(error);
    if (!(cause instanceof AggregateError)) return failedAddress(cause);
    // Node can copy the first address's code onto the aggregate itself.
    return cause.errors.length > 0 && (!cause.code || cause.code === cause.errors[0]?.code) &&
        cause.errors.every(item => failedAddress(connectionCause(item)));
}

function transportError(error, signal, language) {
    const cause = error?.code ? error : error?.cause ?? error;
    const name = signal.aborted ? signal.reason?.name :
        ['TimeoutError','AbortError'].includes(error?.name) ? error.name : cause?.name;
    const code = cause?.code;
    let kind = 'network';
    if (signal.aborted || name === 'AbortError') kind = name === 'TimeoutError' ? 'timeout' : 'cancelled';
    else if (name === 'TimeoutError' || ['ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT'].includes(code)) kind = 'timeout';
    else if (/^(ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_(GET|VERIFY)_)/.test(code)) kind = 'tls';
    else if (['ECONNRESET','EPIPE','UND_ERR_SOCKET'].includes(code)) kind = 'reset';
    const safe = new Error(notice(kind,language));
    if (kind === 'timeout') return Object.assign(safe, {code:'REQUEST_TIMEOUT',name:'TimeoutError'});
    if (kind === 'cancelled') return Object.assign(safe, {code:'REQUEST_CANCELLED',name:'AbortError'});
    return Object.assign(safe, {code:'NETWORK_ERROR'});
}

// Keep provenance local to the original fetch rejection. A public NETWORK_ERROR
// also covers TLS and stream failures, and is not enough to drop a proposal.
const connectionFailures = new WeakSet();
function connectionFailure(error, signal, language) {
    const safe = transportError(error, signal, language);
    const cause = connectionCause(error);
    if (!signal.aborted && (notConnected(error) || (!(cause instanceof AggregateError) &&
            ['ECONNRESET','EPIPE','UND_ERR_SOCKET'].includes(cause?.code)))) {
        connectionFailures.add(safe);
    }
    return safe;
}
function isConnectionFailure(error) {
    return connectionFailures.has(error);
}

// One extra connection attempt, using the same request, token and deadline.
// HTTP statuses and any failures while consuming a response are out of scope.
async function fetchPlan(send, {signal, language, onRetry, beforeRetry, credentialCurrent}) {
    if (signal.aborted) throw transportError(signal.reason, signal, language);
    try { return await send(); }
    catch (error) {
        if (signal.aborted || !notConnected(error)) throw connectionFailure(error, signal, language);
    }
    try { Promise.resolve(onRetry?.({attempt:2, maxAttempts:2, status:null, delayMs})).catch(() => {}); } catch {}
    try {
        await delay(delayMs, undefined, {signal});
        await beforeRetry?.();
    } catch (error) {
        if (signal.aborted) throw transportError(error, signal, language);
        throw error;
    }
    if (signal.aborted) throw transportError(signal.reason, signal, language);
    if (credentialCurrent?.() === false) throw Error(notice('changed',language));
    try { return await send(); }
    catch (error) { throw connectionFailure(error, signal, language); }
}

module.exports = {fetchPlan, transportError, isConnectionFailure};
